"""
openlibrary.py — Open Library search proxy for the Karaboudjan book catalog.

Why proxy on the server:
  1. CORS — Open Library allows browser calls but rate-limits by IP; server-side
     lets us pool the request budget across all users.
  2. Uniform shape — OL returns a wide payload; we normalize to the small
     shape our frontend already understands (id, title, author, cover_url,
     first_publish_year).
  3. Caching — 5-minute in-memory LRU keyed by (query, limit). Prevents
     hammering OL on every keystroke.

Endpoints:
  GET  /api/books/search?q={query}&limit={n}     — public, cached
  GET  /api/books/{ol_id}                        — public, cached (details)

`ol_id` is the OL work id, e.g. `OL27512W` — we adopt it as our canonical
book id across the app.
"""
from __future__ import annotations
import logging
import time
from typing import Optional
from urllib.parse import quote

import httpx
from fastapi import APIRouter, HTTPException, Query

logger = logging.getLogger("openlibrary")

ol_router = APIRouter(prefix="/api/books")

OL_BASE = "https://openlibrary.org"
COVER_BASE = "https://covers.openlibrary.org/b/id"

# Simple TTL cache. Bounded to 512 entries (search + details combined).
_cache: dict[str, tuple[float, dict]] = {}
_CACHE_TTL = 300  # 5 min
_CACHE_MAX = 512


def _cache_get(key: str) -> Optional[dict]:
    entry = _cache.get(key)
    if not entry:
        return None
    ts, val = entry
    if time.time() - ts > _CACHE_TTL:
        _cache.pop(key, None)
        return None
    return val


def _cache_set(key: str, val: dict) -> None:
    if len(_cache) >= _CACHE_MAX:
        # Cheap eviction: drop oldest
        oldest = min(_cache.items(), key=lambda kv: kv[1][0])[0]
        _cache.pop(oldest, None)
    _cache[key] = (time.time(), val)


def _cover_url(cover_id: Optional[int], size: str = "M") -> Optional[str]:
    if not cover_id:
        return None
    return f"{COVER_BASE}/{cover_id}-{size}.jpg"


def _work_id_from_key(key: str) -> Optional[str]:
    """`/works/OL27512W` → `OL27512W`."""
    if not key:
        return None
    return key.rsplit("/", 1)[-1] or None


def _normalize_search_doc(d: dict) -> dict:
    """Squash an OL search doc into our compact book shape."""
    return {
        "id":                _work_id_from_key(d.get("key") or ""),
        "title":             d.get("title") or "",
        "author":            (d.get("author_name") or ["Autor desconhecido"])[0],
        "authors":           d.get("author_name") or [],
        "first_publish_year": d.get("first_publish_year"),
        "cover_id":          d.get("cover_i"),
        "cover_url":         _cover_url(d.get("cover_i"), "M"),
        "cover_url_large":   _cover_url(d.get("cover_i"), "L"),
        "edition_count":     d.get("edition_count") or 0,
        "language":          (d.get("language") or [None])[0],
        "isbn":              (d.get("isbn") or [None])[0],
    }


@ol_router.get("/search")
async def search_books(
    q: str = Query(..., min_length=2, max_length=200),
    limit: int = Query(10, ge=1, le=25),
):
    """Full-text book search proxied through Open Library."""
    q_norm = q.strip()
    if not q_norm:
        raise HTTPException(status_code=400, detail="empty_query")
    cache_key = f"search::{q_norm.lower()}::{limit}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    url = f"{OL_BASE}/search.json"
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(url, params={
                "q": q_norm,
                "limit": limit,
                # Only pull the fields we actually normalize; keeps payload small.
                "fields": "key,title,author_name,first_publish_year,cover_i,edition_count,language,isbn",
            })
        r.raise_for_status()
        raw = r.json()
    except Exception as e:
        logger.warning("OL search failed for %r: %s", q_norm, e)
        raise HTTPException(status_code=502, detail="openlibrary_unreachable")

    docs = raw.get("docs") or []
    results = [_normalize_search_doc(d) for d in docs if d.get("key")]
    payload = {"query": q_norm, "count": len(results), "results": results}
    _cache_set(cache_key, payload)
    return payload


