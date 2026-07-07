"""
votes.py — Reddit-style upvote/downvote system for publications.

Users can:
  - Upvote (+1), downvote (-1), or remove their vote (0).
  - Change their vote at any time.
  - Only ONE vote per user per post.

We denormalize on the post document:
  vote_up_count:    int
  vote_down_count:  int
  vote_score:       int   (= up - down; used for popularity ranking)

Endpoints:
  POST   /posts/{post_id}/vote   { value: 1 | -1 | 0 }
  GET    /posts/{post_id}/vote                    (returns caller's current vote)
"""
from __future__ import annotations
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from firebase_admin import firestore

from auth_firebase import require_firebase_user, fs, USERS_COL

logger = logging.getLogger(__name__)
votes_router = APIRouter()

VOTES_COL = "post_votes"
POSTS_COL = "curator_posts"


def _vote_id(uid: str, post_id: str) -> str:
    return f"{uid}__{post_id}"


class VoteIn(BaseModel):
    value: int = Field(..., ge=-1, le=1)  # -1, 0, 1


@votes_router.post("/posts/{post_id}/vote")
async def cast_vote(post_id: str, body: VoteIn, user: dict = Depends(require_firebase_user)):
    """Set the caller's vote on `post_id`. value=0 removes the vote."""
    post_ref = fs.collection(POSTS_COL).document(post_id)
    post_snap = post_ref.get()
    if not post_snap.exists:
        raise HTTPException(status_code=404, detail="post_not_found")
    post_doc = post_snap.to_dict() or {}

    # Can't vote on your own post
    if post_doc.get("author_uid") == user["uid"]:
        raise HTTPException(status_code=400, detail="cannot_vote_own_post")

    vid = _vote_id(user["uid"], post_id)
    vref = fs.collection(VOTES_COL).document(vid)
    existing = vref.get()
    prev_value = int((existing.to_dict() or {}).get("value") or 0) if existing.exists else 0
    new_value = body.value

    if prev_value == new_value:
        return _current_totals(post_id, new_value)

    # Compute counter deltas
    # Going from prev_value → new_value
    up_delta = int(new_value == 1) - int(prev_value == 1)
    down_delta = int(new_value == -1) - int(prev_value == -1)
    score_delta = new_value - prev_value

    if new_value == 0:
        if existing.exists:
            vref.delete()
    else:
        vref.set({
            "post_uid": post_id,
            "voter_uid": user["uid"],
            "author_uid": post_doc.get("author_uid"),
            "value": new_value,
            "updated_at": firestore.SERVER_TIMESTAMP,
        }, merge=True)

    post_ref.set({
        "vote_up_count":   firestore.Increment(up_delta),
        "vote_down_count": firestore.Increment(down_delta),
        "vote_score":      firestore.Increment(score_delta),
    }, merge=True)

    # Also roll the author's aggregate popularity so we can sort curators/authors.
    if post_doc.get("author_uid"):
        fs.collection(USERS_COL).document(post_doc["author_uid"]).set({
            "author_vote_score": firestore.Increment(score_delta),
        }, merge=True)

    return _current_totals(post_id, new_value)


@votes_router.get("/posts/{post_id}/vote")
async def my_vote(post_id: str, user: dict = Depends(require_firebase_user)):
    vref = fs.collection(VOTES_COL).document(_vote_id(user["uid"], post_id))
    snap = vref.get()
    val = int((snap.to_dict() or {}).get("value") or 0) if snap.exists else 0
    return _current_totals(post_id, val)


def _current_totals(post_id: str, my_value: Optional[int] = None) -> dict:
    """Fetch the fresh totals from the post doc."""
    snap = fs.collection(POSTS_COL).document(post_id).get()
    d = snap.to_dict() or {} if snap.exists else {}
    return {
        "post_id": post_id,
        "vote_up_count":   int(d.get("vote_up_count") or 0),
        "vote_down_count": int(d.get("vote_down_count") or 0),
        "vote_score":      int(d.get("vote_score") or 0),
        "my_vote":         int(my_value or 0),
    }


__all__ = ["votes_router"]
