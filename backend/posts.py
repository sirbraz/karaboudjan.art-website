"""
Curator publications + recommendations — Karaboudjan.art (Fase D).

Curators (Users/{uid}.curator == "true" with `curator_areas` covering the
posted area) can publish two kinds of content:

  1. **Publications** — long-form essay/review type posts (title + body).
     Fields: title, area, body, created_at.

  2. **Recommendations** — quick "should-read/should-watch" items,
     optionally tied to a `book_id` (for now — films/series soon).
     Fields: area, book_id?, title, blurb, created_at.

Both live under a single flat collection `curator_posts` with `kind`
distinguishing them. This keeps a personalised feed query trivial:
    curator_posts.where(author_uid in <followed_uids>).orderBy(created_at desc)

The Home page uses `GET /api/feed` to render items authored by users the
caller follows.
"""
from __future__ import annotations
import logging
import uuid
from datetime import datetime, timezone, timedelta
from typing import Optional, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from firebase_admin import firestore
from pydantic import BaseModel, Field

from auth_firebase import (
    require_firebase_user, require_active_user, fs, USERS_COL, _serialize_user, _is_verified,
)

logger = logging.getLogger(__name__)
POSTS_COL = "curator_posts"
FOLLOWS_COL = "follows"

ALLOWED_KINDS = {"publication", "recommendation"}
ALLOWED_AREAS = {"books", "people"}

posts_router = APIRouter()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _load_profile(uid: str) -> dict:
    snap = fs.collection(USERS_COL).document(uid).get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="profile_not_found")
    return _serialize_user(uid, snap.to_dict())


def _load_author_for_post(uid: str, area: str, want_official: bool) -> tuple[dict, bool]:
    """Load the caller's profile and determine whether the post should be
    stamped as `is_official=True`. Any logged-in user can publish in any
    area — the "official" tag only unlocks for curators whose
    `curator_areas` includes the selected area. If a non-curator asks for
    `want_official=True`, we silently coerce it to False (soft-deny — no
    error). Admins are treated as curators of every area.
    """
    profile = _load_profile(uid)
    is_official = False
    if want_official:
        areas = profile.get("curator_areas") or []
        if profile.get("is_admin"):
            is_official = True
        elif profile.get("is_curator") and area in areas:
            is_official = True
    return profile, is_official


class PublicationIn(BaseModel):
    area: Literal["books", "films", "series", "people"]
    title: str = Field(min_length=3, max_length=140)
    body:  str = Field(min_length=10, max_length=8000)
    cover_image: Optional[str] = Field(default=None, max_length=500)
    is_official: Optional[bool] = False


class PublicationEditIn(BaseModel):
    title: Optional[str] = Field(default=None, min_length=3, max_length=140)
    body:  Optional[str] = Field(default=None, min_length=10, max_length=8000)
    blurb: Optional[str] = Field(default=None, min_length=4, max_length=500)
    cover_image: Optional[str] = Field(default=None, max_length=500)
    archived: Optional[bool] = None
    area: Optional[Literal["books", "films", "series", "people"]] = None
    is_official: Optional[bool] = None


class RecommendationIn(BaseModel):
    area: Literal["books", "films", "series", "people"]
    title: str = Field(min_length=2, max_length=140)
    blurb: str = Field(min_length=4, max_length=500)
    book_id: Optional[str] = Field(default=None, max_length=64)
    is_official: Optional[bool] = False