@ol_router.get("/{ol_id}")
async def get_book(ol_id: str):
    """Fetch a single work by Open Library id (`OL27512W`)."""
    if not ol_id.startswith("OL"):
        raise HTTPException(status_code=400, detail="invalid_ol_id")
    cache_key = f"work::{ol_id}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    url = f"{OL_BASE}/works/{quote(ol_id)}.json"
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(url)
        if r.status_code == 404:
            raise HTTPException(status_code=404, detail="not_found")
        r.raise_for_status()
        data = r.json()
    except HTTPException:
        raise
    except Exception as e:
        logger.warning("OL work fetch failed for %s: %s", ol_id, e)
        raise HTTPException(status_code=502, detail="openlibrary_unreachable")

    # `description` can be a string OR a {value, type} object.
    desc = data.get("description")
    if isinstance(desc, dict):
        desc = desc.get("value")
    covers = data.get("covers") or []
    payload = {
        "id":              ol_id,
        "title":           data.get("title") or "",
        "description":     desc or "",
        "cover_id":        covers[0] if covers else None,
        "cover_url":       _cover_url(covers[0] if covers else None, "M"),
        "cover_url_large": _cover_url(covers[0] if covers else None, "L"),
        "subjects":        (data.get("subjects") or [])[:20],
        "author_keys":     [(a.get("author") or {}).get("key") for a in (data.get("authors") or []) if a.get("author")],
    }
    _cache_set(cache_key, payload)
    return payload


@ol_router.get("/{ol_id}/reviews")
async def list_reviews_for_book(ol_id: str, limit: int = 20):
    """List all Karaboudjan community reviews (curator_posts) linked to a
    given Open Library work id. Ordered newest-first.

    A "review" here = any published post (publication or recommendation)
    where `book_id == ol_id`. We import Firestore lazily to keep this
    module cheap for search-only callers.
    """
    if not ol_id.startswith("OL"):
        raise HTTPException(status_code=400, detail="invalid_ol_id")
    from auth_firebase import fs as _fs
    from firebase_admin import firestore as _firestore
    from posts import _serialize_post, ALLOWED_AREAS, POSTS_COL
    q = (
        _fs.collection(POSTS_COL)
        .where(filter=_firestore.FieldFilter("book_id", "==", ol_id))
        .limit(min(max(limit, 1), 50))
    )
    results = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        if d.get("archived") or d.get("pending_delete_at"):
            continue
        if d.get("area") not in ALLOWED_AREAS:
            continue
        results.append(_serialize_post(d))
    # Sort newest first (Firestore where+order_by needs an index; sort in-mem is fine at 50 max)
    results.sort(key=lambda p: (p.get("created_at") or ""), reverse=True)
    return {"book_id": ol_id, "count": len(results), "results": results}


# Cache the OL trending pool separately (longer TTL — it barely changes).
_TRENDING_TTL = 3600  # 1h
_trending_cache: tuple[float, list[dict]] | None = None


async def _fetch_ol_trending(limit: int = 60) -> list[dict]:
    """Fetch a pool of popular/trending books from Open Library. Cached
    for an hour so the Estante feed is nearly free after warmup. Returns
    normalized book dicts (same shape as _normalize_search_doc)."""
    global _trending_cache
    now = time.time()
    if _trending_cache and (now - _trending_cache[0] < _TRENDING_TTL):
        return _trending_cache[1]

    url = f"{OL_BASE}/trending/monthly.json"
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(url, params={"limit": limit})
        r.raise_for_status()
        raw = r.json()
    except Exception as e:
        logger.warning("OL trending fetch failed: %s", e)
        return []

    docs = raw.get("works") or []
    pool: list[dict] = []
    for d in docs:
        wid = _work_id_from_key(d.get("key") or "")
        if not wid or not wid.startswith("OL"):
            continue
        pool.append({
            "id":                wid,
            "title":             d.get("title") or "",
            "author":            (d.get("author_name") or ["Autor desconhecido"])[0],
            "authors":           d.get("author_name") or [],
            "first_publish_year": d.get("first_publish_year"),
            "cover_id":          d.get("cover_i"),
            "cover_url":         _cover_url(d.get("cover_i"), "M"),
            "cover_url_large":   _cover_url(d.get("cover_i"), "L"),
        })
    _trending_cache = (now, pool)
    return pool


