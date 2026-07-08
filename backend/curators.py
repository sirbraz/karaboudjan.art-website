"""
Featured curators endpoint — powers /pages/curators.html.

Ranks users where `curator=true` by recent activity: the sum of
`favorite_score` across their non-empty collections plus the number of posts
they published in the last 30 days.

Result is cached in `system/curators_cache` for 30 min. The cache stores the
full unfiltered list; `?area=...` filters in-memory over `curator_areas`.
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone, timedelta
from typing import Optional

from fastapi import APIRouter, HTTPException, Query
from google.cloud import firestore

from auth_firebase import (
    fs, USERS_COL, USERNAMES_COL, _serialize_user, _is_verified,
    is_valid_username, normalize_username,
)
from favorite_collections import (
    COL_COL, _load_items, _parse_iso, _serialize as _serialize_col,
)

logger = logging.getLogger(__name__)
curators_router = APIRouter()

POSTS_COL = "curator_posts"
CACHE_DOC = ("system", "curators_cache")
CACHE_TTL_SECONDS = 30 * 60
ACTIVITY_WINDOW_DAYS = 30


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _build_featured() -> list[dict]:
    """Compute the featured-curators list (uncached). O(curators)."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=ACTIVITY_WINDOW_DAYS)
    voted_cutoff = datetime.now(timezone.utc) - timedelta(days=7)

    # 1. Load every curator (small population, one scan)
    curators: list[tuple[str, dict]] = []
    for snap in fs.collection(USERS_COL).limit(500).stream():
        d = snap.to_dict() or {}
        if _is_verified(d.get("curator")):
            curators.append((snap.id, d))
    if not curators:
        return []

    # 2. Fan-out score computation
    results = []
    for uid, udoc in curators:
        # Prefer the precomputed `favorite_score_total` written by
        # favorite_collections._refresh_owner_total. Fall back to a scan
        # for users whose total has never been materialised yet.
        cached_total = udoc.get("favorite_score_total")
        if cached_total is not None:
            cols_score = int(cached_total)
        else:
            cols_score = 0

        # Regardless, we still need one collection to power the top-collection
        # preview. Prefer any collection the curator has pinned as "featured".
        # Otherwise fall back to their highest-score collection.
        top_col = None
        top_col_score = -1
        pinned_col = None
        for c_snap in (
            fs.collection(COL_COL)
            .where(filter=firestore.FieldFilter("uid", "==", uid))
            .limit(100)
            .stream()
        ):
            cd = c_snap.to_dict() or {}
            # Private collections don't count for public curator listings
            if cd.get("is_private"):
                continue
            s = int(cd.get("favorite_score") or 0)
            if cached_total is None:
                cols_score += s
            items = _load_items(cd, c_snap.id)
            if not items:
                continue
            if cd.get("pinned_as_featured"):
                pinned_col = {"doc": cd, "id": c_snap.id, "items": items}
            if s > top_col_score:
                top_col_score = s
                top_col = {"doc": cd, "id": c_snap.id, "items": items}
        # Pinned always wins over score-based selection
        if pinned_col is not None:
            top_col = pinned_col

        # Count posts in the last 30 days + track top-voted post in last 7 days
        # + accumulate total vote_score across all non-archived posts
        recent_posts = 0
        top_voted = None
        top_voted_score = -10**9
        vote_score_total = 0
        for p_snap in (
            fs.collection(POSTS_COL)
            .where(filter=firestore.FieldFilter("author_uid", "==", uid))
            .limit(200)
            .stream()
        ):
            pd = p_snap.to_dict() or {}
            if pd.get("archived"):
                continue
            dt = _parse_iso(pd.get("created_at") or "")
            if not dt:
                continue
            # Total accumulated vote score (can be negative)
            vote_score_total += int(pd.get("vote_score") or 0)
            if dt >= cutoff:
                recent_posts += 1
            # Top-voted post from the last 7 days (must have at least 1 upvote)
            if dt >= voted_cutoff:
                vs = int(pd.get("vote_score") or 0)
                if vs > top_voted_score and (int(pd.get("vote_up_count") or 0) > 0):
                    top_voted_score = vs
                    top_voted = pd

        # Score: give recent posts more weight than accumulated favs
        score = cols_score + recent_posts * 5
        if score <= 0 and not top_col and not top_voted:
            continue  # skip curators with no signal at all

        # Preview posts from the top collection (for the card)
        preview_posts = []
        if top_col:
            from posts import _serialize_post, _is_hidden_post
            for it in top_col["items"][:4]:
                pid = it.get("post_id")
                if not pid:
                    continue
                ps = fs.collection(POSTS_COL).document(pid).get()
                if ps.exists:
                    pd = ps.to_dict() or {}
                    if _is_hidden_post(pd):
                        continue
                    preview_posts.append(_serialize_post(pd))

        # Serialize top-voted post snapshot
        top_voted_serialized = None
        if top_voted:
            from posts import _serialize_post
            top_voted_serialized = _serialize_post(top_voted)

        results.append({
            "curator": _serialize_user(uid, udoc),
            "score": score,
            "recent_posts_30d": recent_posts,
            "favorite_score_total": cols_score,
            "vote_score_total": int(vote_score_total),
            "streak_weeks": int(udoc.get("posts_streak_weeks") or 0),
            "streak_best":  int(udoc.get("posts_streak_best")  or 0),
            "top_collection": (
                _serialize_col(top_col["doc"], top_col["items"]) if top_col else None
            ),
            "top_collection_preview": preview_posts,
            "top_voted_post": top_voted_serialized,
        })

    results.sort(key=lambda r: r["score"], reverse=True)
    return results