def _serialize_post(doc: dict) -> dict:
    # When soft-deleted, redact body/blurb/cover — the post exists for
    # the comments/vote history but its content is tombstoned. The
    # frontend uses `deleted_at`/`deleted_by_role` to render a placeholder.
    is_deleted = bool(doc.get("deleted_at"))
    # Ensure minimal shape
    return {
        "id": doc.get("id"),
        "kind": doc.get("kind"),
        "area": doc.get("area"),
        "title":  "" if is_deleted else doc.get("title"),
        "body":   "" if is_deleted else doc.get("body", ""),
        "blurb":  "" if is_deleted else doc.get("blurb", ""),
        "book_id": None if is_deleted else doc.get("book_id"),
        "cover_image": "" if is_deleted else (doc.get("cover_image") or ""),
        "cover_seed":  "" if is_deleted else (doc.get("cover_seed")  or ""),
        "is_official": bool(doc.get("is_official") or False) and not is_deleted,
        # Curator Pick — an OFFICIAL curator (of the post's area or admin)
        # can promote another user's non-official post to a highlighted
        # "Selecionado por Curador Oficial" state. Distinct from is_official.
        "picked_by_uid":      doc.get("picked_by_uid") or None,
        "picked_by_username": doc.get("picked_by_username") or None,
        "picked_by_name":     doc.get("picked_by_name") or None,
        "picked_by_image":    doc.get("picked_by_image") or None,
        "picked_at":          doc.get("picked_at") or None,
        "author_uid": doc.get("author_uid"),
        "author_username": doc.get("author_username"),
        "author_name": doc.get("author_name"),
        "author_image": doc.get("author_image"),
        "author_verified": doc.get("author_verified", False),
        "author_is_curator": doc.get("author_is_curator", False),
        "created_at": doc.get("created_at"),
        "edited_at":  doc.get("edited_at") or None,
        "edited_by_admin_uid":      doc.get("edited_by_admin_uid") or None,
        "edited_by_admin_username": doc.get("edited_by_admin_username") or None,
        "archived":   bool(doc.get("archived") or False),
        "favorite_count": int(doc.get("favorite_count") or 0),
        "share_count": int(doc.get("share_count") or 0),
        "comment_count": int(doc.get("comment_count") or 0),
        "vote_up_count": int(doc.get("vote_up_count") or 0),
        "vote_down_count": int(doc.get("vote_down_count") or 0),
        "vote_score": int(doc.get("vote_score") or 0),
        "pending_delete_at": doc.get("pending_delete_at") or None,
        "pending_delete_by": doc.get("pending_delete_by") or None,
        "deleted_at":       doc.get("deleted_at") or None,
        "deleted_by_role":  doc.get("deleted_by_role") or None,
    }


def _is_hidden_post(doc: dict) -> bool:
    """A post is 'hidden from public listings' when it is archived by the
    author OR sitting in the 7-day soft-delete trash. Callers that render
    clickable post links MUST skip hidden posts — otherwise users click
    into a 'Publicação não encontrada' page. Admin-only endpoints (fisc)
    intentionally bypass this filter."""
    if not doc:
        return True
    if doc.get("archived"):
        return True
    if doc.get("pending_delete_at"):
        return True
    return False


def _attach_author(uid: str, profile: dict, payload: dict) -> dict:
    payload["author_uid"] = uid
    payload["author_username"] = profile.get("username")
    payload["author_name"] = profile.get("name")
    payload["author_image"] = profile.get("image") or ""
    payload["author_verified"] = profile.get("verified", False)
    payload["author_is_curator"] = profile.get("is_curator", False)
    return payload


@posts_router.post("/posts/publications")
async def create_publication(body: PublicationIn, user: dict = Depends(require_active_user)):
    profile, is_official = _load_author_for_post(user["uid"], body.area, bool(body.is_official))
    pid = uuid.uuid4().hex
    doc = {
        "id": pid, "kind": "publication",
        "area": body.area, "title": body.title.strip(),
        "body": body.body.strip(),
        "cover_image": (body.cover_image or "").strip() or "",
        # Random-ish seed so cover-less posts get a stable coloured placeholder
        "cover_seed": pid[:8],
        "is_official": is_official,
        "created_at": _now(),
    }
    _attach_author(user["uid"], profile, doc)
    fs.collection(POSTS_COL).document(pid).set(doc)
    _fanout_new_post(user["uid"], doc)
    _bump_streak(user["uid"])
    _award_badges_bg(user["uid"], "publication")
    return _serialize_post(doc)


