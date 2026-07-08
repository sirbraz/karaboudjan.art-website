"""
search_index_admin.py — admin-only endpoint to backfill the `name_lower` +
`name_tokens` search fields across the item collections (books, films,
series, people). Runs in batched updates of 400 (below Firestore's 500
limit) and is idempotent — re-running is safe.

Usage:
    POST /api/admin/backfill-search-index
    body: {"collections": ["books","films","series","people"]}
         (optional; defaults to all four)

Returns per-collection counters {scanned, updated, skipped}.
"""
import logging
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from auth_firebase import require_admin, fs
from search_index import normalize_search_fields

logger = logging.getLogger("search_index_admin")

search_admin_router = APIRouter(prefix="/api")

DEFAULT_COLLECTIONS = ["books", "films", "series", "people"]
BATCH_SIZE = 400


class BackfillIn(BaseModel):
    collections: Optional[List[str]] = None


@search_admin_router.post("/admin/backfill-search-index")
async def backfill_search_index(body: BackfillIn, _: dict = Depends(require_admin)):
    """Walk each targeted collection and set `name_lower`/`name_tokens`
    on every document that has a `name` field. Documents already carrying
    up-to-date values are skipped (idempotent).
    """
    cols = body.collections or DEFAULT_COLLECTIONS
    # Whitelist — reject arbitrary collections to avoid accidentally
    # rewriting private data like `users` or `posts`.
    for c in cols:
        if c not in DEFAULT_COLLECTIONS:
            raise HTTPException(status_code=400, detail=f"invalid_collection:{c}")

    report = {}
    for col_name in cols:
        scanned = 0
        updated = 0
        skipped = 0
        batch = fs.batch()
        pending = 0
        for snap in fs.collection(col_name).stream():
            scanned += 1
            d = snap.to_dict() or {}
            name = d.get("name")
            if not name:
                skipped += 1
                continue
            fields = normalize_search_fields(name)
            # Skip if both fields already match (idempotency short-circuit)
            if (d.get("name_lower") == fields["name_lower"]
                    and list(d.get("name_tokens") or []) == fields["name_tokens"]):
                skipped += 1
                continue
            batch.set(snap.reference, fields, merge=True)
            pending += 1
            updated += 1
            if pending >= BATCH_SIZE:
                batch.commit()
                batch = fs.batch()
                pending = 0
        if pending:
            batch.commit()
        report[col_name] = {"scanned": scanned, "updated": updated, "skipped": skipped}
        logger.info("backfill-search-index[%s]: %s", col_name, report[col_name])

    return {"ok": True, "report": report}


__all__ = ["search_admin_router"]
