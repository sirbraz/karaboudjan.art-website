"""Refresh `favorite_score` on any collection whose `score_updated_at` is
older than a configurable threshold. Meant to run every ~30 minutes via cron,
so collections nobody visits stay up-to-date and the popular cache is warm.

    # every 30 min
    */30 * * * * cd /app/backend && python3 -m scripts.refresh_stale_scores

Idempotent — running twice is harmless.
"""
from __future__ import annotations
import logging
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, "/app/backend")

from favorite_collections import (  # noqa: E402
    COL_COL, _compute_score, _write_score, _parse_iso,
    POPULAR_CACHE_DOC,
)
from auth_firebase import fs  # noqa: E402

STALE_AFTER_SECONDS = int(os.environ.get("SCORE_STALE_SECONDS", 30 * 60))

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("refresh_scores")


def main() -> None:
    now = datetime.now(timezone.utc)
    refreshed = skipped = 0
    for snap in fs.collection(COL_COL).limit(1000).stream():
        d = snap.to_dict() or {}
        if not d.get("uses_subcol") and not (d.get("items") or []):
            skipped += 1
            continue
        dt = _parse_iso(d.get("score_updated_at") or "")
        if dt and (now - dt).total_seconds() < STALE_AFTER_SECONDS:
            skipped += 1
            continue
        try:
            score, dominant = _compute_score(d, snap.id)
            _write_score(snap.id, score, dominant)
            refreshed += 1
            log.info("%s → score=%d dominant=%s", snap.id, score, dominant)
        except Exception as e:
            log.warning("skip %s: %s", snap.id, e)
    # Invalidate the popular cache so the next reader sees a fresh top-N.
    try:
        fs.document(POPULAR_CACHE_DOC).set(
            {"invalidated_at": datetime.now(timezone.utc).isoformat()}, merge=True
        )
    except Exception as e:
        log.warning("cache invalidation failed: %s", e)
    log.info("Done. refreshed=%d, skipped=%d", refreshed, skipped)


if __name__ == "__main__":
    main()
