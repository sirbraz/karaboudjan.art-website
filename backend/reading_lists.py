"""
Reading Lists — Phase C.

Firestore layout (flat, cheap to query):

    reading_lists/{uid}_{book_id} = {
        uid:       str,
        book_id:   str,
        list:      "read" | "reading" | "dropped" | "want",
        added_at:  ISO8601 str,
    }

Rules:
  - A book can be in exactly ONE list per user (adding to a new list moves it).
  - `list_visibility[<list>]` on Users/{uid} controls whether *others* can see
    the list. Owners always see their own lists.

Endpoints (all under /api, mounted via auth_firebase.auth_router):
  GET    /lists/me                          -> {read:[], reading:[], dropped:[], want:[]}
  POST   /lists/{list_type}                 -> body {book_id}   (add/move)
  DELETE /lists/{list_type}/{book_id}       -> remove from a list
  GET    /users/{username}/lists            -> visible lists only
  GET    /books/{book_id}/status            -> caller's current list for this book
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone, timedelta
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from auth_firebase import (
    require_firebase_user, fs, USERS_COL, USERNAMES_COL,
    normalize_username, is_valid_username,
)
from firebase_admin import firestore

logger = logging.getLogger(__name__)

LISTS_COL = "reading_lists"
VALID_LISTS = {"read", "reading", "dropped", "want"}


def _doc_id(uid: str, book_id: str) -> str:
    return f"{uid}_{book_id}"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class AddToListIn(BaseModel):
    book_id: str = Field(min_length=1, max_length=128)


class ReorderListIn(BaseModel):
    book_ids: List[str] = Field(default_factory=list, max_length=500)


lists_router = APIRouter()


def _empty_lists() -> dict:
    return {k: [] for k in ("read", "reading", "dropped", "want")}


def _fetch_user_lists(uid: str) -> dict:
    """Return {list_type: [book_id, ...]} for a user."""
    out = _empty_lists()
    q = fs.collection(LISTS_COL).where(
        filter=firestore.FieldFilter("uid", "==", uid)
    )
    for snap in q.stream():
        d = snap.to_dict()
        lt = d.get("list")
        if lt in VALID_LISTS:
            out[lt].append({
                "book_id": d.get("book_id"),
                "added_at": d.get("added_at"),
            })
    for lt in out:
        out[lt].sort(key=lambda b: b.get("added_at") or "", reverse=True)
    return out


@lists_router.get("/lists/me")
async def get_my_lists(user: dict = Depends(require_firebase_user)):
    return _fetch_user_lists(user["uid"])


@lists_router.post("/lists/{list_type}")
async def add_to_list(
    list_type: str,
    body: AddToListIn,
    user: dict = Depends(require_firebase_user),
):
    if list_type not in VALID_LISTS:
        raise HTTPException(status_code=400, detail="invalid_list_type")
    uid = user["uid"]
    ref = fs.collection(LISTS_COL).document(_doc_id(uid, body.book_id))
    now = _now()
    # Preserve existing lifecycle timestamps when moving between lists so the
    # reading-time analytics (`content_stats`) stays accurate:
    #   - `started_at` is stamped the first time the book enters `reading`
    #   - `finished_at` is stamped the first time the book enters `read`
    prior = ref.get()
    prior_data = prior.to_dict() if prior.exists else {}
    payload = {
        "uid": uid,
        "book_id": body.book_id,
        "list": list_type,
        "added_at": now,
    }
    # Keep prior timestamps if they already exist.
    if prior_data.get("started_at"):
        payload["started_at"] = prior_data["started_at"]
    if prior_data.get("finished_at"):
        payload["finished_at"] = prior_data["finished_at"]
    # Stamp lifecycle timestamps as needed.
    if list_type == "reading" and "started_at" not in payload:
        payload["started_at"] = now
    if list_type == "read":
        payload.setdefault("started_at", prior_data.get("started_at") or now)
        payload["finished_at"] = payload.get("finished_at") or now
    ref.set(payload)
    # Book_lover badge only counts books moved to "read".
    if list_type == "read":
        try:
            from badges import award_new_badges
            award_new_badges(uid)
        except Exception as e:
            logger.warning("award_new_badges (reading list) skipped: %s", e)
    return {"ok": True, "list": list_type, "book_id": body.book_id}


@lists_router.delete("/lists/{list_type}/{book_id}")
async def remove_from_list(
    list_type: str,
    book_id: str,
    user: dict = Depends(require_firebase_user),
):
    if list_type not in VALID_LISTS:
        raise HTTPException(status_code=400, detail="invalid_list_type")
    uid = user["uid"]
    ref = fs.collection(LISTS_COL).document(_doc_id(uid, book_id))
    snap = ref.get()
    if not snap.exists:
        return {"ok": True, "removed": False}
    d = snap.to_dict()
    if d.get("list") != list_type:
        # already in a different list; nothing to remove from this one
        return {"ok": True, "removed": False}
    ref.delete()
    # If we removed a book from the "read" list, the read_books count drops
    # → invalidate the caller's badge count cache so /badges/me is fresh.
    if list_type == "read":
        try:
            from badges import invalidate_badge_counts_cache
            invalidate_badge_counts_cache(uid)
        except Exception as e:
            logger.warning("badge cache invalidate (list remove) skipped: %s", e)
    return {"ok": True, "removed": True}


@lists_router.post("/lists/{list_type}/reorder")
async def reorder_list(
    list_type: str,
    body: ReorderListIn,
    user: dict = Depends(require_firebase_user),
):
    """Persist a manual order for the caller's reading list.

    We assign strictly decreasing `added_at` timestamps so the existing
    `sort DESC` in `_fetch_user_lists` renders the exact client order.
    Docs are set with merge=True (idempotent, no writes to unrelated fields).
    Books referenced but not on this list are silently ignored.
    """
    if list_type not in VALID_LISTS:
        raise HTTPException(status_code=400, detail="invalid_list_type")
    uid = user["uid"]
    if not body.book_ids:
        return {"ok": True, "count": 0}
    # Read all docs of this list to filter valid ids (server-side auth check).
    q = fs.collection(LISTS_COL).where(
        filter=firestore.FieldFilter("uid", "==", uid)
    )
    valid_ids = set()
    for snap in q.stream():
        d = snap.to_dict() or {}
        if d.get("list") == list_type:
            bid = d.get("book_id")
            if bid:
                valid_ids.add(bid)
    ordered = [bid for bid in body.book_ids if bid in valid_ids]

    base = datetime.now(timezone.utc)
    batch = fs.batch()
    n = 0
    for i, bid in enumerate(ordered):
        # Decrement 1 second per position so the first id has the largest ts.
        ts = (base - timedelta(seconds=i)).isoformat()
        ref = fs.collection(LISTS_COL).document(_doc_id(uid, bid))
        batch.set(ref, {"added_at": ts}, merge=True)
        n += 1
        if n % 400 == 0:
            batch.commit()
            batch = fs.batch()
    batch.commit()
    return {"ok": True, "count": n}


@lists_router.get("/books/{book_id}/status")
async def book_status(
    book_id: str,
    user: dict = Depends(require_firebase_user),
):
    """Return which list this book is in for the caller (or null)."""
    ref = fs.collection(LISTS_COL).document(_doc_id(user["uid"], book_id))
    snap = ref.get()
    if not snap.exists:
        return {"list": None}
    return {"list": snap.get("list")}


@lists_router.get("/books/snapshots")
async def books_snapshots(ids: str = Query("", description="Comma-separated book ids")):
    """Batch snapshot of book metadata (name, author, cover) for the Estante
    reading-list shelves. Public — book metadata is public. Reads local
    Firestore first (fast, cached community-owned entries) and falls back
    to Open Library for OL-native ids (`OL...W`) that never had a Karaboudjan
    post/interaction. Bounded at 60 ids per call."""
    id_list = [s.strip() for s in ids.split(",") if s.strip()][:60]
    out: dict[str, dict] = {}
    missing_ol: list[str] = []
    for bid in id_list:
        try:
            snap = fs.collection("books").document(bid).get()
            if snap.exists:
                d = snap.to_dict() or {}
                out[bid] = {
                    "id": bid,
                    "name": d.get("name") or d.get("title") or "",
                    "author": d.get("author") or "",
                    "cover_image": d.get("cover_image") or d.get("cover") or "",
                    "date": d.get("date") or "",
                }
                # If the local doc has no cover but this is an OL id, still
                # enrich via OL below.
                if bid.startswith("OL") and not out[bid]["cover_image"]:
                    missing_ol.append(bid)
            elif bid.startswith("OL"):
                missing_ol.append(bid)
        except Exception as e:
            logger.warning("books_snapshots %s failed: %s", bid, e)

    if missing_ol:
        try:
            import asyncio
            from openlibrary import get_book as _ol_get_book
            async def _one(bid: str):
                try:
                    return bid, await _ol_get_book(bid)
                except Exception:
                    return bid, None
            fetched = await asyncio.gather(*[_one(b) for b in missing_ol])
            # Author name from OL requires an extra hop to /authors/OL...A —
            # skip it here to keep the shelf endpoint cheap; the details page
            # already resolves author names in full.
            for bid, data in fetched:
                if not data:
                    continue
                existing = out.get(bid, {})
                out[bid] = {
                    "id": bid,
                    "name": existing.get("name") or data.get("title") or "",
                    "author": existing.get("author") or "",
                    "cover_image": existing.get("cover_image") or data.get("cover_url_large") or data.get("cover_url") or "",
                    "date": existing.get("date") or "",
                }
        except Exception as e:
            logger.warning("books_snapshots OL fallback failed: %s", e)

    return {"books": out}


@lists_router.get("/users/{username}/lists")
async def public_user_lists(username: str, viewer: Optional[str] = Query(None)):
    """Return visible lists for a user. Owner viewers get everything, others
    respect `Users/{uid}.list_visibility`."""
    if not is_valid_username(username)[0]:
        raise HTTPException(status_code=400, detail="invalid_username")
    key = normalize_username(username)

    uid = None
    r_snap = fs.collection(USERNAMES_COL).document(key).get()
    if r_snap.exists:
        uid = r_snap.get("uid")
    if uid is None:
        q = fs.collection(USERS_COL).where(
            filter=firestore.FieldFilter("username", "==", key)
        ).limit(1)
        for snap in q.stream():
            uid = snap.id
            break
    if uid is None:
        raise HTTPException(status_code=404, detail="not_found")

    user_snap = fs.collection(USERS_COL).document(uid).get()
    if not user_snap.exists:
        raise HTTPException(status_code=404, detail="not_found")

    visibility = user_snap.to_dict().get("list_visibility")
    # Missing/invalid dict → treat as public (matches new default). Users who
    # explicitly toggled visibility keep their preferences intact.
    if not isinstance(visibility, dict):
        visibility = {}
    for lt in VALID_LISTS:
        visibility.setdefault(lt, True)
    is_owner = (viewer == uid) if viewer else False

    all_lists = _fetch_user_lists(uid)
    result = {}
    for lt in VALID_LISTS:
        if is_owner or visibility.get(lt):
            result[lt] = all_lists[lt]
        else:
            result[lt] = None       # explicit "private"
    return {"uid": uid, "lists": result}


__all__ = ["lists_router"]