@posts_router.patch("/posts/{post_id}")
async def edit_post(post_id: str, body: PublicationEditIn, user: dict = Depends(require_active_user)):
    """Owner OR admin can edit. Sets `edited_at` when any content field changes.
    `archived` can be toggled independently and does NOT bump `edited_at`.

    When an admin edits a post that isn't theirs, we record who moderated the
    edit in `edited_by_admin_uid` / `edited_by_admin_username` so the public
    permalink can display "editado pelo moderador @X" transparently.
    """
    ref = fs.collection(POSTS_COL).document(post_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}

    # Owner OR admin can edit
    is_owner = doc.get("author_uid") == user["uid"]
    caller_snap = fs.collection(USERS_COL).document(user["uid"]).get()
    caller_doc = caller_snap.to_dict() if caller_snap.exists else {}
    is_admin = bool(_is_verified(caller_doc.get("admin")))
    if not is_owner and not is_admin:
        raise HTTPException(status_code=403, detail="forbidden")

    updates: dict = {}
    content_changed = False
    if body.title is not None:
        updates["title"] = body.title.strip()
        content_changed = True
    if body.body is not None:
        updates["body"] = body.body.strip()
        content_changed = True
    if body.blurb is not None:
        updates["blurb"] = body.blurb.strip()
        content_changed = True
    if body.cover_image is not None:
        updates["cover_image"] = body.cover_image.strip()
        content_changed = True
    if body.archived is not None:
        updates["archived"] = bool(body.archived)
    if body.area is not None:
        updates["area"] = body.area
        content_changed = True
    if body.is_official is not None:
        # Re-validate: only curators of the (new or existing) area — or admins —
        # can flip `is_official=True`. Anyone can turn it off.
        target_area = updates.get("area") or doc.get("area") or ""
        author_uid = doc.get("author_uid") or ""
        if body.is_official:
            _, allowed = _load_author_for_post(author_uid, target_area, True)
            updates["is_official"] = bool(allowed)
        else:
            updates["is_official"] = False
        content_changed = True

    if not updates:
        raise HTTPException(status_code=400, detail="nothing_to_update")
    if content_changed:
        updates["edited_at"] = _now()
        if is_admin and not is_owner:
            updates["edited_by_admin_uid"] = user["uid"]
            updates["edited_by_admin_username"] = caller_doc.get("username", "")
        elif is_owner:
            # Owner is editing their own post — clear any prior moderator
            # attribution so the public "editado pelo moderador @X" tag
            # doesn't linger from a past admin edit. Firestore's DELETE_FIELD
            # actually removes the keys (merge=True won't drop them via None).
            updates["edited_by_admin_uid"] = firestore.DELETE_FIELD
            updates["edited_by_admin_username"] = firestore.DELETE_FIELD

    ref.set(updates, merge=True)
    # Rebuild `merged` respecting the DELETE_FIELD sentinels so downstream
    # serialization matches what Firestore now holds.
    merged = {**doc}
    for k, v in updates.items():
        if v is firestore.DELETE_FIELD:
            merged.pop(k, None)
        else:
            merged[k] = v

    # Modo Curador de Plantão — se o próprio curador arquivou este post,
    # registra no sliding window e (se ≥3 em 24h) notifica os admins.
    if is_owner and body.archived is True:
        try:
            from notifications import create_curator_archive_watch_notifications
            create_curator_archive_watch_notifications(user["uid"])
        except Exception as e:
            logger.warning("curator archive watch failed: %s", e)

    # Admin audit — record archive/unarchive/edit performed by an admin.
    if is_admin and not is_owner:
        try:
            from admin_audit import record_audit
            action = "edit"
            if "archived" in updates:
                action = "archive" if updates["archived"] else "unarchive"
            record_audit(user["uid"], action, "post", post_id, meta={
                "title": doc.get("title"),
                "author_uid": doc.get("author_uid"),
                "author_username": doc.get("author_username"),
                "changed_fields": list(updates.keys()),
            })
        except Exception:
            pass

    return _serialize_post(merged)


@posts_router.post("/posts/recommendations")
async def create_recommendation(body: RecommendationIn, user: dict = Depends(require_active_user)):
    profile, is_official = _load_author_for_post(user["uid"], body.area, bool(body.is_official))
    pid = uuid.uuid4().hex
    doc = {
        "id": pid, "kind": "recommendation",
        "area": body.area, "title": body.title.strip(),
        "blurb": body.blurb.strip(),
        "book_id": (body.book_id or "").strip() or None,
        "is_official": is_official,
        "created_at": _now(),
    }
    _attach_author(user["uid"], profile, doc)
    fs.collection(POSTS_COL).document(pid).set(doc)
    _fanout_new_post(user["uid"], doc)
    _bump_streak(user["uid"])
    _award_badges_bg(user["uid"], "recommendation")
    return _serialize_post(doc)


