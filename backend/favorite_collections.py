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

collections_router = APIRouter()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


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


def _serialize(doc: dict) -> dict:
    return {
        "id": doc.get("id"),
        "uid": doc.get("uid"),
        "name": doc.get("name"),
        "description": doc.get("description", ""),
        "created_at": doc.get("created_at"),
        "order": int(doc.get("order") or 0),
        "items": doc.get("items") or [],
    }


@collections_router.get("/collections/me")
async def list_my_collections(user: dict = Depends(require_firebase_user)):
    q = fs.collection(COL_COL).where(
        filter=firestore.FieldFilter("uid", "==", user["uid"])
    ).limit(100)
    rows = [_serialize(snap.to_dict() or {}) for snap in q.stream()]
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
    }
    fs.collection(COL_COL).document(cid).set(doc)
    return _serialize(doc)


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
    return _serialize(doc)


@collections_router.delete("/collections/{col_id}")
async def delete_collection(col_id: str, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    if (snap.to_dict() or {}).get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")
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
    items = list(doc.get("items") or [])
    if any(it.get("post_id") == body.post_id for it in items):
        return _serialize(doc)  # idempotent
    items.append({"post_id": body.post_id})
    ref.set({"items": items}, merge=True)
    doc["items"] = items
    return _serialize(doc)


@collections_router.delete("/collections/{col_id}/items/{post_id}")
async def remove_item(col_id: str, post_id: str, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")
    items = [it for it in (doc.get("items") or []) if it.get("post_id") != post_id]
    ref.set({"items": items}, merge=True)
    doc["items"] = items
    return _serialize(doc)


@collections_router.post("/collections/{col_id}/reorder")
async def reorder_items(col_id: str, body: ReorderIn, user: dict = Depends(require_firebase_user)):
    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    if doc.get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")
    # Preserve only ids present in current items; append any missing at the end
    current_ids = {it.get("post_id") for it in (doc.get("items") or [])}
    ordered = [{"post_id": pid} for pid in body.post_ids if pid in current_ids]
    # Append leftovers preserving stable order
    leftovers = [it for it in (doc.get("items") or []) if it.get("post_id") not in {x["post_id"] for x in ordered}]
    ordered.extend(leftovers)
    ref.set({"items": ordered}, merge=True)
    doc["items"] = ordered
    return _serialize(doc)


@collections_router.get("/collections/{col_id}")
async def get_collection(col_id: str, limit: int = Query(60, ge=1, le=200)):
    """Public — anyone can view a collection page by ID (share-friendly)."""
    from posts import _serialize_post  # avoid cycles

    ref = fs.collection(COL_COL).document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    doc = snap.to_dict() or {}
    items = (doc.get("items") or [])[:limit]

    out_posts = []
    for it in items:
        pid = it.get("post_id")
        if not pid:
            continue
        ps = fs.collection(POSTS_COL).document(pid).get()
        if not ps.exists:
            continue
        out_posts.append(_serialize_post(ps.to_dict() or {}))

    return {
        "collection": _serialize(doc),
        "posts": out_posts,
    }


__all__ = ["collections_router"]
