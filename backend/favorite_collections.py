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
from datetime import datetime, timezone
from typing import Optional, List

from fastapi import APIRouter, Depends, HTTPException, Query
from firebase_admin import firestore
from pydantic import BaseModel, Field

from auth_firebase import require_firebase_user, fs

logger = logging.getLogger(__name__)
COL_COL = "favorite_collections"
POSTS_COL = "curator_posts"
ITEMS_SUBCOL = "items"           # sub-collection used once we outgrow the array
ARRAY_LIMIT  = 200               # migrate to sub-collection above this

collections_router = APIRouter()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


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

def _compute_score(col_doc: dict, col_id: str) -> int:
    """Sum favorite_count of the first SCORE_ITEM_CAP items."""
    items = _load_items(col_doc, col_id)[:SCORE_ITEM_CAP]
    total = 0
    for it in items:
        pid = it.get("post_id")
        if not pid:
            continue
        ps = fs.collection(POSTS_COL).document(pid).get()
        if not ps.exists:
            continue
        total += int((ps.to_dict() or {}).get("favorite_count") or 0)
    return total


def _write_score(col_id: str, score: int) -> None:
    fs.collection(COL_COL).document(col_id).set(
        {"favorite_score": int(score), "score_updated_at": _now()}, merge=True
    )


def _refresh_score_if_stale(col_doc: dict, col_id: str) -> int:
    """Return current score. If missing or older than SCORE_TTL_SECONDS,
    recompute + persist."""
    updated_at = col_doc.get("score_updated_at")
    stale = True
    if updated_at:
        try:
            dt = datetime.fromisoformat(updated_at.replace("Z", "+00:00"))
            stale = (datetime.now(timezone.utc) - dt).total_seconds() > SCORE_TTL_SECONDS
        except Exception:
            stale = True
    if not stale and "favorite_score" in col_doc:
        return int(col_doc.get("favorite_score") or 0)
    score = _compute_score(col_doc, col_id)
    _write_score(col_id, score)
    return score




class CollectionIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: Optional[str] = Field(default=None, max_length=280)


class CollectionPatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    description: Optional[str] = Field(default=None, max_length=280)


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
    }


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
        "created_at": _now(),
        "order": order,
        "items": [],
        "uses_subcol": False,
    }
    fs.collection(COL_COL).document(cid).set(doc)
    return _serialize(doc, [])


@collections_router.post("/collections/reorder")
async def reorder_collections(body: ReorderCollectionsIn, user: dict = Depends(require_firebase_user)):
    """Rearrange the caller's collections. Any ids not in body.col_ids are
    appended to the end preserving their existing order."""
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


@collections_router.get("/collections/popular")
async def popular_collections(limit: int = Query(20, ge=1, le=50)):
    """Public — top collections by materialised `favorite_score`.
    Uses the persisted score field, refreshing stale entries lazily.
    Skips empty collections."""
    from posts import _serialize_post  # avoid cycles
    from auth_firebase import USERS_COL, _serialize_user

    # Read every collection doc (cap 500 for safety). Cheap: single scan.
    all_cols = list(fs.collection(COL_COL).limit(500).stream())
    scored: List[dict] = []
    for snap in all_cols:
        d = snap.to_dict() or {}
        # Cheap emptiness check without _load_items sub-collection round-trip
        if not d.get("uses_subcol") and not (d.get("items") or []):
            continue
        score = _refresh_score_if_stale(d, snap.id)
        if score <= 0 and not d.get("items") and not d.get("uses_subcol"):
            continue
        scored.append({"_doc": d, "_id": snap.id, "score": score})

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
        for it in items[:4]:
            pid = it.get("post_id")
            if not pid:
                continue
            ps = fs.collection(POSTS_COL).document(pid).get()
            if ps.exists:
                preview_posts.append(_serialize_post(ps.to_dict() or {}))

        owner = None
        u_snap = fs.collection(USERS_COL).document(d.get("uid", "")).get()
        if u_snap.exists:
            owner = _serialize_user(d.get("uid", ""), u_snap.to_dict())

        results.append({
            "collection": _serialize(d, items),
            "preview_posts": preview_posts,
            "owner": owner,
            "score": entry["score"],
        })
    return {"results": results}


@collections_router.get("/collections/recent")
async def recent_collections(limit: int = Query(12, ge=1, le=30)):
    """Public — newest non-empty collections. Powers the 'Novas essa semana'
    carousel on the Home page."""
    from posts import _serialize_post
    from auth_firebase import USERS_COL, _serialize_user

    # We can't cheap-filter by created_at descending in Firestore without an
    # index for a filtered query — read up to 200 recent docs and filter.
    q = fs.collection(COL_COL).order_by(
        "created_at", direction=firestore.Query.DESCENDING
    ).limit(200)
    results = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        # Skip empty
        if not d.get("uses_subcol") and not (d.get("items") or []):
            continue
        items = _load_items(d, snap.id)
        if not items:
            continue
        preview_posts = []
        for it in items[:4]:
            pid = it.get("post_id")
            if not pid:
                continue
            ps = fs.collection(POSTS_COL).document(pid).get()
            if ps.exists:
                preview_posts.append(_serialize_post(ps.to_dict() or {}))

        owner = None
        u_snap = fs.collection(USERS_COL).document(d.get("uid", "")).get()
        if u_snap.exists:
            owner = _serialize_user(d.get("uid", ""), u_snap.to_dict())

        results.append({
            "collection": _serialize(d, items),
            "preview_posts": preview_posts,
            "owner": owner,
        })
        if len(results) >= limit:
            break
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
    if updates:
        ref.set(updates, merge=True)
        doc.update(updates)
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
    return {"ok": True}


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
            _write_score(col_id, _compute_score(doc, col_id))
        except Exception as e:
            logger.warning("score refresh failed on add_item: %s", e)
        return _serialize(doc, items)

    items.append({"post_id": body.post_id})
    if len(items) > ARRAY_LIMIT:
        _migrate_to_subcol(col_id, items)
        doc["uses_subcol"] = True
        try:
            _write_score(col_id, _compute_score(doc, col_id))
        except Exception as e:
            logger.warning("score refresh failed post-migrate: %s", e)
        return _serialize(doc, items)
    ref.set({"items": items}, merge=True)
    doc["items"] = items
    try:
        _write_score(col_id, _compute_score(doc, col_id))
    except Exception as e:
        logger.warning("score refresh failed on add_item: %s", e)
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
            _write_score(col_id, _compute_score(doc, col_id))
        except Exception as e:
            logger.warning("score refresh failed on remove_item: %s", e)
        return _serialize(doc, _load_items(doc, col_id))

    items = [it for it in (doc.get("items") or []) if it.get("post_id") != post_id]
    ref.set({"items": items}, merge=True)
    doc["items"] = items
    try:
        _write_score(col_id, _compute_score(doc, col_id))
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
async def get_collection(col_id: str, limit: int = Query(60, ge=1, le=200)):
    """Public — anyone can view a collection page by ID (share-friendly)."""
    from posts import _serialize_post  # avoid cycles

    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    items = _load_items(doc, col_id)[:limit]

    out_posts = []
    for it in items:
        pid = it.get("post_id")
        if not pid:
            continue
        ps = fs.collection(POSTS_COL).document(pid).get()
        if not ps.exists:
            continue
        out_posts.append(_serialize_post(ps.to_dict() or {}))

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
        "collection": _serialize(doc, items),
        "posts": out_posts,
        "owner": owner,
    }


__all__ = ["collections_router"]