def _award_badges_bg(uid: str, source: str) -> None:
    try:
        from badges import award_new_badges
        award_new_badges(uid)
    except Exception as e:
        logger.warning("award_new_badges (%s) skipped: %s", source, e)


def _bump_streak(uid: str) -> None:
    try:
        from streaks import bump_publication_streak
        bump_publication_streak(uid)
    except Exception as e:
        logger.warning("streak bump skipped: %s", e)


def _fanout_new_post(author_uid: str, doc: dict) -> None:
    """DISABLED (Iteration 33). The "user I follow made a new post" fan-out
    was flagged as noisy: users prefer to discover new posts organically
    through the timeline instead of a per-follower notification blast. The
    function is kept as a stub so existing call sites don't need editing.
    """
    return None


@posts_router.get("/posts/me")
async def list_my_posts(
    kind: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=100),
    user: dict = Depends(require_firebase_user),
):
    """Author's own posts (for the Escrivaninha page)."""
    q = fs.collection(POSTS_COL).where(
        filter=firestore.FieldFilter("author_uid", "==", user["uid"])
    ).limit(limit * 2)
    out = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        if kind and d.get("kind") != kind:
            continue
        out.append(_serialize_post(d))
    out.sort(key=lambda x: x.get("created_at") or "", reverse=True)
    return {"results": out[:limit]}


@posts_router.get("/posts/trending")
async def list_trending_posts(limit: int = Query(3, ge=1, le=50)):
    """Public — top posts by engagement in the last 7 days. Powers the
    'Trending esta semana' hero (limit=3 default) and the full page
    /pages/trending.html (limit=50)."""
    q = (
        fs.collection(POSTS_COL)
        .order_by("created_at", direction=firestore.Query.DESCENDING)
        .limit(max(200, limit * 4))
    )
    cutoff = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
    candidates = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        if (d.get("created_at") or "") < cutoff:
            continue
        if d.get("archived"):
            # Archived posts are only visible to the owner in Escrivaninha.
            continue
        # Books-only platform: skip legacy films/series posts.
        if d.get("area") not in ALLOWED_AREAS:
            continue
        p = _serialize_post(d)
        engagement = (
            (p.get("vote_score") or 0) * 3
            + (p.get("favorite_count") or 0)
            + (p.get("share_count") or 0) * 2
            + (p.get("comment_count") or 0)
        )
        if engagement <= 0:
            continue
        p["engagement_score"] = engagement
        p["is_trending"] = True
        candidates.append(p)
    candidates.sort(key=lambda p: p["engagement_score"], reverse=True)
    return {"results": candidates[:limit]}


@posts_router.get("/posts/{post_id}")
async def get_post(post_id: str, request: Request):
    """Public permalink for a single publication/recommendation.

    Archived posts return 404 to everyone EXCEPT:
      - the post's author (can always reach their own via Escrivaninha);
      - admins, but ONLY for posts authored by an official curator
        (moderation oversight of the official pipeline).
    """
    snap = fs.collection(POSTS_COL).document(post_id).get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}

    if doc.get("archived"):
        # Soft-deleted posts (tombstoned) stay universally reachable — their
        # body is redacted by `_serialize_post` and the frontend renders
        # "[Publicação excluída pelo autor]". The comment thread lives on.
        if doc.get("deleted_at"):
            return _serialize_post(doc)
        # Optional Firebase ID token identifies the caller.
        caller_uid = None
        auth_header = request.headers.get("authorization") or request.headers.get("Authorization") or ""
        if auth_header.lower().startswith("bearer "):
            token = auth_header.split(" ", 1)[1]
            try:
                from firebase_admin import auth as fb_auth
                caller_uid = fb_auth.verify_id_token(token).get("uid")
            except Exception:
                caller_uid = None

        allowed = caller_uid == doc.get("author_uid")
        if not allowed and caller_uid:
            # Check admin + author-is-official-curator.
            from auth_firebase import USERS_COL as _U
            caller_snap = fs.collection(_U).document(caller_uid).get()
            caller_data = caller_snap.to_dict() if caller_snap.exists else {}
            is_admin = caller_data.get("admin") in (True, "true")
            if is_admin:
                # Verify the post's author is an official curator.
                author_uid = doc.get("author_uid")
                if author_uid:
                    author_snap = fs.collection(_U).document(author_uid).get()
                    author_data = author_snap.to_dict() if author_snap.exists else {}
                    if author_data.get("curator") in (True, "true"):
                        allowed = True

        if not allowed:
            raise HTTPException(status_code=404, detail="not_found")

    return _serialize_post(doc)


