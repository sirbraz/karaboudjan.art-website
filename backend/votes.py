"""
votes.py — Reddit-style upvote/downvote system for publications.

Users can:
  - Upvote (+1), downvote (-1), or remove their vote (0).
  - Signed-in users vote via their uid.
  - Anonymous users vote via a hash of their IP + User-Agent (weak but
    deters casual spam; not a security boundary).
"""
from __future__ import annotations
import hashlib
import logging
import time
from collections import defaultdict, deque
from threading import Lock
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from firebase_admin import firestore

from auth_firebase import fs, USERS_COL

logger = logging.getLogger(__name__)
votes_router = APIRouter()

VOTES_COL = "post_votes"
POSTS_COL = "curator_posts"

# --- Rate limiter for anonymous voters -----------------------------------
# Sliding window: max N votes per anon voter_key per window (seconds).
# Values are conservative — legit anon readers rarely vote >5/min.
ANON_RATE_MAX = 5           # votes allowed
ANON_RATE_WINDOW_SEC = 60   # per this many seconds
_anon_vote_hits: dict[str, deque] = defaultdict(deque)
_anon_vote_lock = Lock()


def _check_anon_rate_limit(voter_key: str) -> None:
    """Raise HTTPException(429) if this anon voter has exceeded the sliding
    window budget. Signed-in users bypass this (called only for voter_type=='anon').
    Kept in-memory (per-worker) — acceptable for spam deterrence; sophisticated
    attackers would need a distributed backend."""
    now = time.time()
    cutoff = now - ANON_RATE_WINDOW_SEC
    with _anon_vote_lock:
        dq = _anon_vote_hits[voter_key]
        # Drop expired hits from the left.
        while dq and dq[0] < cutoff:
            dq.popleft()
        if len(dq) >= ANON_RATE_MAX:
            retry_after = int(max(1, dq[0] + ANON_RATE_WINDOW_SEC - now))
            raise HTTPException(
                status_code=429,
                detail="anon_vote_rate_limited",
                headers={"Retry-After": str(retry_after)},
            )
        dq.append(now)


def _vote_id(voter_key: str, post_id: str) -> str:
    return f"{voter_key}__{post_id}"


def _client_ip(request: Request) -> str:
    """Best-effort client IP behind reverse proxy."""
    xff = request.headers.get("x-forwarded-for") or ""
    if xff:
        return xff.split(",")[0].strip()
    return (request.client.host if request.client else "0.0.0.0")


def _voter_key(request: Request) -> tuple[str, str]:
    """Return (voter_key, voter_type) — either signed-in uid or IP+UA hash."""
    # Try signed-in first
    auth_hdr = request.headers.get("authorization") or request.headers.get("Authorization") or ""
    if auth_hdr.lower().startswith("bearer "):
        try:
            from firebase_admin import auth as fb_auth
            decoded = fb_auth.verify_id_token(auth_hdr.split(" ", 1)[1])
            return (decoded["uid"], "user")
        except Exception:
            pass
    # Fallback: hash of IP + short UA prefix so a browser update doesn't reset.
    ua = (request.headers.get("user-agent") or "")[:80]
    salt = "kar_vote_anon_v1"
    raw = f"{_client_ip(request)}|{ua}|{salt}"
    h = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]
    return (f"anon:{h}", "anon")


class VoteIn(BaseModel):
    value: int = Field(..., ge=-1, le=1)  # -1, 0, 1


@votes_router.post("/posts/{post_id}/vote")
async def cast_vote(post_id: str, body: VoteIn, request: Request):
    """Set the caller's vote on `post_id`. value=0 removes the vote.
    Works both authenticated and anonymously (IP+UA fingerprint).

    Uses a Firestore transaction so double-taps and concurrent votes from
    the same voter can't produce inconsistent counters:
      - read vote doc → compute deltas → write vote + post counters
      atomically as a single unit.
    """
    post_ref = fs.collection(POSTS_COL).document(post_id)
    post_snap = post_ref.get()
    if not post_snap.exists:
        raise HTTPException(status_code=404, detail="post_not_found")
    post_doc = post_snap.to_dict() or {}

    voter_key, voter_type = _voter_key(request)
    # Only signed-in users can be author of a post, so this only applies to them
    if voter_type == "user" and post_doc.get("author_uid") == voter_key:
        raise HTTPException(status_code=400, detail="cannot_vote_own_post")

    # Anti-spam: throttle anonymous voters (kept OUTSIDE the transaction —
    # rate-limit is best-effort and shouldn't be retried).
    if voter_type == "anon":
        _check_anon_rate_limit(voter_key)

    vid = _vote_id(voter_key, post_id)
    vref = fs.collection(VOTES_COL).document(vid)
    new_value = body.value
    author_uid = post_doc.get("author_uid")

    @firestore.transactional
    def _txn(tx):
        existing = vref.get(transaction=tx)
        prev_value = int((existing.to_dict() or {}).get("value") or 0) if existing.exists else 0
        if prev_value == new_value:
            return prev_value, 0, 0, 0
        up_delta = int(new_value == 1) - int(prev_value == 1)
        down_delta = int(new_value == -1) - int(prev_value == -1)
        score_delta = new_value - prev_value

        if new_value == 0:
            if existing.exists:
                tx.delete(vref)
        else:
            tx.set(vref, {
                "post_uid": post_id,
                "voter_key": voter_key,
                "voter_type": voter_type,
                "author_uid": author_uid,
                "value": new_value,
                "updated_at": firestore.SERVER_TIMESTAMP,
            }, merge=True)

        tx.set(post_ref, {
            "vote_up_count":   firestore.Increment(up_delta),
            "vote_down_count": firestore.Increment(down_delta),
            "vote_score":      firestore.Increment(score_delta),
        }, merge=True)

        # Only signed-in votes bump the author's aggregate popularity score
        # (anonymous votes count for the POST but not for the AUTHOR ranking,
        # to reduce ranking-manipulation surface).
        if voter_type == "user" and author_uid:
            tx.set(fs.collection(USERS_COL).document(author_uid), {
                "author_vote_score": firestore.Increment(score_delta),
            }, merge=True)

        return prev_value, up_delta, down_delta, score_delta

    _prev, _u, _d, _s = _txn(fs.transaction())
    return _current_totals(post_id, new_value)


@votes_router.get("/posts/{post_id}/vote")
async def my_vote(post_id: str, request: Request):
    voter_key, _voter_type = _voter_key(request)
    vref = fs.collection(VOTES_COL).document(_vote_id(voter_key, post_id))
    snap = vref.get()
    val = int((snap.to_dict() or {}).get("value") or 0) if snap.exists else 0
    return _current_totals(post_id, val)


def _current_totals(post_id: str, my_value: Optional[int] = None) -> dict:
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
