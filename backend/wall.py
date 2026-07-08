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
import hashlib
import logging
import time
import uuid
from collections import defaultdict, deque
from datetime import datetime, timezone, timedelta
from threading import Lock
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from firebase_admin import firestore
from pydantic import BaseModel, Field

from auth_firebase import (
    require_firebase_user, fs, USERS_COL, _serialize_user, _is_verified,
)

logger = logging.getLogger(__name__)
WALL_COL = "wall_messages"
WALL_REACT_COL = "wall_reactions"

wall_router = APIRouter()

# Match the article-comment reactions (post.js::REACTION_EMOJIS). Kept in the
# same order so the UI is instantly familiar to returning readers.
ALLOWED_REACTIONS = ("heart", "clap", "wow", "think", "laugh", "target")

# ---- Anti-spam rate limiter for anonymous reactions --------------------
# 20 reactions per 60s per anon fingerprint (IP + UA + msg batch).
_REACT_MAX = 20
_REACT_WINDOW = 60
_react_hits: dict[str, deque] = defaultdict(deque)
_react_lock = Lock()


def _anon_key(request: Request) -> str:
    """Fingerprint an anonymous reactor. Same shape as votes.py."""
    ip = (request.client.host if request.client else "0.0.0.0")
    fwd = request.headers.get("x-forwarded-for") or ""
    if fwd:
        ip = fwd.split(",")[0].strip()
    ua = request.headers.get("user-agent") or ""
    return hashlib.sha256(f"{ip}|{ua}".encode()).hexdigest()[:24]


def _check_react_rate_limit(voter_key: str) -> None:
    now = time.time()
    cutoff = now - _REACT_WINDOW
    with _react_lock:
        dq = _react_hits[voter_key]
        while dq and dq[0] < cutoff:
            dq.popleft()
        if len(dq) >= _REACT_MAX:
            retry_after = int(max(1, dq[0] + _REACT_WINDOW - now))
            raise HTTPException(
                status_code=429, detail="react_rate_limited",
                headers={"Retry-After": str(retry_after)},
            )
        dq.append(now)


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
    doc["id"] = msg_id
    doc["reactions"] = {k: 0 for k in ALLOWED_REACTIONS}
    return doc


def _react_counts_for(msg_ids: list[str]) -> dict[str, dict[str, int]]:
    """Batch fetch reaction counts for a list of message ids. Returns
    { msg_id: {kind: count, ...} }. Missing msgs default to 0-counters."""
    out: dict[str, dict[str, int]] = {mid: {k: 0 for k in ALLOWED_REACTIONS} for mid in msg_ids}
    if not msg_ids:
        return out
    try:
        q = fs.collection(WALL_REACT_COL).where(
            filter=firestore.FieldFilter("msg_id", "in", msg_ids[:30])
        )
        for snap in q.stream():
            d = snap.to_dict() or {}
            mid = d.get("msg_id")
            k = d.get("kind")
            if mid in out and k in ALLOWED_REACTIONS:
                out[mid][k] = int(d.get("count") or 0)
    except Exception as e:
        logger.warning("react_counts batch failed: %s", e)
    return out


@wall_router.get("/wall/messages")
async def list_messages(
    limit: int = Query(10, ge=1, le=100),
    offset: int = Query(0, ge=0),
):
    """Public feed — newest first, paginated. Default 10/page.

    Includes `total` (approx cap 200), per-message `reactions` counts, and
    `hot_this_week` = number of messages that received ≥1 reaction in the
    last 7 days (rendered as a "🔥 N recados quentes esta semana" pill).
    """
    q_base = fs.collection(WALL_COL).order_by(
        "created_at", direction=firestore.Query.DESCENDING
    )
    total_snaps = list(q_base.limit(200).stream())
    total = len(total_snaps)
    page_slice = total_snaps[offset:offset + limit]
    results: list[dict] = []
    for snap in page_slice:
        d = snap.to_dict() or {}
        d["id"] = snap.id
        results.append(d)
    counts = _react_counts_for([r["id"] for r in results])
    for r in results:
        r["reactions"] = counts.get(r["id"], {k: 0 for k in ALLOWED_REACTIONS})

    # Hot-this-week count: number of DISTINCT messages that received at least
    # one reaction whose `last_ts` falls within the last 7 days. Bounded scan.
    week_ago = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
    hot_ids: set[str] = set()
    try:
        hot_q = fs.collection(WALL_REACT_COL).where(
            filter=firestore.FieldFilter("last_ts", ">=", week_ago)
        ).limit(500)
        for snap in hot_q.stream():
            d = snap.to_dict() or {}
            if int(d.get("count") or 0) > 0:
                mid = d.get("msg_id")
                if mid:
                    hot_ids.add(mid)
    except Exception as e:
        logger.warning("hot_this_week count failed: %s", e)

    return {
        "results": results,
        "total": total,
        "limit": limit,
        "offset": offset,
        "has_more": offset + limit < total,
        "hot_this_week": len(hot_ids),
    }