_SHARE_COOLDOWN_SEC = 30
_SHARE_LAST: dict[str, float] = {}


@posts_router.post("/posts/{post_id}/share")
async def register_share(post_id: str, user: dict = Depends(require_firebase_user)):
    """Bump share_count + notify author. Rate-limited per (uid, post_id) to
    30s to avoid farming."""
    import time
    key = f"{user['uid']}::{post_id}"
    now = time.time()
    last = _SHARE_LAST.get(key, 0)
    if now - last < _SHARE_COOLDOWN_SEC:
        # Silently succeed without bumping — clipboard copy still worked
        ref = fs.collection(POSTS_COL).document(post_id).get()
        if not ref.exists:
            raise HTTPException(status_code=404, detail="not_found")
        return {
            "ok": True,
            "share_count": int((ref.to_dict() or {}).get("share_count") or 0),
            "rate_limited": True,
        }
    _SHARE_LAST[key] = now
    # Opportunistic cleanup of old entries
    if len(_SHARE_LAST) > 5000:
        cutoff = now - 3600
        for k in [k for k, v in _SHARE_LAST.items() if v < cutoff]:
            _SHARE_LAST.pop(k, None)

    ref = fs.collection(POSTS_COL).document(post_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    ref.set({"share_count": firestore.Increment(1)}, merge=True)
    post_doc = snap.to_dict() or {}
    author_uid = post_doc.get("author_uid")
    if author_uid and author_uid != user["uid"]:
        try:
            from notifications import create_share_notification
            create_share_notification(author_uid, user["uid"], post_doc)
        except Exception as e:
            logger.warning("share notif skipped: %s", e)
    return {"ok": True, "share_count": (post_doc.get("share_count") or 0) + 1}


@posts_router.delete("/posts/{post_id}")
async def delete_post(post_id: str, user: dict = Depends(require_firebase_user)):
    """Soft-delete universal (estilo Reddit/X).

    O post permanece no banco com `deleted_at` setado — a página `/post?id=…`
    continua acessível, mas o corpo/mídia é ocultado no frontend com uma
    placeholder `[Esta publicação foi excluída pelo autor]`. Comentários e
    votos ficam preservados.

    Para **autores curadores**, adicionalmente marcamos `pending_delete_at`
    para o auto-purge de 7 dias e `archived=True` para sumir dos feeds. Isso
    mantém compatibilidade com a Fiscalização/restore existente.

    Admins podem ainda purgar em definitivo via `POST /admin/posts/{id}/purge`.
    """
    ref = fs.collection(POSTS_COL).document(post_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("deleted_at"):
        return {"ok": True, "already_deleted": True}
    caller = fs.collection(USERS_COL).document(user["uid"]).get()
    caller_doc = caller.to_dict() if caller.exists else {}
    is_admin = bool(_is_verified(caller_doc.get("admin")))
    is_self  = doc.get("author_uid") == user["uid"]
    if not (is_self or is_admin):
        raise HTTPException(status_code=403, detail="forbidden")

    role = "self" if is_self else "mod"

    author_snap = fs.collection(USERS_COL).document(doc.get("author_uid", "")).get()
    author_doc = author_snap.to_dict() if author_snap.exists else {}
    author_is_curator = bool(_is_verified(author_doc.get("curator")))

    updates = {
        "deleted_at":      _now(),
        "deleted_by_role": role,
        "deleted_by_uid":  user["uid"],
        "archived":        True,  # hide from public feeds
    }
    if author_is_curator:
        # Curator posts: 7-day grace window before hard purge, restorable
        # from the Fiscalização panel.
        updates["pending_delete_at"] = _now()
        updates["pending_delete_by"] = user["uid"]
    ref.set(updates, merge=True)
    # Post count decremented → invalidate the author's badge count cache so
    # /badges/me returns the fresh number on next call.
    try:
        from badges import invalidate_badge_counts_cache
        invalidate_badge_counts_cache(doc.get("author_uid") or "")
    except Exception as e:
        logger.warning("badge cache invalidate (post delete) skipped: %s", e)
    return {
        "ok": True,
        "soft_deleted": True,
        "grace_days": 7 if author_is_curator else None,
        "undo_seconds": 10,
    }


UNDO_WINDOW_SEC = 10


@posts_router.post("/posts/{post_id}/restore-undo")
async def restore_post_undo(post_id: str, user: dict = Depends(require_firebase_user)):
    """Undo do soft-delete via toast — janela de 10s. Só quem apagou pode
    desfazer. Distinto do `/admin/posts/{id}/restore` (admin/curador,
    janela de 7 dias)."""
    ref = fs.collection(POSTS_COL).document(post_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    deleted_at = doc.get("deleted_at")
    if not deleted_at:
        return {"ok": True, "already_active": True}
    if doc.get("deleted_by_uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="not_your_delete")
    try:
        from datetime import datetime, timezone
        dt = datetime.fromisoformat(str(deleted_at).replace("Z", "+00:00"))
        age = (datetime.now(timezone.utc) - dt).total_seconds()
    except ValueError:
        age = UNDO_WINDOW_SEC + 1
    if age > UNDO_WINDOW_SEC:
        raise HTTPException(status_code=410, detail="undo_window_expired")
    ref.set({
        "deleted_at":       None,
        "deleted_by_role":  None,
        "deleted_by_uid":   None,
        "pending_delete_at": None,
        "pending_delete_by": None,
        "archived":         False,
    }, merge=True)
    return {"ok": True, "restored": True}


@posts_router.get("/posts")
async def list_public_posts(
    kind: Optional[str] = Query(None),
    area: Optional[str] = Query(None),
    author_username: Optional[str] = Query(None),
    include_archived: bool = Query(False),
    limit: int = Query(30, ge=1, le=100),
):
    """Public feed of all curator posts (for the Home landing feed).

    Marks the top-3 posts (by favorite_count + share_count*2 + comment_count)
    among the returned window as `is_trending=True` — powers the "🔥 Em alta"
    badge on the Home cards.

    Filter by `author_username=<u>` to list posts by a single curator (drives
    the "Artigos" tab on the profile page).
    """
    q = (
        fs.collection(POSTS_COL)
        .order_by("created_at", direction=firestore.Query.DESCENDING)
        .limit(limit * 3)  # over-fetch so kind/area/author filters still meet limit
    )
    out = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        # Books-only platform: legacy films/series posts never appear in
        # public listings anymore (kept in Firestore for author history
        # inside My Publications, but never surfaced on Home/API).
        if d.get("area") not in ALLOWED_AREAS:
            continue
        if kind and d.get("kind") != kind:
            continue
        if area and d.get("area") != area:
            continue
        if author_username and (d.get("author_username") or "").lower() != author_username.lower():
            continue
        if not include_archived and d.get("archived"):
            continue
        # Never leak pending-delete posts in public listings — only admins
        # see them through /admin/posts/all.
        if d.get("pending_delete_at"):
            continue
        out.append(_serialize_post(d))
        if len(out) >= limit:
            break

    # Trending: engagement-weighted top slice of the window. Only consider
    # posts published in the last 14 days so old evergreen hits don't stay
    # pinned forever.
    cutoff = (datetime.now(timezone.utc) - timedelta(days=14)).isoformat()
    candidates = [p for p in out if (p.get("created_at") or "") >= cutoff]
    candidates.sort(
        key=lambda p: p.get("favorite_count", 0) + p.get("share_count", 0) * 2 + p.get("comment_count", 0),
        reverse=True,
    )
    trending_ids = {p["id"] for p in candidates[:3]
                    if (p.get("favorite_count", 0) + p.get("share_count", 0) + p.get("comment_count", 0)) > 0}
    for p in out:
        p["is_trending"] = p["id"] in trending_ids
    return {"results": out}


@posts_router.get("/feed")
async def personalized_feed(
    limit: int = Query(30, ge=1, le=120),
    kind: Optional[str] = Query(None, description="Filter by post kind — publication|recommendation"),
    user: dict = Depends(require_firebase_user),
):
    """Home page personalized feed — posts by users the caller follows."""
    q_follows = fs.collection(FOLLOWS_COL).where(
        filter=firestore.FieldFilter("follower_uid", "==", user["uid"])
    ).limit(500)
    followed = [snap.get("followee_uid") for snap in q_follows.stream()]
    if not followed:
        return {"results": [], "reason": "not_following_anyone"}

    # Firestore `in` filter supports up to 30 values per query; chunk it.
    # We skip order_by(created_at) here because combining `in` + order_by
    # requires a composite index; instead we fetch a slightly larger window
    # per chunk and sort in-memory afterwards.
    items: list[dict] = []
    for i in range(0, len(followed), 30):
        chunk = followed[i:i+30]
        q = (
            fs.collection(POSTS_COL)
            .where(filter=firestore.FieldFilter("author_uid", "in", chunk))
            .limit(limit * 3)
        )
        for snap in q.stream():
            d = snap.to_dict() or {}
            # Skip archived / soft-deleted posts — they'd link to a
            # "Publicação não encontrada" page for followers.
            if _is_hidden_post(d):
                continue
            if kind and d.get("kind") != kind:
                continue
            items.append(_serialize_post(d))
    # Merge sort + trim to limit
    items.sort(key=lambda x: x.get("created_at") or "", reverse=True)
    return {"results": items[:limit]}


# ---------------------------------------------------------------------------
# Admin fiscalization — list ALL curator posts (published + archived + pending
# delete) so admins can review everything from the Escrivaninha panel.
# ---------------------------------------------------------------------------
def _require_admin(user: dict) -> dict:
    """Return caller doc if admin, else 403."""
    caller = fs.collection(USERS_COL).document(user["uid"]).get()
    doc = caller.to_dict() if caller.exists else {}
    if not _is_verified(doc.get("admin")):
        raise HTTPException(status_code=403, detail="admin_only")
    return doc


@posts_router.get("/admin/posts/all")
async def admin_list_all_posts(
    limit: int = Query(100, ge=1, le=500),
    state: Optional[str] = Query(None, pattern="^(published|archived|pending_delete)$"),
    author_type: Optional[str] = Query(None, pattern="^(curators|users|all)$"),
    user: dict = Depends(require_firebase_user),
):
    """Admin-only. Returns curator+user posts so admins can moderate.

    Filter by `state`:
      - `published` → archived=false, pending_delete_at=null
      - `archived`  → archived=true,  pending_delete_at=null
      - `pending_delete` → pending_delete_at is not null
    Filter by `author_type`:
      - `curators` (default when unset for backwards-compat) → only posts
        from official curators (`author_is_curator=true`).
      - `users` → only posts from regular users (non-curator authors).
      - `all` → both.
    """
    _require_admin(user)
    q = (
        fs.collection(POSTS_COL)
        .order_by("created_at", direction=firestore.Query.DESCENDING)
        .limit(limit * 3)
    )
    # Backwards compat: pre-existing frontends called this without the
    # `author_type` param and expected only curator posts. Keep that as
    # the implicit default.
    at = author_type or "curators"
    out = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        is_curator = bool(d.get("author_is_curator"))
        if at == "curators" and not is_curator:
            continue
        if at == "users" and is_curator:
            continue
        pending = bool(d.get("pending_delete_at"))
        archived = bool(d.get("archived"))
        if state == "published" and (pending or archived):
            continue
        if state == "archived" and (pending or not archived):
            continue
        if state == "pending_delete" and not pending:
            continue
        out.append(_serialize_post(d))
        if len(out) >= limit:
            break
    return {"results": out}


@posts_router.post("/admin/posts/{post_id}/restore")
async def admin_restore_post(post_id: str, user: dict = Depends(require_firebase_user)):
    """Un-delete a post that's in the 7-day grace window. Also un-archives it."""
    _require_admin(user)
    ref = fs.collection(POSTS_COL).document(post_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    prev = snap.to_dict() or {}
    ref.set({
        "pending_delete_at": None,
        "pending_delete_by": None,
        "archived": False,
    }, merge=True)
    try:
        from admin_audit import record_audit
        record_audit(user["uid"], "restore", "post", post_id, meta={
            "title": prev.get("title"),
            "author_username": prev.get("author_username"),
        })
    except Exception:
        pass
    return {"ok": True}


@posts_router.post("/admin/posts/{post_id}/purge")
async def admin_purge_post(post_id: str, user: dict = Depends(require_firebase_user)):
    """Hard-delete a post immediately (skip the 7-day grace window)."""
    _require_admin(user)
    ref = fs.collection(POSTS_COL).document(post_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    prev = snap.to_dict() or {}
    ref.delete()
    try:
        from admin_audit import record_audit
        record_audit(user["uid"], "purge", "post", post_id, meta={
            "title": prev.get("title"),
            "author_uid": prev.get("author_uid"),
            "author_username": prev.get("author_username"),
            "kind": prev.get("kind"),
            "was_archived": bool(prev.get("archived")),
        })
    except Exception:
        pass
    return {"ok": True}


@posts_router.post("/admin/posts/purge_expired")
async def admin_purge_expired(user: dict = Depends(require_firebase_user)):
    """Cron-callable endpoint that hard-deletes any pending_delete post older
    than 7 days. Safe to call idempotently."""
    _require_admin(user)
    cutoff = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
    q = fs.collection(POSTS_COL).where(
        filter=firestore.FieldFilter("pending_delete_at", "<=", cutoff)
    ).limit(200)
    deleted = 0
    purged_ids = []
    for snap in q.stream():
        purged_ids.append(snap.id)
        snap.reference.delete()
        deleted += 1
    try:
        from admin_audit import record_audit
        if purged_ids:
            record_audit(user["uid"], "purge_expired", "post", "batch", meta={
                "count": deleted,
                "ids": purged_ids[:50],  # cap to avoid oversized meta
            })
    except Exception:
        pass
    return {"ok": True, "deleted": deleted}


@posts_router.post("/posts/{post_id}/curator-pick")
async def toggle_curator_pick(post_id: str, user: dict = Depends(require_active_user)):
    """Editorial highlight. An OFFICIAL curator of the post's area — or an
    admin — can promote a non-official post authored by SOMEONE ELSE to a
    'Selecionado por Curador Oficial' state.

    Rules:
      • Caller must be curator of post.area (or admin). Otherwise 403.
      • Cannot pick your own posts (400 own_post).
      • Cannot pick official posts — they already carry a stronger seal (400 already_official).
      • Idempotent toggle: if picked by the same curator already, unpicks.
        If another curator picked it, transfers the pick to the caller.

    Notifies the author of the pick (in-app + web push).
    """
    ref = fs.collection(POSTS_COL).document(post_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("author_uid") == user["uid"]:
        raise HTTPException(status_code=400, detail="own_post")
    if doc.get("is_official"):
        raise HTTPException(status_code=400, detail="already_official")

    caller_profile = _load_profile(user["uid"])
    is_admin = bool(caller_profile.get("is_admin"))
    caller_areas = set(caller_profile.get("curator_areas") or [])
    post_area = doc.get("area") or ""
    if not is_admin and not (caller_profile.get("is_curator") and post_area in caller_areas):
        raise HTTPException(status_code=403, detail="not_curator_of_area")

    already_picked_by_me = doc.get("picked_by_uid") == user["uid"]
    if already_picked_by_me:
        # Toggle off
        ref.set({
            "picked_by_uid":      firestore.DELETE_FIELD,
            "picked_by_username": firestore.DELETE_FIELD,
            "picked_by_name":     firestore.DELETE_FIELD,
            "picked_by_image":    firestore.DELETE_FIELD,
            "picked_at":          firestore.DELETE_FIELD,
        }, merge=True)
        return {"ok": True, "picked": False}

    now_iso = _now()
    ref.set({
        "picked_by_uid":      user["uid"],
        "picked_by_username": caller_profile.get("username") or "",
        "picked_by_name":     caller_profile.get("name") or caller_profile.get("username") or "",
        "picked_by_image":    caller_profile.get("image") or "",
        "picked_at":          now_iso,
    }, merge=True)

    # Notify the author (once per pick — subsequent toggles won't re-fire)
    try:
        from notifications import create_curator_pick_notification
        create_curator_pick_notification(doc.get("author_uid", ""), user["uid"], {**doc, "id": post_id})
    except Exception as e:
        logger.warning("curator pick notif skipped: %s", e)

    return {"ok": True, "picked": True, "picked_at": now_iso,
            "picked_by_username": caller_profile.get("username")}


__all__ = ["posts_router"]
