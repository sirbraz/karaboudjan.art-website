"""
Named collections of favorited posts (e.g. "Livros pra ler no verão").

Firestore layout:
    favorite_collections/{col_id} = {
        id, uid, name, description, created_at, order (int),
        items: [ { post_id: str, order: int } ]  # ordered
    }

Endpoints:
    GET    /collections/me                — my collections
    POST   /collections                   — create { name, description? }
    PATCH  /collections/{col_id}          — rename / edit
    DELETE /collections/{col_id}
    POST   /collections/{col_id}/items    — { post_id }
    DELETE /collections/{col_id}/items/{post_id}
    POST   /collections/{col_id}/reorder  — { post_ids: [...ordered ids] }
    GET    /collections/{col_id}          — full collection (public) with posts
"""
from __future__ import annotations
import logging
import uuid
from datetime import datetime, timezone, timedelta
from typing import Optional, List

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from firebase_admin import firestore
from pydantic import BaseModel, Field

from auth_firebase import require_firebase_user, fs

logger = logging.getLogger(__name__)
COL_COL = "favorite_collections"
POSTS_COL = "curator_posts"
ITEMS_SUBCOL = "items"           # sub-collection used once we outgrow the array
ARRAY_LIMIT  = 200               # migrate to sub-collection above this

COL_FOLLOWS_COL = "collection_follows"  # docs keyed as "{col_id}_{uid}"
POPULAR_CACHE_DOC = "system/popular_cache"
POPULAR_CACHE_TTL = 30 * 60             # 30 min

collections_router = APIRouter()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_iso(value: str) -> Optional[datetime]:
    """Parse ISO-8601 timestamp; return None on failure. Handles trailing Z."""
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except Exception:
        return None


def _load_items(col_doc: dict, col_id: str) -> List[dict]:
    """Return the full ordered items list, from doc array OR sub-collection."""
    if col_doc.get("uses_subcol"):
        q = (
            fs.collection(COL_COL).document(col_id)
            .collection(ITEMS_SUBCOL)
            .order_by("order")
            .limit(500)
        )
        return [snap.to_dict() or {} for snap in q.stream()]
    return list(col_doc.get("items") or [])


def _prune_dead_items(col_ref, col_doc: dict, col_id: str, alive_pids: set) -> None:
    """Remove entries whose post is no longer visible (soft-deleted / purged)
    from the collection. Idempotent — safe to call every time the page loads.

    Applies to both storage flavours:
      • Array-backed collections: rewrite `items` with alive entries only.
      • Sub-collection-backed: delete each dead item doc individually.
    """
    if col_doc.get("uses_subcol"):
        subcol = col_ref.collection(ITEMS_SUBCOL)
        for snap_i in subcol.limit(500).stream():
            d = snap_i.to_dict() or {}
            pid = d.get("post_id")
            if pid and pid not in alive_pids:
                snap_i.reference.delete()
        return
    old = list(col_doc.get("items") or [])
    new = [it for it in old if it.get("post_id") in alive_pids]
    if len(new) != len(old):
        col_ref.set({"items": new}, merge=True)


def _migrate_to_subcol(col_id: str, current_items: List[dict]) -> None:
    """Two-phase promotion:
      1) Set `subcol_migrating=true` so any concurrent reader / writer knows
         a migration is in-flight.
      2) Write every item into the sub-collection.
      3) Only after all writes succeed, set `uses_subcol=true` AND clear
         the array. If we crash mid-way we can be re-run safely because
         each item write is keyed by post_id (idempotent).
    """
    col_ref = fs.collection(COL_COL).document(col_id)
    col_ref.set({"subcol_migrating": True}, merge=True)

    batch = fs.batch()
    n = 0
    for idx, it in enumerate(current_items):
        pid = it.get("post_id")
        if not pid:
            continue
        ref = col_ref.collection(ITEMS_SUBCOL).document(pid)
        batch.set(ref, {"post_id": pid, "order": idx, "added_at": _now()})
        n += 1
        if n % 400 == 0:
            batch.commit()
            batch = fs.batch()
    batch.commit()

    # Commit the flip only after every item is safely in the sub-collection.
    col_ref.set(
        {"uses_subcol": True, "subcol_migrating": False, "items": firestore.DELETE_FIELD},
        merge=True,
    )
    logger.info("collection %s migrated to sub-collection (%d items)", col_id, n)


# --------------------------------------------------------------------------- #
# Materialised score — sum of favorite_count of a collection's items (cap 30).
# Kept fresh on add/remove and refreshed lazily during /collections/popular.
# --------------------------------------------------------------------------- #
SCORE_TTL_SECONDS = 15 * 60          # 15 min lazy refresh
SCORE_ITEM_CAP    = 30               # look at first N items only

# In-memory rate-limit for /collections/reorder — 30 reorders / minute / uid.
# Matches the light-weight approach used in posts.py for share.
_REORDER_COOLDOWN_SEC = 60
_REORDER_MAX_PER_WINDOW = 30
_reorder_hits: dict[str, list[float]] = {}

def _rate_limit_reorder(uid: str) -> None:
    import time
    now = time.time()
    bucket = [t for t in _reorder_hits.get(uid, []) if now - t < _REORDER_COOLDOWN_SEC]
    if len(bucket) >= _REORDER_MAX_PER_WINDOW:
        raise HTTPException(status_code=429, detail="rate_limited")
    bucket.append(now)
    _reorder_hits[uid] = bucket
    # Cheap size cap — prune stale users occasionally so the dict stays bounded.
    if len(_reorder_hits) > 5000:
        cutoff = now - _REORDER_COOLDOWN_SEC
        for k in list(_reorder_hits.keys()):
            if not any(t > cutoff for t in _reorder_hits[k]):
                _reorder_hits.pop(k, None)