@wall_router.post("/wall/messages/{msg_id}/react")
async def react_to_message(
    msg_id: str,
    request: Request,
    kind: str = Query(..., description="One of: clap|heart|idea|think"),
):
    """Anonymous emoji reaction — increments the counter for the given kind.
    Rate-limited by IP+UA fingerprint (20 reactions per 60s)."""
    if kind not in ALLOWED_REACTIONS:
        raise HTTPException(status_code=400, detail="invalid_kind")
    # Guard: message must exist.
    msg = fs.collection(WALL_COL).document(msg_id).get()
    if not msg.exists:
        raise HTTPException(status_code=404, detail="msg_not_found")
    _check_react_rate_limit(_anon_key(request))
    # One counter doc per (msg_id, kind). Uses Firestore atomic Increment.
    doc_id = f"{msg_id}__{kind}"
    ref = fs.collection(WALL_REACT_COL).document(doc_id)
    ref.set({
        "msg_id": msg_id,
        "kind": kind,
        "count": firestore.Increment(1),
        "last_ts": datetime.now(timezone.utc).isoformat(),
    }, merge=True)
    # Read back the new value so the client can update in place.
    latest = ref.get()
    total = int((latest.to_dict() or {}).get("count") or 0)
    return {"msg_id": msg_id, "kind": kind, "count": total}


@wall_router.get("/wall/messages/top-by-author/{username}")
async def top_messages_by_author(
    username: str,
    limit: int = Query(3, ge=1, le=10),
    days: int = Query(7, ge=1, le=90),
):
    """Public — top messages authored by `username` ranked by total reactions
    received in the last `days` window. Powers the "Seus recados mais amados
    esta semana" widget on the profile page. Reuses existing wall_reactions.

    - Only messages authored by the target user are considered.
    - Ranking key: sum of ALL reaction counts (all 6 emojis) whose `last_ts`
      falls within the window. Ties broken by created_at DESC.
    - Returns [] when the author has no messages or no reactions in window.
    """
    uname = (username or "").strip().lower()
    if not uname:
        raise HTTPException(status_code=400, detail="invalid_username")

    # 1. Fetch this author's messages (cap 200 — plenty for the widget).
    msg_q = fs.collection(WALL_COL).where(
        filter=firestore.FieldFilter("author_username", "==", uname)
    ).limit(200)
    msgs: dict[str, dict] = {}
    for snap in msg_q.stream():
        d = snap.to_dict() or {}
        d["id"] = snap.id
        msgs[snap.id] = d
    if not msgs:
        return {"results": []}

    # 2. Sum recent reactions per msg_id.
    week_ago = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
    per_msg_recent: dict[str, int] = {mid: 0 for mid in msgs}
    per_msg_reactions: dict[str, dict[str, int]] = {mid: {k: 0 for k in ALLOWED_REACTIONS} for mid in msgs}
    try:
        # Firestore `where in` supports up to 30 values — chunk if needed.
        mid_list = list(msgs.keys())
        for i in range(0, len(mid_list), 30):
            chunk = mid_list[i:i+30]
            react_q = fs.collection(WALL_REACT_COL).where(
                filter=firestore.FieldFilter("msg_id", "in", chunk)
            )
            for snap in react_q.stream():
                rd = snap.to_dict() or {}
                mid = rd.get("msg_id")
                kind = rd.get("kind")
                cnt = int(rd.get("count") or 0)
                if mid in per_msg_reactions and kind in ALLOWED_REACTIONS:
                    per_msg_reactions[mid][kind] = cnt
                    if (rd.get("last_ts") or "") >= week_ago:
                        per_msg_recent[mid] += cnt
    except Exception as e:
        logger.warning("top_messages_by_author react scan failed: %s", e)

    # 3. Rank by recent count DESC, tiebreak by created_at DESC.
    ranked = sorted(
        msgs.values(),
        key=lambda m: (per_msg_recent.get(m["id"], 0), m.get("created_at", "")),
        reverse=True,
    )
    top = [m for m in ranked if per_msg_recent.get(m["id"], 0) > 0][:limit]
    for m in top:
        m["reactions"] = per_msg_reactions.get(m["id"], {})
        m["reactions_recent"] = per_msg_recent.get(m["id"], 0)
    return {"results": top, "days": days}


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
