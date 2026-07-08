"""
Post favorites — Karaboudjan.art.

Users can bookmark curator publications/recommendations to revisit later.
One row per (uid, post_id) in the `post_favorites` collection.

Endpoints (all under /api):
    POST   /favorites/{post_id}          — add
    DELETE /favorites/{post_id}          — remove
    GET    /favorites/{post_id}/status   — {favorited: bool}
    GET    /favorites/me                 — my favorites, newest first, with post snapshots
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query

from auth_firebase import require_firebase_user, require_active_user, fs

logger = logging.getLogger(__name__)
FAV_COL = "post_favorites"
POSTS_COL = "curator_posts"

favorites_router = APIRouter()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _key(uid: str, post_id: str) -> str:
    return f"{uid}_{post_id}"


@favorites_router.post("/favorites/{post_id}")
async def add_favorite(post_id: str, user: dict = Depends(require_active_user)):
    from firebase_admin import firestore
    post_ref = fs.collection(POSTS_COL).document(post_id)
    post_snap = post_ref.get()
    if not post_snap.exists:
        raise HTTPException(status_code=404, detail="post_not_found")
    uid = user["uid"]
    fav_ref = fs.collection(FAV_COL).document(_key(uid, post_id))
    already = fav_ref.get().exists
    fav_ref.set({
        "uid": uid,
        "post_id": post_id,
        "created_at": _now(),
    }, merge=True)
    if not already:
        post_ref.set({"favorite_count": firestore.Increment(1)}, merge=True)
        # Notify the post author (dopamine loop)
        try:
            from notifications import create_favorite_notification
            post_doc = post_snap.to_dict() or {}
            author_uid = post_doc.get("author_uid")
            if author_uid and author_uid != uid:
                create_favorite_notification(author_uid, uid, post_doc)
        except Exception as e:
            logger.warning("fav notif skipped: %s", e)
        # Opportunistic badge award check for the actor (saver_10 / saver_50).
        try:
            from badges import award_new_badges
            award_new_badges(uid)
        except Exception as e:
            logger.warning("award_new_badges (favorite) skipped: %s", e)
    return {"ok": True, "favorited": True}


@favorites_router.delete("/favorites/{post_id}")
async def remove_favorite(post_id: str, user: dict = Depends(require_firebase_user)):
    from firebase_admin import firestore
    uid = user["uid"]
    ref = fs.collection(FAV_COL).document(_key(uid, post_id))
    existed = ref.get().exists
    if existed:
        ref.delete()
        post_ref = fs.collection(POSTS_COL).document(post_id)
        if post_ref.get().exists:
            # Never go below 0 — read current value first
            cur = (post_ref.get().to_dict() or {}).get("favorite_count", 0) or 0
            if cur > 0:
                post_ref.set({"favorite_count": firestore.Increment(-1)}, merge=True)
        # Saves count decremented → invalidate the actor's badge count cache.
        try:
            from badges import invalidate_badge_counts_cache
            invalidate_badge_counts_cache(uid)
        except Exception as e:
            logger.warning("badge cache invalidate (unfavorite) skipped: %s", e)
    return {"ok": True, "favorited": False}


@favorites_router.get("/favorites/{post_id}/status")
async def favorite_status(post_id: str, user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    snap = fs.collection(FAV_COL).document(_key(uid, post_id)).get()
    return {"favorited": snap.exists}


@favorites_router.get("/favorites/me")
async def list_favorites(
    limit: int = Query(50, ge=1, le=100),
    user: dict = Depends(require_firebase_user),
):
    from posts import _serialize_post, _is_hidden_post  # avoid cycles
    from firebase_admin import firestore

    q = fs.collection(FAV_COL).where(
        filter=firestore.FieldFilter("uid", "==", user["uid"])
    ).limit(limit * 2)
    rows = [(snap.id, snap.to_dict() or {}) for snap in q.stream()]
    rows.sort(key=lambda kv: kv[1].get("created_at") or "", reverse=True)

    out = []
    for _, row in rows[:limit]:
        post_id = row.get("post_id")
        if not post_id:
            continue
        p_snap = fs.collection(POSTS_COL).document(post_id).get()
        if not p_snap.exists:
            continue
        pd = p_snap.to_dict() or {}
        # Hide archived / soft-deleted posts from the caller's favorites
        # listing (they'd link to a 'Publicação não encontrada' page).
        if _is_hidden_post(pd):
            continue
        d = _serialize_post(pd)
        d["favorited_at"] = row.get("created_at")
        out.append(d)
    return {"results": out}


__all__ = ["favorites_router"]
