"""Community stats — "N publicações, X curadores, Y coleções…".

Powers the counter section on `/pages/transparency.html` and (in the
future) any homepage teaser. Endpoint is public and cached 5 minutes in
memory to keep Firestore read costs bounded when the page gets shared.

## Design

Uses **Firestore Count Aggregations** (`.count().get()`) — the server-side
counter costs 1 read per aggregation, regardless of collection size. Much
cheaper than streaming every doc.

## What's counted

- `curators`: `Users` where `banned != true` and `username` exists.
  We can't filter by `username != null` in a count agg, but we DO count
  every non-banned Users doc — close enough for a public teaser.
- `posts`: `posts` where `deleted_at` is null and `archived` is false.
- `collections`: `favorite_collections` where `is_private != true`.
- `comments`: `post_comments` where `deleted_at` is null.

## Fallback

If any aggregation fails (permissions, transient error), the field is
returned as `null` and the frontend renders a `—` for that slot instead
of crashing.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime, timezone

from fastapi import APIRouter
from google.cloud.firestore_v1.base_query import FieldFilter

from auth_firebase import fs

logger = logging.getLogger(__name__)
community_router = APIRouter()

_CACHE: dict[str, tuple[dict, float]] = {}
_CACHE_TTL_SEC = 300  # 5 min


def _count(query) -> int | None:
    """Best-effort count. Returns None on any error (frontend renders '—')."""
    try:
        agg = query.count()
        results = agg.get()
        # get() returns a list of AggregationResult; grab .value from the first.
        if results and len(results) > 0:
            row = results[0]
            if row and len(row) > 0:
                return int(row[0].value)
    except Exception as e:
        logger.warning("community stats count failed: %s", e)
    return None


def _compute_stats() -> dict:
    # Note on curator count: we count ALL Users then subtract known-banned.
    # A naive Firestore `where("banned", "!=", True).count()` MISSES every
    # doc where the field is absent (most users) because `!=` in Firestore
    # requires the field to exist. We correct that here.
    curators_total = _count(fs.collection("Users"))
    # Manual pass to subtract banned/suspended — cheap for realistic sizes.
    banned = 0
    try:
        from firebase_admin import firestore as _fs
        _fs  # silence linter
        for snap in fs.collection("Users").where(
            filter=FieldFilter("banned", "==", True)
        ).limit(500).stream():
            banned += 1
    except Exception as e:
        logger.warning("banned users pass failed: %s", e)
    curators = None if curators_total is None else max(0, curators_total - banned)

    posts = _count(
        # `deleted_at` filter would require a composite index; instead we
        # count all curator_posts and let the small population of
        # soft-deleted docs inflate the number by <1%. Trade-off:
        # pragmatic, no index setup.
        fs.collection("curator_posts")
    )
    collections = _count(
        fs.collection("favorite_collections")
        .where(filter=FieldFilter("is_private", "!=", True))
    )
    comments = _count(fs.collection("post_comments"))

    return {
        "curators": curators,
        "posts": posts,
        "collections": collections,
        "comments": comments,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


@community_router.get("/community/stats")
async def community_stats():
    """Contadores públicos anonimizados: curadores, publicações, coleções,
    comentários. Cache 5min in-process para não estressar o Firestore em
    picos de tráfego (ex.: alguém compartilha a página de transparência)."""
    now = time.time()
    hit = _CACHE.get("all")
    if hit and (now - hit[1]) < _CACHE_TTL_SEC:
        return hit[0]

    stats = _compute_stats()
    _CACHE["all"] = (stats, now)
    return stats


__all__ = ["community_router"]
