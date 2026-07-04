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
from fastapi import APIRouter, Depends, HTTPException, Query
from firebase_admin import firestore

from auth_firebase import (
    require_firebase_user, fs, USERS_COL, USERNAMES_COL,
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


@follows_router.post("/follow/{username}")
async def follow_user(username: str, user: dict = Depends(require_firebase_user)):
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
async def followers(username: str, limit: int = Query(50, ge=1, le=100)):
    uid = _resolve_uid_by_username(username)
    if not uid:
        raise HTTPException(status_code=404, detail="user_not_found")
    q = fs.collection(FOLLOWS_COL).where(
        filter=firestore.FieldFilter("followee_uid", "==", uid)
    ).limit(limit)
    out = []
    for snap in q.stream():
        d = snap.to_dict()
        user_snap = fs.collection(USERS_COL).document(d["follower_uid"]).get()
        if user_snap.exists:
            out.append(_serialize_user(user_snap.id, user_snap.to_dict()))
    return {"results": out}


@follows_router.get("/users/{username}/following")
async def following(username: str, limit: int = Query(50, ge=1, le=100)):
    uid = _resolve_uid_by_username(username)
    if not uid:
        raise HTTPException(status_code=404, detail="user_not_found")
    q = fs.collection(FOLLOWS_COL).where(
        filter=firestore.FieldFilter("follower_uid", "==", uid)
    ).limit(limit)
    out = []
    for snap in q.stream():
        d = snap.to_dict()
        user_snap = fs.collection(USERS_COL).document(d["followee_uid"]).get()
        if user_snap.exists:
            out.append(_serialize_user(user_snap.id, user_snap.to_dict()))
    return {"results": out}


__all__ = ["follows_router"]
