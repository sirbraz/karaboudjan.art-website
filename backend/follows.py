"""
Follow system + personalized feed — Phase D (skeleton).

Firestore layout:
    follows/{follower_uid}_{followee_uid} = {
        follower_uid: str,
        followee_uid: str,
        created_at: ISO8601 str,
    }

Users/{uid}.follower_count and .following_count are denormalized counters
maintained with atomic increments.
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from firebase_admin import firestore

from auth_firebase import (
    require_firebase_user, require_active_user, fs, USERS_COL, USERNAMES_COL,
    normalize_username, is_valid_username, _serialize_user,
)

logger = logging.getLogger(__name__)
FOLLOWS_COL = "follows"


def _follow_id(follower_uid: str, followee_uid: str) -> str:
    return f"{follower_uid}_{followee_uid}"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _resolve_uid_by_username(username: str) -> Optional[str]:
    if not is_valid_username(username)[0]:
        return None
    key = normalize_username(username)
    r_snap = fs.collection(USERNAMES_COL).document(key).get()
    if r_snap.exists:
        return r_snap.get("uid")
    q = fs.collection(USERS_COL).where(
        filter=firestore.FieldFilter("username", "==", key)
    ).limit(1)
    for snap in q.stream():
        return snap.id
    return None


follows_router = APIRouter()


async def _optional_firebase_user(request: Request):
    """FastAPI dependency that returns the caller if a valid Bearer token
    is present, else None. Never raises."""
    auth_hdr = request.headers.get("authorization") or request.headers.get("Authorization") or ""
    if not auth_hdr.lower().startswith("bearer "):
        return None
    token = auth_hdr.split(" ", 1)[1]
    try:
        from firebase_admin import auth as fb_auth
        decoded = fb_auth.verify_id_token(token)
        return {"uid": decoded["uid"], "email": decoded.get("email")}
    except Exception:
        return None


@follows_router.post("/follow/{username}")
async def follow_user(username: str, user: dict = Depends(require_active_user)):
    followee_uid = _resolve_uid_by_username(username)
    if not followee_uid:
        raise HTTPException(status_code=404, detail="user_not_found")
    if followee_uid == user["uid"]:
        raise HTTPException(status_code=400, detail="cannot_follow_self")

    fid = _follow_id(user["uid"], followee_uid)
    ref = fs.collection(FOLLOWS_COL).document(fid)
    if ref.get().exists:
        return {"ok": True, "already": True}
    ref.set({
        "follower_uid": user["uid"],
        "followee_uid": followee_uid,
        "created_at": _now(),
    })
    fs.collection(USERS_COL).document(user["uid"]).set(
        {"following_count": firestore.Increment(1)}, merge=True)
    fs.collection(USERS_COL).document(followee_uid).set(
        {"follower_count": firestore.Increment(1)}, merge=True)
    # Fire in-app notification for the followee
    try:
        from notifications import create_follow_notification
        create_follow_notification(followee_uid, user["uid"])
    except Exception as e:
        logger.warning("follow notif skipped: %s", e)
    # Opportunistic badge award for the followee (follower_10 / follower_100).
    try:
        from badges import award_new_badges
        award_new_badges(followee_uid)
    except Exception as e:
        logger.warning("award_new_badges (follow) skipped: %s", e)
    return {"ok": True}


@follows_router.delete("/follow/{username}")
async def unfollow_user(username: str, user: dict = Depends(require_firebase_user)):
    followee_uid = _resolve_uid_by_username(username)
    if not followee_uid:
        raise HTTPException(status_code=404, detail="user_not_found")

    fid = _follow_id(user["uid"], followee_uid)
    ref = fs.collection(FOLLOWS_COL).document(fid)
    if not ref.get().exists:
        return {"ok": True, "already": True}
    ref.delete()
    fs.collection(USERS_COL).document(user["uid"]).set(
        {"following_count": firestore.Increment(-1)}, merge=True)
    fs.collection(USERS_COL).document(followee_uid).set(
        {"follower_count": firestore.Increment(-1)}, merge=True)
    # Follower count of the followee decremented → invalidate their badge
    # count cache so /badges/me reflects the new number on next call.
    try:
        from badges import invalidate_badge_counts_cache
        invalidate_badge_counts_cache(followee_uid)
    except Exception as e:
        logger.warning("badge cache invalidate (unfollow) skipped: %s", e)
    return {"ok": True}


@follows_router.get("/follow/{username}/status")
async def follow_status(username: str, user: dict = Depends(require_firebase_user)):
    followee_uid = _resolve_uid_by_username(username)
    if not followee_uid:
        raise HTTPException(status_code=404, detail="user_not_found")
    if followee_uid == user["uid"]:
        return {"following": False, "self": True}
    ref = fs.collection(FOLLOWS_COL).document(_follow_id(user["uid"], followee_uid))
    return {"following": ref.get().exists, "self": False}


@follows_router.get("/users/{username}/followers")
async def followers(
    username: str,
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0, le=5000),
    user: Optional[dict] = Depends(_optional_firebase_user),
):
    uid = _resolve_uid_by_username(username)
    if not uid:
        raise HTTPException(status_code=404, detail="user_not_found")
    _guard_followers_privacy(uid, user)
    return _paginate_follows("followee_uid", uid, "follower_uid", limit, offset, user)


@follows_router.get("/users/{username}/following")
async def following(
    username: str,
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0, le=5000),
    user: Optional[dict] = Depends(_optional_firebase_user),
):
    uid = _resolve_uid_by_username(username)
    if not uid:
        raise HTTPException(status_code=404, detail="user_not_found")
    _guard_followers_privacy(uid, user)
    return _paginate_follows("follower_uid", uid, "followee_uid", limit, offset, user)


def _guard_followers_privacy(target_uid: str, caller: Optional[dict]) -> None:
    """Enforce (a) block relations and (b) user.followers_private toggle."""
    if caller and caller.get("uid") and caller["uid"] != target_uid:
        try:
            from blocks import has_blocked
            if has_blocked(target_uid, caller["uid"]):
                raise HTTPException(status_code=404, detail="not_found")
        except HTTPException:
            raise
        except Exception:
            pass
    snap = fs.collection(USERS_COL).document(target_uid).get()
    if not snap.exists:
        return
    d = snap.to_dict() or {}
    if d.get("followers_private") and (not caller or caller.get("uid") != target_uid):
        raise HTTPException(status_code=403, detail="private_list")


def _paginate_follows(match_field: str, match_uid: str, project_field: str,
                     limit: int, offset: int, caller: Optional[dict]) -> dict:
    from blocks import list_blocked_uids, list_blocking_me_uids
    hidden = set()
    if caller:
        # Filter BOTH directions: users I've blocked, and users who blocked me.
        hidden = list_blocked_uids(caller["uid"]) | list_blocking_me_uids(caller["uid"])
    # No order_by to avoid requiring a composite index. We sort in memory.
    q = fs.collection(FOLLOWS_COL).where(
        filter=firestore.FieldFilter(match_field, "==", match_uid)
    ).limit(1000)
    rows = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        other_uid = d.get(project_field)
        if not other_uid or other_uid in hidden:
            continue
        rows.append((d.get("created_at") or "", other_uid))
    rows.sort(key=lambda x: x[0], reverse=True)

    out = []
    for _created, other_uid in rows[offset : offset + limit]:
        user_snap = fs.collection(USERS_COL).document(other_uid).get()
        if user_snap.exists:
            out.append(_serialize_user(user_snap.id, user_snap.to_dict()))
    has_more = len(rows) > offset + limit
    return {"results": out, "limit": limit, "offset": offset, "has_more": has_more}


@follows_router.delete("/users/{username}/followers/{follower_username}")
async def remove_follower(username: str, follower_username: str,
                          user: dict = Depends(require_firebase_user)):
    """Owner-only — kick a follower off my followers list."""
    my_uid = _resolve_uid_by_username(username)
    if not my_uid or my_uid != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")
    other_uid = _resolve_uid_by_username(follower_username)
    if not other_uid:
        raise HTTPException(status_code=404, detail="user_not_found")
    fid = _follow_id(other_uid, my_uid)
    ref = fs.collection(FOLLOWS_COL).document(fid)
    if not ref.get().exists:
        return {"ok": True, "removed": False}
    ref.delete()
    # Decrement counters
    fs.collection(USERS_COL).document(my_uid).set(
        {"follower_count": firestore.Increment(-1)}, merge=True
    )
    fs.collection(USERS_COL).document(other_uid).set(
        {"following_count": firestore.Increment(-1)}, merge=True
    )
    return {"ok": True, "removed": True}


__all__ = ["follows_router"]
