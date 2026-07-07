"""
Public message wall for the Contact page — Karaboudjan.art.

Users (logged-in only) can post short public messages that appear as a
scrollable feed below the contact form. No email/PII stored — just
username, name, optional topic and body.

Firestore layout:
    wall_messages/{msg_id} = {
        author_uid: str,
        author_username: str,
        author_name: str,
        author_image: str | None,
        author_verified: bool,
        author_is_curator: bool,
        topic: str,
        body: str,
        created_at: ISO8601 str,
    }
"""
from __future__ import annotations
import logging
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from firebase_admin import firestore
from pydantic import BaseModel, Field

from auth_firebase import (
    require_firebase_user, fs, USERS_COL, _serialize_user, _is_verified,
)

logger = logging.getLogger(__name__)
WALL_COL = "wall_messages"

wall_router = APIRouter()


class WallPostIn(BaseModel):
    topic: str = Field(min_length=2, max_length=80)
    body:  str = Field(min_length=4, max_length=500)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


@wall_router.post("/wall/messages")
async def create_message(body: WallPostIn, user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    snap = fs.collection(USERS_COL).document(uid).get()
    if not snap.exists:
        raise HTTPException(status_code=403, detail="profile_required")
    ud = snap.to_dict() or {}
    if not ud.get("username"):
        raise HTTPException(status_code=403, detail="profile_required")

    profile = _serialize_user(uid, ud)
    msg_id = uuid.uuid4().hex
    doc = {
        "id": msg_id,
        "author_uid": uid,
        "author_username": profile["username"],
        "author_name": profile["name"],
        "author_image": profile.get("image") or "",
        "author_verified": profile.get("verified", False),
        "author_is_curator": profile.get("is_curator", False),
        "topic": body.topic.strip(),
        "body": body.body.strip(),
        "created_at": _now(),
    }
    fs.collection(WALL_COL).document(msg_id).set(doc)
    return doc


@wall_router.get("/wall/messages")
async def list_messages(limit: int = Query(30, ge=1, le=100)):
    """Public feed — newest first."""
    q = (
        fs.collection(WALL_COL)
        .order_by("created_at", direction=firestore.Query.DESCENDING)
        .limit(limit)
    )
    return {"results": [snap.to_dict() for snap in q.stream()]}


@wall_router.delete("/wall/messages/{msg_id}")
async def delete_message(msg_id: str, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(WALL_COL).document(msg_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    uid = user["uid"]
    # Owner OR admin can delete
    caller = fs.collection(USERS_COL).document(uid).get()
    is_admin = bool(caller.exists and _is_verified((caller.to_dict() or {}).get("admin")))
    if doc.get("author_uid") != uid and not is_admin:
        raise HTTPException(status_code=403, detail="forbidden")
    ref.delete()
    return {"ok": True}


__all__ = ["wall_router"]
