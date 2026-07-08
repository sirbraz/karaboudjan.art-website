"""
In-app notifications — Karaboudjan.art.

Firestore layout:
    notifications/{notif_id} = {
        id, user_uid,      # recipient
        kind,              # "follow" | "new_post"
        actor_uid, actor_username, actor_name, actor_image,
        post_id?, post_title?, post_kind?, post_area?,
        created_at, read (bool)
    }

Endpoints (all under /api):
    GET   /notifications/me              — recent (default limit 30, ?unread=1)
    GET   /notifications/me/unread-count — { count }
    POST  /notifications/mark-read       — { ids: [..] } or { all: true }
    DELETE /notifications/{id}
"""
from __future__ import annotations
import logging
import uuid
from datetime import datetime, timezone
from typing import Optional, List

from fastapi import APIRouter, Depends, HTTPException, Query
from firebase_admin import firestore
from pydantic import BaseModel, Field

from auth_firebase import require_firebase_user, fs, USERS_COL, _serialize_user

logger = logging.getLogger(__name__)
NOTIF_COL = "notifications"
FOLLOWS_COL = "follows"

notif_router = APIRouter()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _actor_snapshot(actor_uid: str) -> dict:
    snap = fs.collection(USERS_COL).document(actor_uid).get()
    if not snap.exists:
        return {"actor_uid": actor_uid, "actor_username": "", "actor_name": "", "actor_image": ""}
    p = _serialize_user(actor_uid, snap.to_dict())
    return {
        "actor_uid": actor_uid,
        "actor_username": p.get("username", ""),
        "actor_name": p.get("name", ""),
        "actor_image": p.get("image") or "",
        "actor_verified": bool(p.get("verified")),
        "actor_is_curator": bool(p.get("is_curator")),
    }


# ---------------------------------------------------------------------------
# Producers — called by follows.py and posts.py
# ---------------------------------------------------------------------------


def create_curator_pick_notification(author_uid: str, curator_uid: str, post_doc: dict) -> None:
    """Notify a user when their post is promoted to 'Selecionado por Curador
    Oficial' by an official curator. Different visual affordance from the
    plain 'post_favorited' notif — this is editorial recognition."""
    if not author_uid or author_uid == curator_uid:
        return
    try:
        actor = _actor_snapshot(curator_uid)
        nid = uuid.uuid4().hex
        doc = {
            "id": nid,
            "user_uid": author_uid,
            "kind": "curator_pick",
            "post_id":    post_doc.get("id"),
            "post_title": post_doc.get("title", ""),
            "post_kind":  post_doc.get("kind"),
            "post_area":  post_doc.get("area"),
            "created_at": _now(),
            "read": False,
            **actor,
        }
        fs.collection(NOTIF_COL).document(nid).set(doc)
        try:
            from webpush_module import send_push_to_user
            send_push_to_user(
                author_uid,
                title="Seu artigo foi destacado ✦",
                body_text=f"{actor.get('actor_name') or actor.get('actor_username')} (curador(a) oficial) selecionou '{post_doc.get('title', '')}' como destaque editorial.",
                url=f"/pages/post.html?id={post_doc.get('id', '')}",
            )
        except Exception as e:
            logger.warning("push (curator pick) skipped: %s", e)
    except Exception as e:
        logger.warning("curator pick notif failed: %s", e)


def create_favorite_notification(author_uid: str, actor_uid: str, post_doc: dict) -> None:
    """Notify a curator when someone favorites their post."""
    if author_uid == actor_uid:
        return
    try:
        actor = _actor_snapshot(actor_uid)
        nid = uuid.uuid4().hex
        doc = {
            "id": nid,
            "user_uid": author_uid,
            "kind": "post_favorited",
            "post_id":    post_doc.get("id"),
            "post_title": post_doc.get("title", ""),
            "post_kind":  post_doc.get("kind"),
            "post_area":  post_doc.get("area"),
            "created_at": _now(),
            "read": False,
            **actor,
        }
        fs.collection(NOTIF_COL).document(nid).set(doc)
        try:
            from webpush_module import send_push_to_user
            send_push_to_user(
                author_uid,
                title="Novo favorito",
                body_text=f"{actor.get('actor_name') or actor.get('actor_username')} favoritou '{post_doc.get('title', '')}'.",
                url=f"/pages/post.html?id={post_doc.get('id', '')}",
            )
        except Exception as e:
            logger.warning("push (favorite) skipped: %s", e)
    except Exception as e:
        logger.warning("favorite notif failed: %s", e)


