"""
Public comments on curator posts — Karaboudjan.art.

Follows the same lightweight, non-threaded model as the Contact wall:
one flat feed per post, only logged-in users can post, author or admin
can delete.

Firestore layout:
    post_comments/{comment_id} = {
        id, post_id,
        author_uid, author_username, author_name, author_image,
        author_verified, author_is_curator,
        body, created_at
    }

Also maintains `curator_posts/{post_id}.comment_count` for social signalling.
"""
from __future__ import annotations
import logging
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from firebase_admin import firestore
from pydantic import BaseModel, Field

from auth_firebase import require_firebase_user, fs, USERS_COL, _serialize_user

logger = logging.getLogger(__name__)
COMMENT_COL = "post_comments"
POSTS_COL = "curator_posts"

comments_router = APIRouter()

# Cap thread nesting so mobile UI can't be broken by pathological chains.
# Depth 0 = top-level comment. depth 2 = reply-to-reply. Beyond that we
# collapse further replies onto the same parent (depth stays at MAX_DEPTH).
MAX_THREAD_DEPTH = 3


class CommentIn(BaseModel):
    body: str = Field(min_length=2, max_length=800)
    parent_id: Optional[str] = Field(default=None, max_length=64)


def _thread_depth(parent_doc: dict) -> int:
    """Walk parents to compute depth of the *new* reply. Returns depth in
    [0, MAX_THREAD_DEPTH]. Depth clamps at MAX_THREAD_DEPTH."""
    depth = 1  # parent exists → at least depth 1
    cur = parent_doc
    hops = 0
    while cur and cur.get("parent_id") and hops < 8:
        gp_snap = fs.collection(COMMENT_COL).document(cur["parent_id"]).get()
        if not gp_snap.exists:
            break
        cur = gp_snap.to_dict() or {}
        depth += 1
        hops += 1
        if depth >= MAX_THREAD_DEPTH:
            return MAX_THREAD_DEPTH
    return depth


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


@comments_router.post("/posts/{post_id}/comments")
async def create_comment(
    post_id: str,
    body: CommentIn,
    user: dict = Depends(require_firebase_user),
):
    post_ref = fs.collection(POSTS_COL).document(post_id)
    post_snap = post_ref.get()
    if not post_snap.exists:
        raise HTTPException(status_code=404, detail="post_not_found")

    uid = user["uid"]
    user_snap = fs.collection(USERS_COL).document(uid).get()
    if not user_snap.exists:
        raise HTTPException(status_code=403, detail="profile_required")
    profile = _serialize_user(uid, user_snap.to_dict())
    if not profile.get("username"):
        raise HTTPException(status_code=403, detail="profile_required")

    cid = uuid.uuid4().hex
    # Validate parent comment if provided
    parent_id = (body.parent_id or "").strip() or None
    effective_parent_id = parent_id
    if parent_id:
        parent_snap = fs.collection(COMMENT_COL).document(parent_id).get()
        if not parent_snap.exists or (parent_snap.to_dict() or {}).get("post_id") != post_id:
            raise HTTPException(status_code=400, detail="invalid_parent")
        parent_doc = parent_snap.to_dict() or {}
        # Enforce depth cap — if we've hit MAX, attach this reply to the
        # deepest allowed ancestor so the UI stays flat.
        if _thread_depth(parent_doc) >= MAX_THREAD_DEPTH:
            # Walk up until we reach the ancestor at depth MAX_THREAD_DEPTH-1
            cur_id = parent_id
            cur_doc = parent_doc
            while cur_doc and cur_doc.get("parent_id"):
                gp_snap = fs.collection(COMMENT_COL).document(cur_doc["parent_id"]).get()
                if not gp_snap.exists:
                    break
                gp_doc = gp_snap.to_dict() or {}
                if _thread_depth(gp_doc) < MAX_THREAD_DEPTH:
                    cur_id = cur_doc["parent_id"]
                    cur_doc = gp_doc
                    break
                cur_id = cur_doc["parent_id"]
                cur_doc = gp_doc
            effective_parent_id = cur_id
    doc = {
        "id": cid,
        "post_id": post_id,
        "parent_id": effective_parent_id,
        "author_uid": uid,
        "author_username": profile.get("username", ""),
        "author_name": profile.get("name", ""),
        "author_image": profile.get("image") or "",
        "author_verified": bool(profile.get("verified")),
        "author_is_curator": bool(profile.get("is_curator")),
        "body": body.body.strip(),
        "created_at": _now(),
    }
    fs.collection(COMMENT_COL).document(cid).set(doc)
    post_ref.set({"comment_count": firestore.Increment(1)}, merge=True)

    # Notify the post author
    post_doc = post_snap.to_dict() or {}
    author_uid = post_doc.get("author_uid")
    if author_uid and author_uid != uid:
        try:
            from notifications import create_comment_notification
            create_comment_notification(author_uid, uid, post_doc, body.body)
        except Exception as e:
            logger.warning("comment notif skipped: %s", e)

    # Also notify the parent comment's author when this is a reply, unless
    # the parent's author is the same as the post owner (already notified).
    if effective_parent_id:
        try:
            p_snap = fs.collection(COMMENT_COL).document(effective_parent_id).get()
            if p_snap.exists:
                p_uid = (p_snap.to_dict() or {}).get("author_uid")
                if p_uid and p_uid != uid and p_uid != author_uid:
                    from notifications import create_comment_notification
                    create_comment_notification(p_uid, uid, post_doc, body.body)
        except Exception as e:
            logger.warning("reply notif skipped: %s", e)

    return doc