HOF_CACHE_TTL_SECONDS = 15 * 60
HOF_CACHE_DOC = ("system", "hall_of_fame_cache")


@curators_router.get("/curators/hall-of-fame")
async def curators_hall_of_fame(limit: int = Query(10, ge=1, le=20)):
    """Public — top users by all-time longest ACCESS streak (daily login streak).
    Cached 15 min in Firestore to avoid rescanning 1000 users each request.

    (Nome mantido para retrocompatibilidade — anteriormente ranqueava por
    `posts_streak_best`.)"""
    cache_ref = fs.collection(HOF_CACHE_DOC[0]).document(HOF_CACHE_DOC[1])
    cache_snap = cache_ref.get()
    cache = cache_snap.to_dict() if cache_snap.exists else None
    if cache:
        dt = _parse_iso(cache.get("updated_at") or "")
        fresh = dt is not None and (datetime.now(timezone.utc) - dt).total_seconds() < HOF_CACHE_TTL_SECONDS
        if fresh and isinstance(cache.get("results"), list):
            return {"results": cache["results"][:limit], "cached": True}

    results = []
    for snap in fs.collection(USERS_COL).limit(1000).stream():
        d = snap.to_dict() or {}
        best = int(d.get("access_streak_longest") or 0)
        if best <= 0:
            continue
        results.append({
            "curator": _serialize_user(snap.id, d),
            "streak_best":    best,
            "streak_current": int(d.get("access_streak_current") or 0),
        })
    results.sort(key=lambda r: (r["streak_best"], r["streak_current"]), reverse=True)
    results = results[:20]  # cache the top 20 so different limits hit cache
    cache_ref.set({"results": results, "updated_at": _now_iso()}, merge=False)
    return {"results": results[:limit], "cached": False}


HOF_VOTES_CACHE_DOC = ("system", "hall_of_fame_votes_cache")


@curators_router.get("/curators/hall-of-fame-votes")
async def curators_hall_of_fame_votes(limit: int = Query(10, ge=1, le=20)):
    """Public — top curators by all-time `author_vote_score`.

    Cache 15 min. Igual ao endpoint clássico de streak, mas ranqueia pela
    soma de upvotes-downvotes recebidos pelo autor nas publicações."""
    cache_ref = fs.collection(HOF_VOTES_CACHE_DOC[0]).document(HOF_VOTES_CACHE_DOC[1])
    cache_snap = cache_ref.get()
    cache = cache_snap.to_dict() if cache_snap.exists else None
    if cache:
        dt = _parse_iso(cache.get("updated_at") or "")
        fresh = dt is not None and (datetime.now(timezone.utc) - dt).total_seconds() < HOF_CACHE_TTL_SECONDS
        if fresh and isinstance(cache.get("results"), list):
            return {"results": cache["results"][:limit], "cached": True}

    results = []
    for snap in fs.collection(USERS_COL).limit(1000).stream():
        d = snap.to_dict() or {}
        score = int(d.get("author_vote_score") or 0)
        if score <= 0:
            continue
        results.append({
            "curator": _serialize_user(snap.id, d),
            "vote_score":  score,
            "streak_best": int(d.get("posts_streak_best")  or 0),
            "streak_current": int(d.get("posts_streak_weeks") or 0),
        })
    results.sort(key=lambda r: (r["vote_score"], r["streak_best"]), reverse=True)
    results = results[:20]
    cache_ref.set({"results": results, "updated_at": _now_iso()}, merge=False)
    return {"results": results[:limit], "cached": False}


