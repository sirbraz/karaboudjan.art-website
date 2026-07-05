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
    """One-way promotion: move `items` array into a sub-collection."""
    batch = fs.batch()
    n = 0
    for idx, it in enumerate(current_items):
        pid = it.get("post_id")
        if not pid:
            continue
        ref = fs.collection(COL_COL).document(col_id).collection(ITEMS_SUBCOL).document(pid)
        batch.set(ref, {"post_id": pid, "order": idx, "added_at": _now()})
        n += 1
        if n % 400 == 0:
            batch.commit()
            batch = fs.batch()
    batch.commit()
    fs.collection(COL_COL).document(col_id).set(
        {"uses_subcol": True, "items": firestore.DELETE_FIELD}, merge=True
    )
    logger.info("collection %s migrated to sub-collection (%d items)", col_id, n)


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
        return _serialize(doc, items)

    items.append({"post_id": body.post_id})
    if len(items) > ARRAY_LIMIT:
        _migrate_to_subcol(col_id, items)
        doc["uses_subcol"] = True
        return _serialize(doc, items)
    ref.set({"items": items}, merge=True)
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
        return _serialize(doc, _load_items(doc, col_id))

    items = [it for it in (doc.get("items") or []) if it.get("post_id") != post_id]
    ref.set({"items": items}, merge=True)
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