def create_share_notification(author_uid: str, actor_uid: str, post_doc: dict) -> None:
    """Notify a curator when someone shares their post."""
    if author_uid == actor_uid:
        return
    try:
        actor = _actor_snapshot(actor_uid)
        nid = uuid.uuid4().hex
        doc = {
            "id": nid,
            "user_uid": author_uid,
            "kind": "post_shared",
            "post_id":    post_doc.get("id"),
            "post_title": post_doc.get("title", ""),
            "post_kind":  post_doc.get("kind"),
            "post_area":  post_doc.get("area"),
            "created_at": _now(),
            "read": False,
            **actor,
        }
        fs.collection(NOTIF_COL).document(nid).set(doc)
        try:
            from webpush_module import send_push_to_user
            send_push_to_user(
                author_uid,
                title="Post compartilhado",
                body_text=f"{actor.get('actor_name') or actor.get('actor_username')} compartilhou '{post_doc.get('title', '')}'.",
                url=f"/pages/post.html?id={post_doc.get('id', '')}",
            )
        except Exception as e:
            logger.warning("push (share) skipped: %s", e)
    except Exception as e:
        logger.warning("share notif failed: %s", e)


def create_comment_notification(author_uid: str, actor_uid: str, post_doc: dict, comment_text: str) -> None:
    """Notify the post author when someone comments on their post."""
    if author_uid == actor_uid:
        return
    try:
        actor = _actor_snapshot(actor_uid)
        nid = uuid.uuid4().hex
        preview = (comment_text or "").strip()[:100]
        doc = {
            "id": nid,
            "user_uid": author_uid,
            "kind": "post_commented",
            "post_id":    post_doc.get("id"),
            "post_title": post_doc.get("title", ""),
            "post_kind":  post_doc.get("kind"),
            "post_area":  post_doc.get("area"),
            "comment_preview": preview,
            "created_at": _now(),
            "read": False,
            **actor,
        }
        fs.collection(NOTIF_COL).document(nid).set(doc)
        try:
            from webpush_module import send_push_to_user
            send_push_to_user(
                author_uid,
                title="Novo comentário",
                body_text=f"{actor.get('actor_name') or actor.get('actor_username')}: {preview}",
                url=f"/pages/post.html?id={post_doc.get('id', '')}",
            )
        except Exception as e:
            logger.warning("push (comment) skipped: %s", e)
    except Exception as e:
        logger.warning("comment notif failed: %s", e)


def create_follow_notification(followee_uid: str, follower_uid: str) -> None:
    if followee_uid == follower_uid:
        return
    try:
        actor = _actor_snapshot(follower_uid)
        nid = uuid.uuid4().hex
        doc = {
            "id": nid,
            "user_uid": followee_uid,
            "kind": "follow",
            "created_at": _now(),
            "read": False,
            **actor,
        }
        fs.collection(NOTIF_COL).document(nid).set(doc)
        try:
            from webpush_module import send_push_to_user
            send_push_to_user(
                followee_uid,
                title="Novo seguidor",
                body_text=f"{actor.get('actor_name') or actor.get('actor_username')} começou a te seguir.",
                url=f"/pages/profile.html?u={actor.get('actor_username') or ''}",
            )
        except Exception as e:
            logger.warning("push (follow) skipped: %s", e)
    except Exception as e:
        logger.warning("follow notif failed: %s", e)


