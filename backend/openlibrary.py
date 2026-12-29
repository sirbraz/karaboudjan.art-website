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
import os
import time
from typing import Optional
from urllib.parse import quote

import httpx
from fastapi import APIRouter, HTTPException, Query

logger = logging.getLogger("openlibrary")

ol_router = APIRouter(prefix="/api/books")

# Defaults are the official Open Library endpoints. The env overrides exist so
# isolated/integration environments can point to a local contract-compatible
# fixture without changing production behaviour (unset in production).
OL_BASE = os.environ.get("OPENLIBRARY_BASE_URL", "https://openlibrary.org").rstrip("/")
COVER_BASE = os.environ.get("OPENLIBRARY_COVER_BASE_URL", "https://covers.openlibrary.org/b/id").rstrip("/")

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


# Cache OL popular-books pool. We fetch it in 100-book chunks lazily as the
# user paginates deeper — cached for an hour so consecutive pages become
# free. Keyed by offset since each chunk is independent.
_POPULAR_TTL = 3600  # 1h
_popular_cache: dict[int, tuple[float, list[dict]]] = {}
_POPULAR_TOTAL_CAP = 1500   # Hard ceiling on OL popular books surfaced

# Broad query that returns a huge, stable pool of popular books. `subject:fiction`
# is a well-indexed, deterministic starting point and OL orders it by relevance
# (which correlates with reading-log activity). Offsets up to a few thousand are
# supported without server errors — beyond that, OL sometimes 500s.
_POPULAR_QUERY = "subject:fiction"
_POPULAR_CHUNK = 100   # OL page size we fetch behind the scenes
_POPULAR_FIELDS = "key,title,author_name,first_publish_year,cover_i,edition_count"


async def _fetch_ol_popular_chunk(offset: int) -> list[dict]:
    """Fetch a single 100-book chunk of OL popular books at the given offset.
    Cached individually so paginating back and forth stays cheap.
    """
    now = time.time()
    cached = _popular_cache.get(offset)
    if cached and (now - cached[0] < _POPULAR_TTL):
        return cached[1]

    url = f"{OL_BASE}/search.json"
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            r = await client.get(url, params={
                "q":      _POPULAR_QUERY,
                "limit":  _POPULAR_CHUNK,
                "offset": offset,
                "fields": _POPULAR_FIELDS,
            })
        r.raise_for_status()
        raw = r.json()
    except Exception as e:
        logger.warning("OL popular chunk offset=%s failed: %s", offset, e)
        return []

    docs = raw.get("docs") or []
    pool: list[dict] = []
    for d in docs:
        wid = _work_id_from_key(d.get("key") or "")
        if not wid or not wid.startswith("OL"):
            continue
        # De-duplicate against ids that may repeat across chunks (rare but
        # OL search can return the same work across pages when re-indexed).
        pool.append({
            "id":                 wid,
            "title":              d.get("title") or "",
            "author":             (d.get("author_name") or ["Autor desconhecido"])[0],
            "authors":            d.get("author_name") or [],
            "first_publish_year": d.get("first_publish_year"),
            "cover_id":           d.get("cover_i"),
            "cover_url":          _cover_url(d.get("cover_i"), "M"),
            "cover_url_large":    _cover_url(d.get("cover_i"), "L"),
        })
    _popular_cache[offset] = (now, pool)
    return pool


async def _ol_popular_range(needed_start: int, needed_end: int, skip_ids: set[str]) -> list[dict]:
    """Return OL popular books covering the flat-list index range
    [needed_start, needed_end), skipping ids already covered by the
    community list. The OL popular stream is chunked in 100-book pages;
    we fetch the minimum consecutive chunks needed to fill the slice.

    Assumes overlap between community_set and OL popular is small (dozens
    of ids at most) so the returned page is close to the requested size
    even after de-duplication.
    """
    if needed_end <= needed_start:
        return []
    first_chunk_off = (needed_start // _POPULAR_CHUNK) * _POPULAR_CHUNK
    # Position of the first book returned by the first chunk within the flat
    # (post-skip) list. Since dupes are rare, we approximate `flat_index_base`
    # as the raw offset — the pager may show ~10 fewer items on some pages,
    # never more.
    collected: list[dict] = []
    seen_ids: set[str] = set()
    offset = first_chunk_off
    flat_index = first_chunk_off
    while offset < _POPULAR_TOTAL_CAP and flat_index < needed_end:
        chunk = await _fetch_ol_popular_chunk(offset)
        if not chunk:
            break
        for book in chunk:
            bid = book["id"]
            if bid in skip_ids or bid in seen_ids:
                # Skipped position — do NOT advance flat_index (community
                # dupes reduce the effective total).
                continue
            seen_ids.add(bid)
            if needed_start <= flat_index < needed_end:
                collected.append(book)
            flat_index += 1
            if flat_index >= needed_end:
                break
        offset += _POPULAR_CHUNK
    return collected


@ol_router.get("")
async def list_community_books(page: int = 1, limit: int = 15):
    """Public Karaboudjan "Estante". Two-tier feed with deep OL pagination:
      1. Community books first (ranked by post/reading-list activity).
      2. Open Library popular books (paged from OL search on demand) fill
         everything after — up to ~1500 books total so the shelf stays
         browsable across many pages.

    OL data is cached in 100-book chunks (1h TTL) so consecutive pages are
    nearly free.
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
    community_set = set(community_ids)

    # Normalize pagination inputs.
    limit = max(1, min(limit, 50))
    page = max(1, page)
    start = (page - 1) * limit
    end = start + limit

    # Effective total: community + hard cap on OL popular books.
    total = len(community_ids) + _POPULAR_TOTAL_CAP
    total_pages = max(1, (total + limit - 1) // limit)

    # Which merged-list positions does this page need?
    community_end = len(community_ids)
    page_ids: list[str] = []
    trending_map: dict[str, dict] = {}

    if start < community_end:
        # Slice from community first.
        page_ids.extend(community_ids[start:min(end, community_end)])

    if end > community_end:
        # Need OL books to fill the rest. Compute offset into the OL popular
        # stream (which is community-independent).
        ol_start = max(0, start - community_end)
        ol_end = end - community_end
        ol_books = await _ol_popular_range(ol_start, ol_end, community_set)
        for b in ol_books:
            trending_map[b["id"]] = b
            page_ids.append(b["id"])

    import asyncio

    async def _one(bid: str) -> Optional[dict]:
        # Community books hit /works/{id}.json (via get_book) for the rich
        # cover; OL popular chunks already carry enough fields to skip the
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
        "total_pages": total_pages,
        "results": results,
    }


__all__ = ["ol_router"]
