"""
One-off migration: flip legacy default `list_visibility` (all False) to the
new default (all True) so existing users' reading lists become visible on
their public profile.

Rules:
  - Docs where `list_visibility` is missing → set to {read:T, reading:T, dropped:T, want:T}.
  - Docs where every value is False (the pre-flip signup default) → same.
  - Docs with at least one True value → LEFT UNTOUCHED (respect explicit choice).
  - Docs with a partial dict (some keys missing) → fill missing keys with True.

Idempotent. Safe to re-run.

Run:
    cd /app/backend && python3 -m scripts.migrate_list_visibility_to_public
"""
from __future__ import annotations
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
BACKEND = os.path.dirname(HERE)
if BACKEND not in sys.path:
    sys.path.insert(0, BACKEND)

import firebase_admin
from firebase_admin import credentials, firestore

LIST_KEYS = ("read", "reading", "dropped", "want")


def _init_admin():
    if not firebase_admin._apps:
        cred_path = os.environ.get(
            "FIREBASE_ADMIN_JSON", "/app/backend/secrets/firebase-admin.json"
        )
        firebase_admin.initialize_app(credentials.Certificate(cred_path))
    return firestore.client()


def main() -> None:
    fs = _init_admin()

    flipped = 0
    filled = 0
    skipped_explicit = 0
    scanned = 0

    batch = fs.batch()
    n_in_batch = 0

    for snap in fs.collection("Users").stream():
        scanned += 1
        d = snap.to_dict() or {}
        vis = d.get("list_visibility")

        needs_update = False
        new_vis: dict = {}

        if not isinstance(vis, dict):
            new_vis = {k: True for k in LIST_KEYS}
            needs_update = True
            flipped += 1
        else:
            # Are ALL current keys False? (Legacy default.)
            all_false = len(vis) > 0 and all(vis.get(k) is False for k in LIST_KEYS if k in vis) and all(k in vis for k in LIST_KEYS)
            if all_false:
                new_vis = {k: True for k in LIST_KEYS}
                needs_update = True
                flipped += 1
            else:
                # At least one True or dict differs — respect user choice, but
                # backfill any MISSING keys with True.
                new_vis = dict(vis)
                changed_here = False
                for k in LIST_KEYS:
                    if k not in new_vis:
                        new_vis[k] = True
                        changed_here = True
                if changed_here:
                    needs_update = True
                    filled += 1
                else:
                    skipped_explicit += 1

        if needs_update:
            batch.set(snap.reference, {"list_visibility": new_vis}, merge=True)
            n_in_batch += 1
            if n_in_batch >= 400:
                batch.commit()
                batch = fs.batch()
                n_in_batch = 0

    if n_in_batch > 0:
        batch.commit()

    print(f"Scanned users: {scanned}")
    print(f"Flipped (missing or all-False → all-True): {flipped}")
    print(f"Backfilled missing keys with True:         {filled}")
    print(f"Skipped (user had explicit preferences):   {skipped_explicit}")


if __name__ == "__main__":
    main()
