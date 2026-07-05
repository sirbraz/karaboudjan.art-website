"""Backfill `favorite_score` + `score_updated_at` on every collection doc.

Run once after deploying the materialised-score change:

    cd /app/backend && python3 -m scripts.backfill_collection_scores

Idempotent — safe to re-run any time (also useful as a periodic cron).
"""
from __future__ import annotations
import logging
import sys

# Ensure the backend dir is on sys.path when invoked as `python -m`
sys.path.insert(0, "/app/backend")

from favorite_collections import (  # noqa: E402
    COL_COL, _compute_score, _write_score, _load_items,
)
from auth_firebase import fs  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("backfill_scores")


def main() -> None:
    total = updated = 0
    for snap in fs.collection(COL_COL).limit(1000).stream():
        total += 1
        d = snap.to_dict() or {}
        # Skip empty collections
        if not d.get("uses_subcol") and not (d.get("items") or []):
            continue
        items = _load_items(d, snap.id)
        if not items:
            continue
        try:
            score, dominant = _compute_score(d, snap.id)
            _write_score(snap.id, score, dominant)
            updated += 1
            log.info("%s → score=%d (%d items)", snap.id, score, len(items))
        except Exception as e:
            log.warning("skip %s: %s", snap.id, e)
    log.info("Done. scanned=%d, updated=%d", total, updated)


if __name__ == "__main__":
    main()