def _compute_score(col_doc: dict, col_id: str) -> tuple[int, Optional[str]]:
    """Sum favorite_count of the first SCORE_ITEM_CAP items and derive the
    dominant area (books/films/series). Returns (score, dominant_area)."""
    items = _load_items(col_doc, col_id)[:SCORE_ITEM_CAP]
    total = 0
    area_counts: dict[str, int] = {}
    for it in items:
        pid = it.get("post_id")
        if not pid:
            continue
        ps = fs.collection(POSTS_COL).document(pid).get()
        if not ps.exists:
            continue
        pd = ps.to_dict() or {}
        total += int(pd.get("favorite_count") or 0)
        area = pd.get("area")
        if area:
            area_counts[area] = area_counts.get(area, 0) + 1
    dominant = None
    if area_counts:
        dominant = max(area_counts.items(), key=lambda kv: kv[1])[0]
    return total, dominant


def _write_score(col_id: str, score: int, dominant_area: Optional[str]) -> None:
    payload = {"favorite_score": int(score), "score_updated_at": _now()}
    if dominant_area:
        payload["dominant_area"] = dominant_area
    fs.collection(COL_COL).document(col_id).set(payload, merge=True)


def _refresh_score_if_stale(col_doc: dict, col_id: str) -> int:
    """Return current score. If missing or older than SCORE_TTL_SECONDS,
    recompute + persist."""
    dt = _parse_iso(col_doc.get("score_updated_at") or "")
    stale = dt is None or (datetime.now(timezone.utc) - dt).total_seconds() > SCORE_TTL_SECONDS
    if not stale and "favorite_score" in col_doc:
        return int(col_doc.get("favorite_score") or 0)
    score, dominant = _compute_score(col_doc, col_id)
    _write_score(col_id, score, dominant)
    col_doc["favorite_score"] = score
    if dominant:
        col_doc["dominant_area"] = dominant
    return score


def _refresh_score(col_id: str) -> None:
    """Fire-and-forget score refresh used by add_item/remove_item.
    Also refreshes the owner's `favorite_score_total` on their user doc so
    curator ranking (`/curators/featured`) can avoid the O(N) collection scan."""
    doc_ref = fs.collection(COL_COL).document(col_id)
    snap = doc_ref.get()
    if not snap.exists:
        return
    doc = snap.to_dict() or {}
    score, dominant = _compute_score(doc, col_id)
    _write_score(col_id, score, dominant)
    owner_uid = doc.get("uid")
    if owner_uid:
        try:
            _refresh_owner_total(owner_uid)
        except Exception as e:
            logger.warning("owner total refresh failed: %s", e)
    # Also invalidate the popular cache so writes are reflected quickly
    try:
        fs.collection("system").document("popular_cache").set({"invalidated_at": _now()}, merge=True)
    except Exception:
        pass


def _refresh_owner_total(uid: str) -> None:
    """Sum favorite_score across all this uid's collections and write it to
    their user doc as `favorite_score_total`. Bounded by user's collection
    count (typically small)."""
    from auth_firebase import USERS_COL
    total = 0
    q = fs.collection(COL_COL).where(filter=firestore.FieldFilter("uid", "==", uid)).limit(200)
    for s in q.stream():
        total += int((s.to_dict() or {}).get("favorite_score") or 0)
    fs.collection(USERS_COL).document(uid).set({"favorite_score_total": total}, merge=True)




class CollectionIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: Optional[str] = Field(default=None, max_length=280)
    dominant_area: Optional[str] = Field(default=None, pattern="^(books|films|series|people)$")
    is_private: bool = Field(default=False)
    cover_image: Optional[str] = Field(default=None, max_length=500)


class CollectionPatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    description: Optional[str] = Field(default=None, max_length=280)
    dominant_area: Optional[str] = Field(default=None, pattern="^(books|films|series|people)$")
    is_private: Optional[bool] = None
    cover_image: Optional[str] = Field(default=None, max_length=500)


class ItemIn(BaseModel):
    post_id: str = Field(min_length=1, max_length=64)


class ReorderIn(BaseModel):
    post_ids: List[str]


class ReorderCollectionsIn(BaseModel):
    col_ids: List[str]


def _serialize(doc: dict, items: Optional[List[dict]] = None) -> dict:
    if items is None:
        items = list(doc.get("items") or [])
    return {
        "id": doc.get("id"),
        "uid": doc.get("uid"),
        "name": doc.get("name"),
        "description": doc.get("description", ""),
        "created_at": doc.get("created_at"),
        "order": int(doc.get("order") or 0),
        "items": items,
        "item_count": len(items),
        "uses_subcol": bool(doc.get("uses_subcol")),
        "follower_count": int(doc.get("follower_count") or 0),
        "dominant_area": doc.get("dominant_area"),
        "pinned_as_featured": bool(doc.get("pinned_as_featured") or False),
        "is_private": bool(doc.get("is_private") or False),
        "cover_image": doc.get("cover_image") or None,
    }


# ---------------------------------------------------------------------------
# Collection follows — readers can follow a collection to be notified when
# the curator adds a new item. Doc id is `{col_id}_{follower_uid}` for
# idempotent set/delete.
# ---------------------------------------------------------------------------
def _follow_doc_id(col_id: str, uid: str) -> str:
    return f"{col_id}_{uid}"


def _fanout_new_item_notification(col_id: str, col_doc: dict, post_id: str, actor_uid: str) -> None:
    """DISABLED (Iteration 33). Users considered the "someone I follow just
    added a book to their collection" fan-out to be a privacy leak — plus
    it added Firestore write pressure with little value. Kept as a no-op
    stub so callers don't need to be edited if we ever want to restore it
    behind a preference toggle.
    """
    return None