def create_collection_item_notifications(follower_uids: List[str], actor_uid: str,
                                          collection_doc: dict, post_doc: dict) -> None:
    """DISABLED — this used to fan out a notification to every follower of a
    collection whenever a new item was added. Users reported it as a privacy
    leak (why should everyone I follow know I just bookmarked a book?), so
    the fan-out was removed in Iteration 33.

    We keep the function as a no-op shim so existing callers don't need to
    be edited; the write endpoints still call it, it just does nothing now.
    """
    return None


def create_new_post_notifications(author_uid: str, post_doc: dict) -> None:
    """DISABLED — analogous to `create_collection_item_notifications`. New
    posts by users I follow show up organically in the timeline; no need
    to also push a notification for each one. Removed in Iteration 33.
    """
    return None


def create_curator_archive_watch_notifications(curator_uid: str) -> int:
    """Modo Curador de Plantão — se um curador oficial arquiva 3+ posts em
    24h, notifica TODOS os admins (once/hour) para revisar. Usa doc de
    tracking `moderation/archive_watch_{curator_uid}` como sliding window.

    Returns the number of admin notifications actually created.
    """
    from datetime import datetime, timedelta, timezone as _tz
    from auth_firebase import USERS_COL

    # Confirm the caller is actually a curator; skip otherwise
    curator_snap = fs.collection(USERS_COL).document(curator_uid).get()
    if not curator_snap.exists:
        return 0
    curator_data = curator_snap.to_dict() or {}
    if curator_data.get("curator") not in (True, "true"):
        return 0

    # Append to sliding window + prune >24h old
    now = datetime.now(_tz.utc)
    cutoff = now - timedelta(hours=24)
    now_iso = now.isoformat().replace("+00:00", "Z")
    cutoff_iso = cutoff.isoformat().replace("+00:00", "Z")

    watch_ref = fs.collection("moderation").document(f"archive_watch_{curator_uid}")
    watch_snap = watch_ref.get()
    watch = watch_snap.to_dict() if watch_snap.exists else {}
    events = [e for e in (watch.get("events") or []) if e > cutoff_iso]
    events.append(now_iso)
    watch_ref.set({
        "curator_uid": curator_uid,
        "events": events[-20:],  # cap array size
        "updated_at": now_iso,
        "last_notif_at": watch.get("last_notif_at"),
    }, merge=True)

    # Threshold: 3+ archives within 24h
    if len(events) < 3:
        return 0

    # Cooldown: max one notification burst per hour per curator
    last_notif_at = watch.get("last_notif_at") or ""
    one_hour_ago_iso = (now - timedelta(hours=1)).isoformat().replace("+00:00", "Z")
    if last_notif_at > one_hour_ago_iso:
        return 0

    # Fanout to all admins
    admin_uids: list[str] = []
    for role_value in (True, "true"):
        try:
            q = fs.collection(USERS_COL).where(
                filter=firestore.FieldFilter("admin", "==", role_value)
            )
            for snap in q.stream():
                if snap.id not in admin_uids:
                    admin_uids.append(snap.id)
        except Exception:
            continue

    if not admin_uids:
        return 0

    # Snapshot curator info for the notification card
    from auth_firebase import _serialize_user
    curator_view = _serialize_user(curator_uid, curator_data)
    curator_name = curator_view.get("name") or curator_view.get("username") or "Curador"
    curator_username = curator_view.get("username") or ""

    created = 0
    # Deterministic id per (admin, curator, hour) so this is idempotent for
    # concurrent PATCH storms.
    hour_bucket = now.strftime("%Y%m%d%H")
    for admin_uid in admin_uids:
        nid = f"curator_watch_{admin_uid}_{curator_uid}_{hour_bucket}"
        ref = fs.collection(NOTIF_COL).document(nid)
        if ref.get().exists:
            continue
        try:
            ref.set({
                "id": nid,
                "user_uid": admin_uid,
                "kind": "curator_archive_watch",
                "curator_uid": curator_uid,
                "curator_username": curator_username,
                "curator_name": curator_name,
                "archive_count_24h": len(events),
                "url": f"/pages/office.html?tab=fisc&curator={curator_username}",
                "created_at": now_iso,
                "read": False,
                "actor_uid":      None,
                "actor_username": None,
                "actor_name":     "Karaboudjan · Plantão",
                "actor_image":    "",
            })
            created += 1
        except Exception as e:
            logger.warning("curator_watch notif failed for admin %s: %s", admin_uid, e)

    if created:
        watch_ref.set({"last_notif_at": now_iso}, merge=True)

    return created


