"""Backfill denormalised counters introduced in iteration 13:
  - Users/{uid}.favorite_score_total  = sum of all their collections' scores
  - favorite_collections/{cid}.recent_followers = latest 10 followers snapshot

Safe to run repeatedly.

    cd /app/backend && python3 -m scripts.backfill_denormalised
"""
from __future__ import annotations
import logging
import sys

sys.path.insert(0, "/app/backend")

from auth_firebase import fs, USERS_COL  # noqa: E402
from favorite_collections import (  # noqa: E402
    COL_COL, COL_FOLLOWS_COL, _refresh_owner_total,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("backfill_denorm")


def _rebuild_recent_followers() -> None:
    """For every collection with follower_count > 0, materialise the last 10
    followers into `recent_followers`."""
    for c in fs.collection(COL_COL).limit(1000).stream():
        cd = c.to_dict() or {}
        if int(cd.get("follower_count") or 0) <= 0:
            continue
        # Query followers of this collection
        follows = list(
            fs.collection(COL_FOLLOWS_COL)
            .where("col_id", "==", c.id).limit(500).stream()
        )
        raw = [s.to_dict() or {} for s in follows]
        raw.sort(key=lambda d: d.get("created_at") or "", reverse=True)
        recent = []
        for d in raw[:10]:
            uid = d.get("follower_uid")
            if not uid:
                continue
            us = fs.collection(USERS_COL).document(uid).get()
            if not us.exists:
                continue
            u = us.to_dict() or {}
            recent.append({
                "uid": uid,
                "username": u.get("username"),
                "name": u.get("name") or u.get("username"),
                "image": u.get("image"),
                "created_at": d.get("created_at"),
            })
        c.reference.set({"recent_followers": recent}, merge=True)
        log.info("collection %s → recent_followers=%d", c.id, len(recent))


def _rebuild_user_totals() -> None:
    """For every user, refresh favorite_score_total by summing collections."""
    for u in fs.collection(USERS_COL).limit(1000).stream():
        try:
            _refresh_owner_total(u.id)
            log.info("user %s totals refreshed", u.id)
        except Exception as e:
            log.warning("skip user %s: %s", u.id, e)


def main() -> None:
    log.info("backfilling favorite_score_total on user docs …")
    _rebuild_user_totals()
    log.info("backfilling recent_followers on collection docs …")
    _rebuild_recent_followers()
    log.info("done.")


if __name__ == "__main__":
    main()