def _push_recent_follower(col_ref, col_doc: dict, follower_uid: str, when_iso: str) -> None:
    """Prepend (uid, snapshot) to `recent_followers[]` on the collection doc,
    truncating to 10 entries. Cheap way to serve the public followers strip
    without an extra query."""
    try:
        from auth_firebase import USERS_COL
        us = fs.collection(USERS_COL).document(follower_uid).get()
        if not us.exists:
            return
        u = us.to_dict() or {}
        entry = {
            "uid": follower_uid,
            "username": u.get("username"),
            "name": u.get("name") or u.get("username"),
            "image": u.get("image"),
            "created_at": when_iso,
        }
        existing = [e for e in (col_doc.get("recent_followers") or []) if e.get("uid") != follower_uid]
        new_list = [entry] + existing
        col_ref.set({"recent_followers": new_list[:10]}, merge=True)
    except Exception as e:
        logger.warning("recent_followers push failed: %s", e)


def _remove_recent_follower(col_ref, col_doc: dict, follower_uid: str) -> None:
    try:
        existing = [e for e in (col_doc.get("recent_followers") or []) if e.get("uid") != follower_uid]
        col_ref.set({"recent_followers": existing}, merge=True)
    except Exception as e:
        logger.warning("recent_followers remove failed: %s", e)


@collections_router.get("/collections/me")
async def list_my_collections(user: dict = Depends(require_firebase_user)):
    q = fs.collection(COL_COL).where(
        filter=firestore.FieldFilter("uid", "==", user["uid"])
    ).limit(100)
    rows = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        items = _load_items(d, snap.id)
        rows.append(_serialize(d, items))
    rows.sort(key=lambda x: (x.get("order") or 0, x.get("created_at") or ""))
    return {"results": rows}


@collections_router.post("/collections")
async def create_collection(body: CollectionIn, user: dict = Depends(require_firebase_user)):
    cid = uuid.uuid4().hex
    # Append at the end of the list
    q = fs.collection(COL_COL).where(
        filter=firestore.FieldFilter("uid", "==", user["uid"])
    ).limit(100)
    existing = [s.to_dict() or {} for s in q.stream()]
    order = max((int(d.get("order") or 0) for d in existing), default=-1) + 1

    doc = {
        "id": cid,
        "uid": user["uid"],
        "name": body.name.strip(),
        "description": (body.description or "").strip(),
        "dominant_area": body.dominant_area or None,
        "is_private": bool(body.is_private),
        "cover_image": (body.cover_image or "").strip() or None,
        "created_at": _now(),
        "order": order,
        "items": [],
        "uses_subcol": False,
    }
    fs.collection(COL_COL).document(cid).set(doc)
    # Opportunistic badge check for collector_1 / collector_5.
    try:
        from badges import award_new_badges
        award_new_badges(user["uid"])
    except Exception as e:
        logger.warning("award_new_badges (collection) skipped: %s", e)
    return _serialize(doc, [])


@collections_router.post("/collections/reorder")
async def reorder_collections(body: ReorderCollectionsIn, user: dict = Depends(require_firebase_user)):
    """Rearrange the caller's collections. Any ids not in body.col_ids are
    appended to the end preserving their existing order."""
    _rate_limit_reorder(user["uid"])
    q = fs.collection(COL_COL).where(
        filter=firestore.FieldFilter("uid", "==", user["uid"])
    ).limit(100)
    owned = {snap.id: (snap.to_dict() or {}) for snap in q.stream()}
    if not owned:
        return {"ok": True}
    ordered_ids = [cid for cid in body.col_ids if cid in owned]
    leftover = [cid for cid in owned if cid not in set(ordered_ids)]
    ordered_ids.extend(leftover)
    batch = fs.batch()
    for i, cid in enumerate(ordered_ids):
        batch.set(fs.collection(COL_COL).document(cid), {"order": i}, merge=True)
    batch.commit()
    return {"ok": True, "count": len(ordered_ids)}


def _build_popular_results(limit: int, area: Optional[str]) -> List[dict]:
    """Compute (not cached) the top-N popular collections. Used by the
    cached endpoint below.

    Scoring: `follower_count * 10 + favorite_score`. Saves (follows) are
    determinative — they weigh 10x more than raw favorite engagement.
    Only collections created in the last 30 days count as "destaques do mês".
    """
    from posts import _serialize_post, _is_hidden_post
    from auth_firebase import USERS_COL, _serialize_user

    all_cols = list(fs.collection(COL_COL).limit(500).stream())
    cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    scored: List[dict] = []
    for snap in all_cols:
        d = snap.to_dict() or {}
        if not d.get("uses_subcol") and not (d.get("items") or []):
            continue
        if (d.get("created_at") or "") < cutoff:
            continue  # TTL: destaques só do último mês
        # Skip private collections in the public popular listing
        if d.get("is_private"):
            continue
        fav = _refresh_score_if_stale(d, snap.id)
        followers = int(d.get("follower_count") or 0)
        score = followers * 10 + fav
        if score <= 0:
            continue
        if area and d.get("dominant_area") != area:
            continue
        scored.append({"_doc": d, "_id": snap.id, "score": score, "follower_count": followers, "favorite_score": fav})

    scored.sort(key=lambda x: x["score"], reverse=True)
    top = scored[:limit]

    results = []
    for entry in top:
        d = entry["_doc"]
        col_id = entry["_id"]
        items = _load_items(d, col_id)
        if not items:
            continue
        preview_posts = []
        alive_count = 0
        # Full pass over items to count how many still point to live posts.
        # `preview_posts` is capped at the first 4 alive posts (mosaic cover).
        for it in items:
            pid = it.get("post_id")
            if not pid:
                continue
            ps = fs.collection(POSTS_COL).document(pid).get()
            if not ps.exists:
                continue
            pd_ = ps.to_dict() or {}
            if _is_hidden_post(pd_):
                continue
            alive_count += 1
            if len(preview_posts) < 4:
                preview_posts.append(_serialize_post(pd_))
        # Drop empty collections from the popular row entirely — they got
        # here because raw `items` was non-empty, but every referenced post
        # is now hidden. Showing "3 itens · Coleção vazia" is worse than
        # just not showing the card at all.
        if alive_count == 0:
            continue

        owner = None
        u_snap = fs.collection(USERS_COL).document(d.get("uid", "")).get()
        if u_snap.exists:
            owner = _serialize_user(d.get("uid", ""), u_snap.to_dict())

        results.append({
            # Override item_count with the alive-only tally so the card
            # never says "3 itens" when the mosaic shows "Coleção vazia".
            "collection": {**_serialize(d, items), "item_count": alive_count},
            "preview_posts": preview_posts,
            "owner": owner,
            "score": entry["score"],
            "follower_count": entry["follower_count"],
            "favorite_score": entry["favorite_score"],
        })
    return results