def create_streak_at_risk_notification(user_uid: str, streak_weeks: int, iso_week: str) -> bool:
    """In-app notif fired ~12h before a curator would break their streak.
    Deduped by (user_uid, iso_week) so re-runs of the reminder task within the
    same week do not spam. Returns True if a new doc was created."""
    if streak_weeks < 2:
        return False
    # Deterministic id → idempotent per (user, week)
    nid = f"streak_at_risk_{user_uid}_{iso_week}"
    ref = fs.collection(NOTIF_COL).document(nid)
    if ref.get().exists:
        return False
    doc = {
        "id": nid,
        "user_uid": user_uid,
        "kind": "streak_at_risk",
        "streak_weeks": int(streak_weeks),
        "iso_week": iso_week,
        "url": "/pages/office.html",
        "created_at": _now(),
        "read": False,
        # No actor snapshot — this is a system message.
        "actor_uid":      None,
        "actor_username": None,
        "actor_name":     "Karaboudjan",
        "actor_image":    "",
    }
    try:
        ref.set(doc)
        return True
    except Exception as e:
        logger.warning("streak_at_risk notif write failed for %s: %s", user_uid, e)
        return False


# ---------------------------------------------------------------------------
# Consumer endpoints
# ---------------------------------------------------------------------------

@notif_router.get("/notifications/me")
async def list_my_notifications(
    unread: bool = Query(False),
    limit: int = Query(30, ge=1, le=100),
    user: dict = Depends(require_firebase_user),
):
    # 7-day rolling window — anything older is hidden from the panel.
    from datetime import timedelta as _td
    cutoff = (datetime.now(timezone.utc) - _td(days=7)).isoformat()
    # Kinds we intentionally NO LONGER notify (see notifications.py docs).
    # Kept as a filter so legacy documents from before iteration 33 don't
    # leak into the panel either — they simply disappear.
    LEGACY_HIDDEN_KINDS = {"new_post", "collection_new_item"}
    q = fs.collection(NOTIF_COL).where(
        filter=firestore.FieldFilter("user_uid", "==", user["uid"])
    ).limit(limit * 4)
    items: List[dict] = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        if unread and d.get("read"):
            continue
        if (d.get("created_at") or "") < cutoff:
            continue
        if d.get("kind") in LEGACY_HIDDEN_KINDS:
            continue
        items.append(d)
    items.sort(key=lambda x: x.get("created_at") or "", reverse=True)
    return {"results": items[:limit]}


@notif_router.get("/notifications/me/unread-count")
async def unread_count(user: dict = Depends(require_firebase_user)):
    from datetime import timedelta as _td
    cutoff = (datetime.now(timezone.utc) - _td(days=7)).isoformat()
    LEGACY_HIDDEN_KINDS = {"new_post", "collection_new_item"}
    q = fs.collection(NOTIF_COL).where(
        filter=firestore.FieldFilter("user_uid", "==", user["uid"])
    ).limit(200)
    count = 0
    for snap in q.stream():
        d = snap.to_dict() or {}
        if not d.get("read") and (d.get("created_at") or "") >= cutoff:
            if d.get("kind") in LEGACY_HIDDEN_KINDS:
                continue
            count += 1
    return {"count": count}


class MarkReadIn(BaseModel):
    ids: Optional[List[str]] = Field(default=None)
    all: bool = False


