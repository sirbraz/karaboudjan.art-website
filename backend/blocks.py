"""
User blocking system.

Firestore layout:
  blocks/{blocker_uid}_{blocked_uid} = {
    blocker_uid, blocked_uid, created_at
  }

Semantics:
- If A blocks B, then B is invisible to A on lists/profile/posts, and
  B cannot interact with A's content (follow, comment, favorite).
- Both sides know they are separated (asymmetric — A hides B from A's UI).
- Blocked user cannot see A's profile — it returns "user_not_found" style
  404 from the profile endpoint when B is authenticated.

Endpoints (all under /api):
  POST   /users/{username}/block     — block a user (auth required)
  DELETE /users/{username}/block     — unblock
  GET    /users/{username}/block/status
  GET    /me/blocked?limit=20&offset=0&q=<optional-name-query>
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from firebase_admin import firestore

from auth_firebase import (
    require_firebase_user, fs, USERS_COL,
    _serialize_user,
)
from follows import _resolve_uid_by_username, FOLLOWS_COL, _follow_id

logger = logging.getLogger(__name__)
BLOCKS_COL = "blocks"

blocks_router = APIRouter()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _block_id(blocker_uid: str, blocked_uid: str) -> str:
    return f"{blocker_uid}_{blocked_uid}"


def is_blocked(a_uid: str, b_uid: str) -> bool:
    """True if either direction of the pair is blocked. Kept for callers
    that don't care about direction (search results, comments)."""
    if a_uid == b_uid:
        return False
    for pair in (_block_id(a_uid, b_uid), _block_id(b_uid, a_uid)):
        if fs.collection(BLOCKS_COL).document(pair).get().exists:
            return True
    return False


def has_blocked(blocker_uid: str, blocked_uid: str) -> bool:
    """DIRECTIONAL — True iff `blocker_uid` explicitly blocked `blocked_uid`."""
    if blocker_uid == blocked_uid:
        return False
    return fs.collection(BLOCKS_COL).document(_block_id(blocker_uid, blocked_uid)).get().exists


def list_blocked_uids(uid: str) -> set[str]:
    """Return every uid `uid` has blocked (outgoing only)."""
    out = set()
    q = fs.collection(BLOCKS_COL).where(
        filter=firestore.FieldFilter("blocker_uid", "==", uid)
    ).limit(500)
    for snap in q.stream():
        d = snap.to_dict() or {}
        if d.get("blocked_uid"):
            out.add(d["blocked_uid"])
    return out


def list_blocking_me_uids(uid: str) -> set[str]:
    """Return every uid that has blocked `uid` (incoming)."""
    out = set()
    q = fs.collection(BLOCKS_COL).where(
        filter=firestore.FieldFilter("blocked_uid", "==", uid)
    ).limit(500)
    for snap in q.stream():
        d = snap.to_dict() or {}
        if d.get("blocker_uid"):
            out.add(d["blocker_uid"])
    return out


def either_direction_blocked(a_uid: str, b_uid: str) -> bool:
    """Returns True if A blocked B or B blocked A. Cheap 2 point-reads."""
    return is_blocked(a_uid, b_uid)


@blocks_router.post("/users/{username}/block")
async def block_user(username: str, user: dict = Depends(require_firebase_user)):
    blocked_uid = _resolve_uid_by_username(username)
    if not blocked_uid:
        raise HTTPException(status_code=404, detail="user_not_found")
    if blocked_uid == user["uid"]:
        raise HTTPException(status_code=400, detail="cannot_block_self")
    bid = _block_id(user["uid"], blocked_uid)
    ref = fs.collection(BLOCKS_COL).document(bid)
    if ref.get().exists:
        return {"ok": True, "blocked": True}
    # NOTE: We deliberately DO NOT sever follow relations. Blocking simply
    # hides each side from the other. When the block is lifted, the follow
    # relations become visible again — matching how Instagram/Twitter behave.
    ref.set({
        "blocker_uid": user["uid"],
        "blocked_uid": blocked_uid,
        "created_at": _now(),
    })
    return {"ok": True, "blocked": True}


@blocks_router.delete("/users/{username}/block")
async def unblock_user(username: str, user: dict = Depends(require_firebase_user)):
    blocked_uid = _resolve_uid_by_username(username)
    if not blocked_uid:
        raise HTTPException(status_code=404, detail="user_not_found")
    bid = _block_id(user["uid"], blocked_uid)
    ref = fs.collection(BLOCKS_COL).document(bid)
    if not ref.get().exists:
        return {"ok": True, "blocked": False}
    ref.delete()
    return {"ok": True, "blocked": False}


@blocks_router.get("/users/{username}/block/status")
async def block_status(username: str, user: dict = Depends(require_firebase_user)):
    blocked_uid = _resolve_uid_by_username(username)
    if not blocked_uid:
        raise HTTPException(status_code=404, detail="user_not_found")
    bid = _block_id(user["uid"], blocked_uid)
    return {"blocked": fs.collection(BLOCKS_COL).document(bid).get().exists}


@blocks_router.get("/me/blocked")
async def list_my_blocks(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0, le=5000),
    q: str = Query("", max_length=80),
    user: dict = Depends(require_firebase_user),
):
    """Paginated list of users I've blocked. Supports simple name/username
    contains-search via the `q` param."""
    # Note: we intentionally don't chain .order_by() to avoid requiring a
    # Firestore composite index. We over-fetch and sort in memory.
    query = fs.collection(BLOCKS_COL).where(
        filter=firestore.FieldFilter("blocker_uid", "==", user["uid"])
    ).limit(500)
    q_lower = q.strip().lower()

    entries = []
    for snap in query.stream():
        d = snap.to_dict() or {}
        uid = d.get("blocked_uid")
        if not uid:
            continue
        u = fs.collection(USERS_COL).document(uid).get()
        if not u.exists:
            continue
        ud = u.to_dict() or {}
        if q_lower:
            haystack = (ud.get("name") or "").lower() + " " + (ud.get("username") or "").lower()
            if q_lower not in haystack:
                continue
        entries.append({
            **_serialize_user(uid, ud),
            "blocked_at": d.get("created_at"),
        })

    # Sort in-memory by blocked_at DESC
    entries.sort(key=lambda e: e.get("blocked_at") or "", reverse=True)
    total_after_filter = len(entries)
    page = entries[offset : offset + limit]
    return {
        "results": page,
        "limit": limit,
        "offset": offset,
        "has_more": total_after_filter > offset + limit,
    }


__all__ = ["blocks_router", "is_blocked", "list_blocked_uids", "list_blocking_me_uids", "either_direction_blocked"]