@collections_router.get("/collections/popular")
async def popular_collections(
    limit: int = Query(20, ge=1, le=50),
    area: Optional[str] = Query(None, pattern="^(books|films|series|people)$"),
):
    """Public — top collections by materialised `favorite_score`.
    Reads `system/popular_cache` when fresh (TTL 30 min).
    `area` filters by dominant_area on the cached list, so cache miss is
    only paid for the unfiltered call.
    """
    cache_ref = fs.collection("system").document("popular_cache")
    cache_snap = cache_ref.get()
    cache = cache_snap.to_dict() if cache_snap.exists else None
    if cache:
        dt = _parse_iso(cache.get("updated_at") or "")
        inv_dt = _parse_iso(cache.get("invalidated_at") or "")
        fresh = dt is not None and (datetime.now(timezone.utc) - dt).total_seconds() < POPULAR_CACHE_TTL
        # If a write happened after the last cache build, treat cache as stale.
        if fresh and inv_dt and dt and inv_dt > dt:
            fresh = False
        if fresh and isinstance(cache.get("results"), list):
            results = cache["results"]
            if area:
                results = [r for r in results if (r.get("collection") or {}).get("dominant_area") == area]
            # Defensive filter — the cache may still hold references to
            # collections deleted since the last rebuild. Check each id
            # against Firestore before serving. O(limit) reads per hit
            # is cheap and prevents ghost rows in the UI.
            alive = []
            for r in results:
                cid = (r.get("collection") or {}).get("id")
                if not cid:
                    continue
                try:
                    if fs.collection(COL_COL).document(cid).get().exists:
                        alive.append(r)
                except Exception:  # pragma: no cover
                    pass
            return {"results": alive[:limit], "cached": True}

    results = _build_popular_results(limit=50, area=None)  # always cache the wide, unfiltered list
    cache_ref.set({"results": results, "updated_at": _now(), "invalidated_at": None}, merge=False)
    if area:
        filtered = [r for r in results if (r.get("collection") or {}).get("dominant_area") == area]
        return {"results": filtered[:limit], "cached": False}
    return {"results": results[:limit], "cached": False}


@collections_router.get("/collections/recent")
async def recent_collections(limit: int = Query(12, ge=1, le=30)):
    """Public — "Coleções da Curadoria" carousel on Home. Only shows
    collections **owned by curators** and **created in the last 30 days**,
    sorted by follower_count (saves) so the most-loved rise to the top.
    """
    from posts import _serialize_post, _is_hidden_post
    from auth_firebase import USERS_COL, _serialize_user

    cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()

    q = fs.collection(COL_COL).order_by(
        "created_at", direction=firestore.Query.DESCENDING
    ).limit(200)
    # Curator uid cache to avoid re-reading the user doc for every collection
    curator_cache: dict[str, bool] = {}
    def _is_curator(uid: str) -> bool:
        if uid in curator_cache:
            return curator_cache[uid]
        u = fs.collection(USERS_COL).document(uid).get()
        val = bool(u.exists and (u.to_dict() or {}).get("is_curator"))
        curator_cache[uid] = val
        return val

    candidates = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        if (d.get("created_at") or "") < cutoff:
            continue
        if not d.get("uses_subcol") and not (d.get("items") or []):
            continue
        # Skip private collections in public listings
        if d.get("is_private"):
            continue
        uid = d.get("uid") or ""
        if not uid or not _is_curator(uid):
            continue
        items = _load_items(d, snap.id)
        if not items:
            continue
        candidates.append((snap.id, d, items))

    # Sort by follower_count DESC (saves determine popularity among curators)
    candidates.sort(
        key=lambda t: int(t[1].get("follower_count") or 0),
        reverse=True,
    )

    results = []
    for cid, d, items in candidates[:limit]:
        preview_posts = []
        alive_count = 0
        for it in items:
            pid = it.get("post_id")
            if not pid:
                continue
            ps = fs.collection(POSTS_COL).document(pid).get()
            if not ps.exists:
                continue
            pd_ = ps.to_dict() or {}
            if _is_hidden_post(pd_):
                continue
            alive_count += 1
            if len(preview_posts) < 4:
                preview_posts.append(_serialize_post(pd_))
        # Skip collections whose posts are all gone — same rationale as
        # /collections/popular.
        if alive_count == 0:
            continue

        owner = None
        u_snap = fs.collection(USERS_COL).document(d.get("uid", "")).get()
        if u_snap.exists:
            owner = _serialize_user(d.get("uid", ""), u_snap.to_dict())

        results.append({
            "collection": {**_serialize(d, items), "item_count": alive_count},
            "preview_posts": preview_posts,
            "owner": owner,
        })
    return {"results": results}


