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
    """Notify every follower of the collection that a new item was added.
    `follower_uids` should already exclude the actor and the collection owner.
    """
    if not follower_uids:
        return
    try:
        actor = _actor_snapshot(actor_uid)
        col_id = collection_doc.get("id") or ""
        col_name = collection_doc.get("name") or "Coleção"
        post_title = post_doc.get("title") or ""

        push_title = f"Nova adição em '{col_name}'"
        push_body = (
            f"{actor.get('actor_name') or actor.get('actor_username')} adicionou "
            f"'{post_title}'."
        )
        push_url = f"/pages/collection.html?id={col_id}"
        try:
            from webpush_module import send_push_to_user
            _pusher = send_push_to_user
        except Exception:
            _pusher = None

        batch = fs.batch()
        n = 0
        for uid in follower_uids:
            if uid == actor_uid:
                continue
            nid = uuid.uuid4().hex
            doc = {
                "id": nid,
                "user_uid": uid,
                "kind": "collection_new_item",
                "col_id": col_id,
                "col_name": col_name,
                "post_id": post_doc.get("id") or "",
                "post_title": post_title,
                "post_area": post_doc.get("area"),
                "created_at": _now(),
                "read": False,
                **actor,
            }
            batch.set(fs.collection(NOTIF_COL).document(nid), doc)
            if _pusher is not None:
                try:
                    _pusher(uid, push_title, push_body, push_url)
                except Exception as e:
                    logger.warning("push (collection item) skipped: %s", e)
            n += 1
            if n % 400 == 0:
                batch.commit()
                batch = fs.batch()
        batch.commit()
    except Exception as e:
        logger.warning("collection item notif fanout failed: %s", e)


def create_new_post_notifications(author_uid: str, post_doc: dict) -> None:
    """Notify everyone who follows the author about a new curator post."""
    try:
        # Everybody who follows author_uid
        q = fs.collection(FOLLOWS_COL).where(
            filter=firestore.FieldFilter("followee_uid", "==", author_uid)
        ).limit(2000)

        followers: List[str] = [snap.get("follower_uid") for snap in q.stream()]
        if not followers:
            return
        actor = _actor_snapshot(author_uid)

        # Prepare push payload once
        push_title = f"Novo post de {actor.get('actor_name') or actor.get('actor_username')}"
        push_body = post_doc.get("title", "")
        push_url = f"/pages/post.html?id={post_doc.get('id', '')}"
        try:
            from webpush_module import send_push_to_user  # noqa
            _pusher = send_push_to_user
        except Exception:
            _pusher = None

        batch = fs.batch()
        n = 0
        for uid in followers:
            if uid == author_uid:
                continue
            nid = uuid.uuid4().hex
            doc = {
                "id": nid,
                "user_uid": uid,
                "kind": "new_post",
                "post_id":    post_doc.get("id"),
                "post_title": post_doc.get("title", ""),
                "post_kind":  post_doc.get("kind"),
                "post_area":  post_doc.get("area"),
                "created_at": _now(),
                "read": False,
                **actor,
            }
            batch.set(fs.collection(NOTIF_COL).document(nid), doc)
            if _pusher is not None:
                try:
                    _pusher(uid, push_title, push_body, push_url)
                except Exception as e:
                    logger.warning("push (post) skipped: %s", e)
            n += 1
            if n % 400 == 0:
                batch.commit()
                batch = fs.batch()
        batch.commit()
    except Exception as e:
        logger.warning("post notif fanout failed: %s", e)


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
    q = fs.collection(NOTIF_COL).where(
        filter=firestore.FieldFilter("user_uid", "==", user["uid"])
    ).limit(limit * 4)
    items: List[dict] = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        if unread and d.get("read"):
            continue
        items.append(d)
    items.sort(key=lambda x: x.get("created_at") or "", reverse=True)
    return {"results": items[:limit]}


@notif_router.get("/notifications/me/unread-count")
async def unread_count(user: dict = Depends(require_firebase_user)):
    q = fs.collection(NOTIF_COL).where(
        filter=firestore.FieldFilter("user_uid", "==", user["uid"])
    ).limit(200)
    count = 0
    for snap in q.stream():
        d = snap.to_dict() or {}
        if not d.get("read"):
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
]
