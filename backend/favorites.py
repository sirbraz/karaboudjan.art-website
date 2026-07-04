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

from auth_firebase import require_firebase_user, fs

logger = logging.getLogger(__name__)
FAV_COL = "post_favorites"
POSTS_COL = "curator_posts"

favorites_router = APIRouter()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _key(uid: str, post_id: str) -> str:
    return f"{uid}_{post_id}"


@favorites_router.post("/favorites/{post_id}")
async def add_favorite(post_id: str, user: dict = Depends(require_firebase_user)):
    post_snap = fs.collection(POSTS_COL).document(post_id).get()
    if not post_snap.exists:
        raise HTTPException(status_code=404, detail="post_not_found")
    uid = user["uid"]
    fs.collection(FAV_COL).document(_key(uid, post_id)).set({
        "uid": uid,
        "post_id": post_id,
        "created_at": _now(),
    }, merge=True)
    return {"ok": True, "favorited": True}


@favorites_router.delete("/favorites/{post_id}")
async def remove_favorite(post_id: str, user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    ref = fs.collection(FAV_COL).document(_key(uid, post_id))
    if ref.get().exists:
        ref.delete()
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
    from posts import _serialize_post  # avoid cycles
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
        d = _serialize_post(p_snap.to_dict() or {})
        d["favorited_at"] = row.get("created_at")
        out.append(d)
    return {"results": out}


__all__ = ["favorites_router"]