@notif_router.post("/notifications/mark-read")
async def mark_read(body: MarkReadIn, user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    if body.all:
        q = fs.collection(NOTIF_COL).where(
            filter=firestore.FieldFilter("user_uid", "==", uid)
        ).limit(500)
        batch = fs.batch()
        n = 0
        for snap in q.stream():
            d = snap.to_dict() or {}
            if d.get("read"):
                continue
            batch.set(snap.reference, {"read": True}, merge=True)
            n += 1
            if n % 400 == 0:
                batch.commit()
                batch = fs.batch()
        batch.commit()
        return {"ok": True, "updated": n}

    if not body.ids:
        raise HTTPException(status_code=400, detail="ids_required")
    updated = 0
    for nid in body.ids[:100]:
        ref = fs.collection(NOTIF_COL).document(nid)
        snap = ref.get()
        if not snap.exists:
            continue
        d = snap.to_dict() or {}
        if d.get("user_uid") != uid:
            continue
        ref.set({"read": True}, merge=True)
        updated += 1
    return {"ok": True, "updated": updated}


@notif_router.delete("/notifications/{notif_id}")
async def delete_notification(notif_id: str, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(NOTIF_COL).document(notif_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    if (snap.to_dict() or {}).get("user_uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")
    ref.delete()
    return {"ok": True}


__all__ = [
    "notif_router",
    "create_follow_notification",
    "create_new_post_notifications",
    "create_favorite_notification",
    "create_share_notification",
    "create_comment_notification",
    "create_collection_item_notifications",
    "create_badge_unlocked_notification",
    "create_curator_pick_notification",
]


def create_badge_unlocked_notification(user_uid: str, badge_id: str, badge_name: str) -> None:
    """Notify a user when they unlock a new badge (in-app + web push).

    Uses a deterministic id (`badge_<uid>_<badge_id>`) so the same badge is
    never notified twice even if `award_new_badges` is called repeatedly.
    """
    try:
        nid = f"badge_{user_uid}_{badge_id}"
        ref = fs.collection(NOTIF_COL).document(nid)
        if ref.get().exists:
            return  # already notified
        doc = {
            "id": nid,
            "user_uid": user_uid,
            "kind": "badge_unlocked",
            "badge_id": badge_id,
            "badge_name": badge_name,
            "created_at": _now(),
            "read": False,
        }
        ref.set(doc)
        try:
            from webpush_module import send_push_to_user
            send_push_to_user(
                user_uid,
                title="Nova conquista desbloqueada!",
                body_text=f"Você desbloqueou a conquista '{badge_name}'. Vá até seu perfil para exibi-la ao lado do seu nome.",
                url="/pages/profile.html",
            )
        except Exception as e:
            logger.warning("push (badge) skipped: %s", e)
    except Exception as e:
        logger.warning("badge notif failed: %s", e)



# ---------------------------------------------------------------------------
# Retention janitor — hard-delete notifications older than 7 days.
# ---------------------------------------------------------------------------
# The 7-day cutoff is enforced at read time (list_my_notifications hides
# older docs from the panel), but until now Firestore accumulated the old
# docs forever. This janitor runs once per day from server.py's startup
# lifecycle and permanently removes any notification whose `created_at` is
# older than 7 days. Safe — the panel already treats them as gone, and
# there's no analytics dependency on old notifications.
def prune_expired_notifications(max_docs: int = 2000) -> int:
    """Best-effort. Deletes notifications with `created_at` older than 7d.
    Returns the number of docs actually deleted."""
    from datetime import timedelta as _td
    cutoff = (datetime.now(timezone.utc) - _td(days=7)).isoformat()
    q = fs.collection(NOTIF_COL).where(
        filter=firestore.FieldFilter("created_at", "<", cutoff)
    ).limit(max_docs)
    deleted = 0
    batch = fs.batch()
    n = 0
    for snap in q.stream():
        batch.delete(snap.reference)
        deleted += 1
        n += 1
        if n >= 400:
            batch.commit()
            batch = fs.batch()
            n = 0
    if n:
        batch.commit()
    return deleted