@curators_router.get("/curators/featured")
async def curators_featured(
    limit: int = Query(12, ge=1, le=30),
    area: Optional[str] = Query(None, pattern="^(books|films|series|people)$"),
):
    """Public — top curators by recent activity. Cached 30 min in Firestore."""
    cache_ref = fs.collection(CACHE_DOC[0]).document(CACHE_DOC[1])
    cache_snap = cache_ref.get()
    cache = cache_snap.to_dict() if cache_snap.exists else None
    fresh = False
    if cache:
        dt = _parse_iso(cache.get("updated_at") or "")
        fresh = dt is not None and (datetime.now(timezone.utc) - dt).total_seconds() < CACHE_TTL_SECONDS

    if fresh and isinstance(cache.get("results"), list):
        results = cache["results"]
        cached = True
    else:
        results = _build_featured()
        cache_ref.set({"results": results, "updated_at": _now_iso()}, merge=False)
        cached = False

    # Filter by area (checks curator_areas array)
    if area:
        results = [
            r for r in results
            if area in (r.get("curator") or {}).get("curator_areas", [])
        ]

    return {"results": results[:limit], "cached": cached}


# ---------------------------------------------------------------------------
# Curator details + streak history — powers /pages/curator.html
# ---------------------------------------------------------------------------

def _iso_week_key(dt: datetime) -> str:
    y, w, _ = dt.isocalendar()
    return f"{y}-W{w:02d}"


def _iso_week_start_date(iso_key: str) -> Optional[datetime]:
    """Return the Monday (00:00 UTC) that starts the given ISO week."""
    try:
        year_s, week_s = iso_key.split("-W")
        year, week = int(year_s), int(week_s)
    except Exception:
        return None
    # ISO weekday=1 (Monday) of that week.
    return datetime.fromisocalendar(year, week, 1).replace(tzinfo=timezone.utc)


def _prev_iso_week_key(current: str) -> Optional[str]:
    dt = _iso_week_start_date(current)
    if dt is None:
        return None
    prev = dt - timedelta(days=7)
    return _iso_week_key(prev)


def _resolve_username_to_uid(username: str) -> Optional[str]:
    """Same fallback logic as auth_firebase.get_user_profile."""
    if not is_valid_username(username)[0]:
        return None
    key = normalize_username(username)
    reservation = fs.collection(USERNAMES_COL).document(key).get()
    if reservation.exists:
        return reservation.get("uid")
    q = (
        fs.collection(USERS_COL)
        .where(filter=firestore.FieldFilter("username", "==", key))
        .limit(1)
    )
    for snap in q.stream():
        return snap.id
    return None


@curators_router.get("/curators/{username}/streak-history")
async def curator_streak_history(
    username: str,
    weeks: int = Query(12, ge=4, le=52),
):
    """Public — returns the last `weeks` ISO weeks with post counts per week
    plus the current/best streak snapshot. Powers the weekly bar chart on the
    curator details page."""
    uid = _resolve_username_to_uid(username)
    if not uid:
        raise HTTPException(status_code=404, detail="not_found")

    user_snap = fs.collection(USERS_COL).document(uid).get()
    if not user_snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    udoc = user_snap.to_dict() or {}

    # Build the fixed window of ISO week keys ending at the current week.
    now = datetime.now(timezone.utc)
    current_key = _iso_week_key(now)
    window: list[str] = []
    key = current_key
    for _ in range(weeks):
        window.append(key)
        p = _prev_iso_week_key(key)
        if p is None:
            break
        key = p
    window.reverse()  # oldest → newest

    # Count posts per week (only within window; ignore older).
    counts: dict[str, int] = {k: 0 for k in window}
    oldest_start = _iso_week_start_date(window[0]) if window else now
    q = (
        fs.collection(POSTS_COL)
        .where(filter=firestore.FieldFilter("author_uid", "==", uid))
        .limit(500)
    )
    for snap in q.stream():
        pd = snap.to_dict() or {}
        dt = _parse_iso(pd.get("created_at") or "")
        if not dt or dt < oldest_start:
            continue
        k = _iso_week_key(dt)
        if k in counts:
            counts[k] += 1

    return {
        "curator": _serialize_user(uid, udoc),
        "current": int(udoc.get("posts_streak_weeks") or 0),
        "best": int(udoc.get("posts_streak_best") or 0),
        "last_iso_week": udoc.get("posts_streak_last_iso_week") or None,
        "favorite_score_total": int(udoc.get("favorite_score_total") or 0),
        "weeks": [
            {
                "iso_week": k,
                "count": counts[k],
                "start_date": (
                    _iso_week_start_date(k).date().isoformat()
                    if _iso_week_start_date(k) else None
                ),
            }
            for k in window
        ],
    }


__all__ = ["curators_router"]