@comments_router.get("/posts/{post_id}/comments")
async def list_comments(post_id: str, request: Request, limit: int = Query(50, ge=1, le=200)):
    """Public feed of comments for a post, oldest first (like a wall).
    Filters out authors who are in a block relationship with the viewer."""
    q = fs.collection(COMMENT_COL).where(
        filter=firestore.FieldFilter("post_id", "==", post_id)
    ).limit(limit * 2)
    items = [snap.to_dict() or {} for snap in q.stream()]
    items.sort(key=lambda x: x.get("created_at") or "")  # ascending

    # Filter out comments authored by users in a block relationship with viewer.
    hidden: set = set()
    auth_hdr = request.headers.get("authorization") or request.headers.get("Authorization") or ""
    if auth_hdr.lower().startswith("bearer "):
        try:
            from firebase_admin import auth as fb_auth
            decoded = fb_auth.verify_id_token(auth_hdr.split(" ", 1)[1])
            viewer_uid = decoded.get("uid")
            if viewer_uid:
                from blocks import list_blocked_uids, list_blocking_me_uids
                hidden = list_blocked_uids(viewer_uid) | list_blocking_me_uids(viewer_uid)
        except Exception:
            hidden = set()

    if hidden:
        items = [i for i in items if i.get("author_uid") not in hidden]
    return {"results": items[:limit]}


@comments_router.delete("/comments/{comment_id}")
async def delete_comment(comment_id: str, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COMMENT_COL).document(comment_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    uid = user["uid"]
    caller = fs.collection(USERS_COL).document(uid).get()
    is_admin = bool(caller.exists and (caller.to_dict() or {}).get("admin") == "true")
    # Owner of comment, admin, or post owner can delete
    post_snap = fs.collection(POSTS_COL).document(doc.get("post_id", "")).get()
    is_post_owner = bool(
        post_snap.exists and (post_snap.to_dict() or {}).get("author_uid") == uid
    )
    if doc.get("author_uid") != uid and not is_admin and not is_post_owner:
        raise HTTPException(status_code=403, detail="forbidden")
    ref.delete()
    # Decrement counter (never below zero)
    if post_snap.exists:
        cur = int((post_snap.to_dict() or {}).get("comment_count") or 0)
        if cur > 0:
            fs.collection(POSTS_COL).document(doc["post_id"]).set(
                {"comment_count": firestore.Increment(-1)}, merge=True
            )
    return {"ok": True}


__all__ = ["comments_router"]