@collections_router.patch("/collections/{col_id}")
async def edit_collection(col_id: str, body: CollectionPatch, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")
    updates = {}
    if body.name is not None:
        updates["name"] = body.name.strip()
    if body.description is not None:
        updates["description"] = body.description.strip()
    if body.dominant_area is not None:
        updates["dominant_area"] = body.dominant_area
    if body.is_private is not None:
        updates["is_private"] = bool(body.is_private)
        # If switching to private, un-pin so it doesn't leak through the
        # featured-curators view (which we also filter, but belt-and-braces).
        if body.is_private and doc.get("pinned_as_featured"):
            updates["pinned_as_featured"] = False
    if body.cover_image is not None:
        # Empty string clears the custom cover (fallback to mosaic).
        updates["cover_image"] = body.cover_image.strip() or None
    if updates:
        ref.set(updates, merge=True)
        doc.update(updates)
        # Invalidate curators cache if the private flag changed (may affect
        # top_collection choice for this curator).
        if "is_private" in updates:
            try:
                fs.collection("system").document("curators_cache").delete()
            except Exception:
                pass
            # Also invalidate popular_cache so a newly-private collection
            # disappears from Home immediately (or a re-public one re-appears).
            try:
                fs.collection("system").document("popular_cache").set(
                    {"invalidated_at": _now()}, merge=True
                )
            except Exception:
                pass
    return _serialize(doc, _load_items(doc, col_id))


@collections_router.delete("/collections/{col_id}")
async def delete_collection(col_id: str, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")
    # If it uses a sub-collection, delete every item doc first
    if doc.get("uses_subcol"):
        for snap_i in ref.collection(ITEMS_SUBCOL).limit(500).stream():
            snap_i.reference.delete()
    ref.delete()
    # Invalidate the popular-collections cache so this deleted collection
    # doesn't linger in the Home's "Explorar coleções" row for up to 30 min.
    try:
        fs.collection("system").document("popular_cache").set(
            {"invalidated_at": _now()}, merge=True
        )
    except Exception as e:  # pragma: no cover
        logger.warning("popular_cache invalidation on delete failed: %s", e)
    # Collections count decremented → invalidate the owner's badge count cache.
    try:
        from badges import invalidate_badge_counts_cache
        invalidate_badge_counts_cache(user["uid"])
    except Exception as e:
        logger.warning("badge cache invalidate (collection delete) skipped: %s", e)
    return {"ok": True}


@collections_router.post("/collections/{col_id}/pin")
async def pin_collection_as_featured(col_id: str, user: dict = Depends(require_firebase_user)):
    """Owner-only: mark this collection as the "featured" one for the curator's
    Curators-page card, and un-pin all their other collections (only one pinned
    at a time). Also invalidates the curators cache so the change appears
    instantly."""
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    uid = user["uid"]
    if doc.get("uid") != uid:
        raise HTTPException(status_code=403, detail="forbidden")

    # Un-pin any other collection of the same owner. Small set (a curator
    # rarely has more than a handful of collections).
    for other_snap in (
        fs.collection(COL_COL)
        .where(filter=firestore.FieldFilter("uid", "==", uid))
        .limit(200)
        .stream()
    ):
        if other_snap.id != col_id:
            od = other_snap.to_dict() or {}
            if od.get("pinned_as_featured"):
                other_snap.reference.set({"pinned_as_featured": False}, merge=True)

    ref.set({"pinned_as_featured": True}, merge=True)
    doc["pinned_as_featured"] = True

    # Invalidate curators cache so the change appears on next fetch
    try:
        fs.collection("system").document("curators_cache").delete()
    except Exception:
        pass

    return _serialize(doc, _load_items(doc, col_id))


@collections_router.delete("/collections/{col_id}/pin")
async def unpin_collection_as_featured(col_id: str, user: dict = Depends(require_firebase_user)):
    """Owner-only: remove the "featured" pin from this collection. When no
    collection is pinned, the Curators card falls back to the collection
    with the highest favorite_score."""
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")
    ref.set({"pinned_as_featured": False}, merge=True)
    doc["pinned_as_featured"] = False
    try:
        fs.collection("system").document("curators_cache").delete()
    except Exception:
        pass
    return _serialize(doc, _load_items(doc, col_id))


# ---------------------------------------------------------------------------
# Smart item suggestions — used while a curator is building a collection.
# Simple lexical similarity (token overlap) over post titles + area filter.
# No embedding model needed — good enough to unblock curators and cheap.
# ---------------------------------------------------------------------------

def _tokenize(s: str) -> set[str]:
    import re
    if not s:
        return set()
    parts = re.findall(r"[a-záàâãéêíóôõúçñü]+", s.lower())
    STOP = {
        "a","o","e","de","da","do","das","dos","um","uma","que","com",
        "para","por","em","no","na","nos","nas","the","and","of","to",
        "in","on","at","for","is","as","por","com","del","le","la","el",
    }
    return {t for t in parts if len(t) >= 3 and t not in STOP}


@collections_router.get("/collections/{col_id}/suggestions")
async def suggest_items(col_id: str, limit: int = Query(5, ge=1, le=10), user: dict = Depends(require_firebase_user)):
    """Return up to `limit` publication posts that a curator might want to add
    to their in-progress collection. Ranking:

      score = 3 * token_overlap(collection_name+desc+item_titles, post_title)
            + 1 * matches_area
            - already_in_collection

    Only publication posts (kind='publication'), never archived, never
    already in the collection are returned. Restricted to the collection
    owner to avoid leaking a bespoke recommender via public URLs.
    """
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")

    items = _load_items(doc, col_id)
    already = {it.get("post_id") for it in items if it.get("post_id")}

    seed_text_parts = [doc.get("name") or "", doc.get("description") or ""]
    for it in items[:12]:
        pid = it.get("post_id")
        if not pid:
            continue
        ps = fs.collection(POSTS_COL).document(pid).get()
        if ps.exists:
            seed_text_parts.append((ps.to_dict() or {}).get("title") or "")

    seed_tokens = _tokenize(" ".join(seed_text_parts))
    if not seed_tokens:
        # No signal → return recent posts in the dominant area as a fallback
        seed_tokens = set()

    area = doc.get("dominant_area")

    # Pull a healthy window of recent posts and score client-side. Two
    # hundred is enough for a couple of thousand total posts; scales fine.
    q = (
        fs.collection(POSTS_COL)
        .where(filter=firestore.FieldFilter("kind", "==", "publication"))
        .order_by("created_at", direction=firestore.Query.DESCENDING)
        .limit(200)
    )
    scored = []
    for ps in q.stream():
        pd = ps.to_dict() or {}
        if pd.get("archived"):
            continue
        pid = pd.get("id") or ps.id
        if pid in already:
            continue
        title_tokens = _tokenize(pd.get("title") or "")
        overlap = len(seed_tokens & title_tokens)
        area_match = 1 if (area and pd.get("area") == area) else 0
        # Only surface posts with SOME signal to keep suggestions relevant
        score = overlap * 3 + area_match
        if score <= 0:
            continue
        scored.append((score, pd))

    scored.sort(key=lambda t: (t[0], t[1].get("created_at") or ""), reverse=True)
    from posts import _serialize_post, _is_hidden_post
    return {
        "results": [_serialize_post(pd) for _, pd in scored[:limit]],
        "seed_area": area,
        "seed_token_count": len(seed_tokens),
    }


@collections_router.post("/collections/{col_id}/items")
async def add_item(col_id: str, body: ItemIn, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")
    items = _load_items(doc, col_id)
    if any(it.get("post_id") == body.post_id for it in items):
        return _serialize(doc, items)  # idempotent

    if doc.get("uses_subcol"):
        next_order = len(items)
        ref.collection(ITEMS_SUBCOL).document(body.post_id).set({
            "post_id": body.post_id, "order": next_order, "added_at": _now(),
        })
        items.append({"post_id": body.post_id, "order": next_order})
        try:
            _refresh_score(col_id)
        except Exception as e:
            logger.warning("score refresh failed on add_item: %s", e)
        _fanout_new_item_notification(col_id, doc, body.post_id, user["uid"])
        return _serialize(doc, items)

    items.append({"post_id": body.post_id})
    if len(items) > ARRAY_LIMIT:
        _migrate_to_subcol(col_id, items)
        doc["uses_subcol"] = True
        try:
            _refresh_score(col_id)
        except Exception as e:
            logger.warning("score refresh failed post-migrate: %s", e)
        _fanout_new_item_notification(col_id, doc, body.post_id, user["uid"])
        return _serialize(doc, items)
    ref.set({"items": items}, merge=True)
    doc["items"] = items
    try:
        _refresh_score(col_id)
    except Exception as e:
        logger.warning("score refresh failed on add_item: %s", e)
    _fanout_new_item_notification(col_id, doc, body.post_id, user["uid"])
    return _serialize(doc, items)


@collections_router.delete("/collections/{col_id}/items/{post_id}")
async def remove_item(col_id: str, post_id: str, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")

    if doc.get("uses_subcol"):
        ref.collection(ITEMS_SUBCOL).document(post_id).delete()
        try:
            _refresh_score(col_id)
        except Exception as e:
            logger.warning("score refresh failed on remove_item: %s", e)
        return _serialize(doc, _load_items(doc, col_id))

    items = [it for it in (doc.get("items") or []) if it.get("post_id") != post_id]
    ref.set({"items": items}, merge=True)
    doc["items"] = items
    try:
        _refresh_score(col_id)
    except Exception as e:
        logger.warning("score refresh failed on remove_item: %s", e)
    return _serialize(doc, items)


@collections_router.post("/collections/{col_id}/reorder")
async def reorder_items(col_id: str, body: ReorderIn, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")

    current = _load_items(doc, col_id)
    current_ids = {it.get("post_id") for it in current}
    ordered = [pid for pid in body.post_ids if pid in current_ids]
    leftovers = [it.get("post_id") for it in current if it.get("post_id") not in set(ordered)]
    ordered.extend(leftovers)

    if doc.get("uses_subcol"):
        batch = fs.batch()
        for idx, pid in enumerate(ordered):
            batch.set(
                ref.collection(ITEMS_SUBCOL).document(pid),
                {"post_id": pid, "order": idx},
                merge=True,
            )
        batch.commit()
        return _serialize(doc, [{"post_id": pid, "order": i} for i, pid in enumerate(ordered)])

    new_items = [{"post_id": pid} for pid in ordered]
    ref.set({"items": new_items}, merge=True)
    return _serialize(doc, new_items)


@collections_router.get("/collections/{col_id}")
async def get_collection(
    col_id: str,
    limit: int = Query(60, ge=1, le=200),
    request: Request = None,
):
    """Public — anyone can view a collection page by ID (share-friendly),
    EXCEPT private collections which are only visible to their owner."""
    from posts import _serialize_post, _is_hidden_post  # avoid cycles

    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}

    # Private guard: only the owner can view. Anonymous/other users get 404
    # (mirrors the block-user pattern — private page must be unlinkable, not
    # just unauthorised, so the URL cannot be verified from the outside).
    if doc.get("is_private"):
        caller_uid = None
        if request is not None:
            auth_header = request.headers.get("authorization", "")
            if auth_header.lower().startswith("bearer "):
                token = auth_header[7:].strip()
                try:
                    from firebase_admin import auth as fb_auth
                    decoded = fb_auth.verify_id_token(token, check_revoked=False)
                    caller_uid = decoded.get("uid")
                except Exception:
                    caller_uid = None
        if caller_uid != doc.get("uid"):
            raise HTTPException(status_code=404, detail="not_found")

    items = _load_items(doc, col_id)[:limit]

    out_posts = []
    alive_pids: set[str] = set()
    for it in items:
        pid = it.get("post_id")
        if not pid:
            continue
        ps = fs.collection(POSTS_COL).document(pid).get()
        if not ps.exists:
            continue
        pd = ps.to_dict() or {}
        # Skip archived / soft-deleted posts — otherwise the card links to
        # a "Publicação não encontrada" page for everyone but the author.
        if _is_hidden_post(pd):
            continue
        out_posts.append(_serialize_post(pd))
        alive_pids.add(pid)

    # Lazy cleanup — if items reference dead posts, prune them from the
    # collection doc so future reads are correct and counters stay honest.
    # We only touch the doc when there's actual drift, and we don't block
    # the response on the write.
    if len(items) != len(alive_pids):
        try:
            _prune_dead_items(ref, doc, col_id, alive_pids)
        except Exception as e:  # pragma: no cover — best-effort cleanup
            logger.warning("collection %s cleanup failed: %s", col_id, e)

    # Owner snapshot for the public page
    owner = None
    try:
        from auth_firebase import USERS_COL, _serialize_user
        u_snap = fs.collection(USERS_COL).document(doc.get("uid", "")).get()
        if u_snap.exists:
            owner = _serialize_user(doc.get("uid", ""), u_snap.to_dict())
    except Exception:  # pragma: no cover
        owner = None

    return {
        # `item_count` reflects the ALIVE items (out_posts) — soft-deleted /
        # archived posts are already filtered out above. Prevents ghost
        # counters like "3 posts" on a page that shows an empty list.
        "collection": {**_serialize(doc, items), "item_count": len(out_posts)},
        "posts": out_posts,
        "owner": owner,
    }


# ---------------------------------------------------------------------------
# Follow endpoints — readers subscribe to a collection to receive alerts
# when the curator appends new items.
# ---------------------------------------------------------------------------
@collections_router.post("/collections/{col_id}/follow")
async def follow_collection(col_id: str, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("uid") == user["uid"]:
        raise HTTPException(status_code=400, detail="own_collection")

    follow_id = _follow_doc_id(col_id, user["uid"])
    f_ref = fs.collection(COL_FOLLOWS_COL).document(follow_id)
    if f_ref.get().exists:
        # Already following — return current count
        return {"following": True, "follower_count": int(doc.get("follower_count") or 0)}

    now_iso = _now()
    f_ref.set({
        "id": follow_id,
        "col_id": col_id,
        "follower_uid": user["uid"],
        "owner_uid": doc.get("uid"),
        "created_at": now_iso,
    })
    # Denormalise recent_followers[<=10] so the followers strip on the public
    # page never needs the in-memory sort of 500 docs.
    _push_recent_follower(ref, doc, user["uid"], now_iso)
    ref.set({"follower_count": firestore.Increment(1)}, merge=True)
    return {"following": True, "follower_count": int(doc.get("follower_count") or 0) + 1}


@collections_router.delete("/collections/{col_id}/follow")
async def unfollow_collection(col_id: str, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}

    follow_id = _follow_doc_id(col_id, user["uid"])
    f_ref = fs.collection(COL_FOLLOWS_COL).document(follow_id)
    if not f_ref.get().exists:
        return {"following": False, "follower_count": int(doc.get("follower_count") or 0)}
    f_ref.delete()
    _remove_recent_follower(ref, doc, user["uid"])
    new_count = max(0, int(doc.get("follower_count") or 0) - 1)
    ref.set({"follower_count": new_count}, merge=True)
    return {"following": False, "follower_count": new_count}


@collections_router.get("/collections/{col_id}/follow/status")
async def collection_follow_status(col_id: str, request: Request):
    """Public — anon callers get `{following: false}`. Authenticated callers
    get `{following, self, follower_count}`. Kept lightweight to avoid an
    Auth requirement so the badge can render for logged-out visitors too."""
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    count = int(doc.get("follower_count") or 0)

    # Try to extract Bearer token; ignore errors for anon.
    uid = None
    self_owner = False
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        try:
            from firebase_admin import auth as fb_auth
            token = auth_header.split(" ", 1)[1].strip()
            decoded = fb_auth.verify_id_token(token, clock_skew_seconds=10)
            uid = decoded.get("uid")
        except Exception:
            uid = None

    if uid and uid == doc.get("uid"):
        self_owner = True

    following = False
    if uid and not self_owner:
        f_ref = fs.collection(COL_FOLLOWS_COL).document(_follow_doc_id(col_id, uid))
        following = f_ref.get().exists

    return {"following": following, "self": self_owner, "follower_count": count}


@collections_router.get("/collections/{col_id}/followers")
async def collection_followers(
    col_id: str,
    limit: int = Query(12, ge=1, le=60),
    before: Optional[str] = Query(None, description="ISO timestamp for cursor pagination — returns followers older than this."),
):
    """Public — list up to `limit` followers of a collection (newest first).
    Powers the social-proof avatars on the public collection page.

    Supports simple cursor pagination via `?before=<created_at>` — the client
    receives the last item's `followed_at` and passes it back for the next
    page. This lets us keep the query bounded at 500 in-memory sort while
    still supporting arbitrarily-large follower lists in the future.
    """
    from auth_firebase import USERS_COL, _serialize_user

    col_ref = fs.collection(COL_COL).document(col_id)
    col_snap = col_ref.get()
    if not col_snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    col_doc = col_snap.to_dict() or {}
    total = int(col_doc.get("follower_count") or 0)

    # Fast path — denormalised `recent_followers` (<=10) covers the request.
    recent = col_doc.get("recent_followers") or []
    if not before and limit <= len(recent):
        results = []
        for e in recent[:limit]:
            uid = e.get("uid")
            if not uid:
                continue
            results.append({
                "uid": uid,
                "username": e.get("username"),
                "name": e.get("name"),
                "image": e.get("image"),
                "followed_at": e.get("created_at"),
                "verified": False,
                "is_curator": False,
            })
        return {
            "results": results,
            "follower_count": total,
            "next_cursor": (recent[-1].get("created_at") if total > len(recent) else None),
        }

    # Slow path — in-memory sort, no composite index required.
    q = (
        fs.collection(COL_FOLLOWS_COL)
        .where(filter=firestore.FieldFilter("col_id", "==", col_id))
        .limit(500)
    )
    raw = [snap.to_dict() or {} for snap in q.stream()]
    if before:
        raw = [d for d in raw if (d.get("created_at") or "") < before]
    raw.sort(key=lambda d: d.get("created_at") or "", reverse=True)

    results = []
    last_created_at = None
    for d in raw[:limit]:
        uid = d.get("follower_uid")
        if not uid:
            continue
        us = fs.collection(USERS_COL).document(uid).get()
        if us.exists:
            u = _serialize_user(uid, us.to_dict())
            u["followed_at"] = d.get("created_at")
            results.append(u)
            last_created_at = d.get("created_at")

    next_cursor = last_created_at if len(raw) > limit else None
    return {
        "results": results,
        "follower_count": total,
        "next_cursor": next_cursor,
    }


@collections_router.get("/collections/me/following")
async def collections_followed_by_me(
    user: dict = Depends(require_firebase_user),
    limit: int = Query(30, ge=1, le=100),
):
    """Authed — collections the caller follows, with owner snapshot. Powers the
    'Coleções que sigo' section on the reader's own profile."""
    from auth_firebase import USERS_COL, _serialize_user

    q = (
        fs.collection(COL_FOLLOWS_COL)
        .where(filter=firestore.FieldFilter("follower_uid", "==", user["uid"]))
        .limit(500)
    )
    raw = [snap.to_dict() or {} for snap in q.stream()]
    raw.sort(key=lambda d: d.get("created_at") or "", reverse=True)
    results = []
    for d in raw[:limit]:
        col_id = d.get("col_id")
        if not col_id:
            continue
        cs = fs.collection(COL_COL).document(col_id).get()
        if not cs.exists:
            continue
        cdoc = cs.to_dict() or {}
        items = _load_items(cdoc, col_id)  # single read, reused below

        owner = None
        us = fs.collection(USERS_COL).document(cdoc.get("uid", "")).get()
        if us.exists:
            owner = _serialize_user(cdoc.get("uid", ""), us.to_dict())

        # Load first 4 preview posts for the cover mosaic
        from posts import _serialize_post, _is_hidden_post
        preview_posts = []
        for it in items[:4]:
            pid = it.get("post_id")
            if not pid:
                continue
            ps = fs.collection(POSTS_COL).document(pid).get()
            if ps.exists:
                pd_ = ps.to_dict() or {}
                if not _is_hidden_post(pd_):
                    preview_posts.append(_serialize_post(pd_))

        results.append({
            "collection": _serialize(cdoc, items),
            "preview_posts": preview_posts,
            "owner": owner,
            "followed_at": d.get("created_at"),
        })
    return {"results": results}


@collections_router.get("/users/{username}/collections")
async def collections_by_username(
    username: str,
    request: Request = None,
    limit: int = Query(24, ge=1, le=60),
):
    """Public collections owned by <username>. Excludes private ones unless
    the caller IS the owner (auth optional, Bearer token honoured)."""
    from auth_firebase import (
        USERS_COL, USERNAMES_COL, _serialize_user,
        normalize_username, is_valid_username,
    )

    if not is_valid_username(username)[0]:
        raise HTTPException(status_code=400, detail="invalid_username")
    key = normalize_username(username)

    uid = None
    reservation = fs.collection(USERNAMES_COL).document(key).get()
    if reservation.exists:
        uid = reservation.get("uid")
    if uid is None:
        q = (
            fs.collection(USERS_COL)
            .where(filter=firestore.FieldFilter("username", "==", key))
            .limit(1)
        )
        for snap in q.stream():
            uid = snap.id
            break
    if not uid:
        raise HTTPException(status_code=404, detail="user_not_found")

    # Optional caller detection so the owner sees their private collections
    caller_uid = None
    if request is not None:
        auth_header = request.headers.get("authorization", "")
        if auth_header.lower().startswith("bearer "):
            token = auth_header[7:].strip()
            try:
                from firebase_admin import auth as fb_auth
                decoded = fb_auth.verify_id_token(token, check_revoked=False)
                caller_uid = decoded.get("uid")
            except Exception:
                caller_uid = None

    is_owner = caller_uid == uid

    q = fs.collection(COL_COL).where(
        filter=firestore.FieldFilter("uid", "==", uid)
    ).limit(200)
    docs = [(s.id, s.to_dict() or {}) for s in q.stream()]
    # Filter private unless owner viewing themselves
    if not is_owner:
        docs = [(cid, d) for cid, d in docs if not d.get("is_private")]

    # Sort: pinned first, then order asc, then created_at desc
    def _sort_key(t):
        _, d = t
        return (
            0 if d.get("pinned_as_featured") else 1,
            int(d.get("order") or 0),
            # Firestore ISO timestamps sort correctly as strings; negate via
            # a wrapper so newest comes first.
        )
    docs.sort(key=_sort_key)
    # Secondary DESC sort on created_at is stable-safe when applied second:
    docs.sort(key=lambda t: (t[1].get("created_at") or ""), reverse=True)
    docs.sort(key=_sort_key)

    from posts import _serialize_post, _is_hidden_post
    owner_snap = fs.collection(USERS_COL).document(uid).get()
    owner = _serialize_user(uid, owner_snap.to_dict()) if owner_snap.exists else None

    results = []
    for cid, d in docs[:limit]:
        items = _load_items(d, cid)
        preview_posts = []
        for it in items[:4]:
            pid = it.get("post_id")
            if not pid:
                continue
            ps = fs.collection(POSTS_COL).document(pid).get()
            if ps.exists:
                pd_ = ps.to_dict() or {}
                if not _is_hidden_post(pd_):
                    preview_posts.append(_serialize_post(pd_))
        results.append({
            "collection": _serialize(d, items),
            "preview_posts": preview_posts,
        })
    return {"results": results, "owner": owner, "is_owner": is_owner}


__all__ = ["collections_router"]