@ol_router.get("")
async def list_community_books(page: int = 1, limit: int = 15):
    """Public Karaboudjan "Estante". Merges two sources so the shelf works
    even when the community is small:
      1. Books the community has interacted with (post/reading-list) —
         ranked by activity and shown first with an activity chip.
      2. Open Library trending pool — fills remaining slots so new visitors
         still see something to explore.

    Only the minimum OL fields are fetched (title/author/cover/year).
    Reviews, ratings and reader counts stay in our own Firestore.
    """
    from auth_firebase import fs as _fs
    from firebase_admin import firestore as _firestore
    from posts import POSTS_COL
    # Collect unique book_ids from posts AND reading_lists — each with
    # a small counter so we can rank by community activity.
    activity: dict[str, dict] = {}

    def _touch(bid: str, source: str) -> None:
        if not bid or not isinstance(bid, str) or not bid.startswith("OL"):
            return
        row = activity.setdefault(bid, {"post_count": 0, "reader_count": 0})
        if source == "post":
            row["post_count"] += 1
        elif source == "reader":
            row["reader_count"] += 1

    for snap in _fs.collection(POSTS_COL).where(
        filter=_firestore.FieldFilter("area", "==", "books")
    ).stream():
        d = snap.to_dict() or {}
        if d.get("archived") or d.get("pending_delete_at"):
            continue
        _touch(d.get("book_id"), "post")

    for snap in _fs.collection("reading_lists").stream():
        d = snap.to_dict() or {}
        _touch(d.get("book_id"), "reader")

    # Rank by activity: posts weigh more than list adds.
    sorted_ids = sorted(
        activity.items(),
        key=lambda kv: (kv[1]["post_count"] * 3 + kv[1]["reader_count"]),
        reverse=True,
    )
    community_ids = [bid for bid, _ in sorted_ids]

    # Trending pool from OL, minus ids already covered by the community.
    trending = await _fetch_ol_trending(60)
    community_set = set(community_ids)
    trending_ids = [t["id"] for t in trending if t["id"] not in community_set]
    trending_map = {t["id"]: t for t in trending}

    # Merge: community first, then trending fill.
    merged_ids = community_ids + trending_ids
    total = len(merged_ids)
    limit = max(1, min(limit, 50))
    page = max(1, page)
    start = (page - 1) * limit
    page_ids = merged_ids[start:start + limit]

    import asyncio

    async def _one(bid: str) -> Optional[dict]:
        # Community books hit /works/{id}.json (via get_book) so we get the
        # rich cover; trending pool already has enough fields to skip the
        # extra hop.
        if bid in community_set:
            try:
                data = await get_book(bid)
            except HTTPException:
                data = None
        else:
            data = None

        if not data:
            src = trending_map.get(bid)
            if src:
                data = {
                    "id": src["id"],
                    "title": src["title"],
                    "description": "",
                    "cover_id": src.get("cover_id"),
                    "cover_url": src.get("cover_url"),
                    "cover_url_large": src.get("cover_url_large"),
                    "subjects": [],
                    "author_keys": [],
                }
        if not data:
            return None
        # Attach author label from trending (if we have it) since /works
        # doesn't inline author names.
        author_label = ""
        if bid in trending_map:
            author_label = trending_map[bid].get("author") or ""
        act = activity.get(bid, {})
        return {
            **data,
            "author":       author_label,
            "post_count":   act.get("post_count", 0),
            "reader_count": act.get("reader_count", 0),
        }

    results = await asyncio.gather(*[_one(b) for b in page_ids])
    results = [r for r in results if r]
    return {
        "page": page,
        "limit": limit,
        "total": total,
        "total_pages": max(1, (total + limit - 1) // limit),
        "results": results,
    }


__all__ = ["ol_router"]
