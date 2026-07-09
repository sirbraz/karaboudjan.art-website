"""
content_stats.py — Ratings + aggregated stats for books/films/series.

## Data model

### `content_ratings` (Firestore)
Doc id: `{uid}_{content_kind}_{content_id}` — one rating per user per item.
Fields:
    uid            str
    content_kind   Literal["book", "film", "series"]
    content_id     str
    score          int  (1-5)
    created_at     ISO8601
    updated_at     ISO8601

### Aggregation (reading counts)
For `content_kind == "book"`, list counts come from `reading_lists`:
    read / reading / dropped / want
For films/series, no reading list exists yet — only rating aggregate.

### Average reading time (books only)
For every user with BOTH `started_at` and `finished_at` on the same book,
compute delta in days, then average.

Endpoints (all under /api):
    GET    /api/content/{kind}/{id}/stats          — public aggregate
    POST   /api/ratings/{kind}/{id}    body {score:int}
    DELETE /api/ratings/{kind}/{id}                — remove caller's rating
    GET    /api/ratings/{kind}/{id}/me             — my rating (or null)
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from firebase_admin import firestore
from pydantic import BaseModel, Field

from auth_firebase import fs, require_firebase_user, require_active_user

logger = logging.getLogger("content_stats")

RATINGS_COL = "content_ratings"
LISTS_COL   = "reading_lists"

VALID_KINDS = ("book", "film", "series")

content_stats_router = APIRouter(prefix="/api")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _rating_id(uid: str, kind: str, cid: str) -> str:
    return f"{uid}_{kind}_{cid}"


def _validate_kind(kind: str) -> None:
    if kind not in VALID_KINDS:
        raise HTTPException(status_code=400, detail="invalid_kind")


# ---------- Rating write endpoints ----------
class RatingIn(BaseModel):
    score: int = Field(ge=1, le=5)


@content_stats_router.post("/ratings/{kind}/{content_id}")
async def set_rating(
    kind: str,
    content_id: str,
    body: RatingIn,
    user: dict = Depends(require_active_user),
):
    _validate_kind(kind)
    rid = _rating_id(user["uid"], kind, content_id)
    now = _now_iso()
    ref = fs.collection(RATINGS_COL).document(rid)
    existing = ref.get()
    prev = existing.to_dict() if existing.exists else {}
    ref.set({
        "uid": user["uid"],
        "content_kind": kind,
        "content_id": content_id,
        "score": int(body.score),
        "created_at": prev.get("created_at") or now,
        "updated_at": now,
    })
    return {"ok": True, "score": int(body.score)}


@content_stats_router.delete("/ratings/{kind}/{content_id}")
async def remove_rating(
    kind: str,
    content_id: str,
    user: dict = Depends(require_firebase_user),
):
    _validate_kind(kind)
    ref = fs.collection(RATINGS_COL).document(_rating_id(user["uid"], kind, content_id))
    if ref.get().exists:
        ref.delete()
        return {"ok": True, "removed": True}
    return {"ok": True, "removed": False}


@content_stats_router.get("/ratings/{kind}/{content_id}/me")
async def get_my_rating(
    kind: str,
    content_id: str,
    user: dict = Depends(require_firebase_user),
):
    _validate_kind(kind)
    snap = fs.collection(RATINGS_COL).document(_rating_id(user["uid"], kind, content_id)).get()
    if not snap.exists:
        return {"score": None}
    return {"score": int(snap.get("score") or 0)}


# ---------- Aggregate stats ----------
def _aggregate_reading_lists(book_id: str) -> dict:
    """Counts + reading-time metrics for a book from `reading_lists`."""
    counts = {"read": 0, "reading": 0, "dropped": 0, "want": 0}
    deltas_days: list[float] = []
    q = fs.collection(LISTS_COL).where(
        filter=firestore.FieldFilter("book_id", "==", book_id)
    )
    for snap in q.stream():
        d = snap.to_dict() or {}
        lt = d.get("list")
        if lt in counts:
            counts[lt] += 1
        started = d.get("started_at")
        finished = d.get("finished_at")
        if started and finished:
            try:
                s = datetime.fromisoformat(started.replace("Z", "+00:00"))
                f = datetime.fromisoformat(finished.replace("Z", "+00:00"))
                delta = (f - s).total_seconds() / 86400.0
                if 0 <= delta <= 730:  # cap at 2 years to filter outliers
                    deltas_days.append(delta)
            except Exception:
                pass
    avg_days = round(sum(deltas_days) / len(deltas_days), 1) if deltas_days else None
    return {
        "counts": counts,
        "avg_reading_days": avg_days,
        "reading_time_samples": len(deltas_days),
    }


def _aggregate_ratings(kind: str, content_id: str) -> dict:
    """Average score + count for a content item."""
    total = 0
    count = 0
    dist = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0}
    q = (
        fs.collection(RATINGS_COL)
        .where(filter=firestore.FieldFilter("content_kind", "==", kind))
        .where(filter=firestore.FieldFilter("content_id", "==", content_id))
    )
    for snap in q.stream():
        s = int(snap.get("score") or 0)
        if 1 <= s <= 5:
            total += s
            count += 1
            dist[s] += 1
    avg = round(total / count, 2) if count else None
    return {"avg_rating": avg, "rating_count": count, "distribution": dist}


@content_stats_router.get("/content/{kind}/{content_id}/stats")
async def get_content_stats(kind: str, content_id: str):
    """Public aggregate stats for one book/film/series.

    Books get reading-list counts + reading-time average. Films/series only
    get rating aggregates today — same schema, ready to plug when list
    support lands for them.
    """
    _validate_kind(kind)
    ratings = _aggregate_ratings(kind, content_id)
    payload = {
        "content_kind": kind,
        "content_id": content_id,
        "avg_rating": ratings["avg_rating"],
        "rating_count": ratings["rating_count"],
        "rating_distribution": ratings["distribution"],
    }
    if kind == "book":
        reading = _aggregate_reading_lists(content_id)
        payload["reader_count"]     = reading["counts"]["read"]
        payload["reading_count"]    = reading["counts"]["reading"]
        payload["dropped_count"]    = reading["counts"]["dropped"]
        payload["want_count"]       = reading["counts"]["want"]
        payload["avg_reading_days"] = reading["avg_reading_days"]
        payload["reading_time_samples"] = reading["reading_time_samples"]
    return payload


__all__ = ["content_stats_router"]
