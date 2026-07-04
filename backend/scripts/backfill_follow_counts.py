"""
One-off backfill: recompute follower_count / following_count for every user
by aggregating the current `follows` collection. Idempotent — safe to re-run.

Run:
    cd /app/backend && python3 -m scripts.backfill_follow_counts
"""
from __future__ import annotations
import os
import sys
from collections import Counter

# Ensure /app/backend is on sys.path when invoked directly.
HERE = os.path.dirname(os.path.abspath(__file__))
BACKEND = os.path.dirname(HERE)
if BACKEND not in sys.path:
    sys.path.insert(0, BACKEND)

import firebase_admin
from firebase_admin import credentials, firestore


def _init_admin():
    if not firebase_admin._apps:
        cred_path = os.environ.get(
            "FIREBASE_ADMIN_JSON", "/app/backend/secrets/firebase-admin.json"
        )
        firebase_admin.initialize_app(credentials.Certificate(cred_path))
    return firestore.client()


def main() -> None:
    fs = _init_admin()

    followers_of: Counter[str] = Counter()   # uid -> follower_count
    following_of: Counter[str] = Counter()   # uid -> following_count

    total = 0
    for snap in fs.collection("follows").stream():
        d = snap.to_dict() or {}
        er = d.get("follower_uid")
        ee = d.get("followee_uid")
        if not er or not ee:
            continue
        following_of[er] += 1
        followers_of[ee] += 1
        total += 1

    uids = set(followers_of) | set(following_of)
    # Also include every existing user so their counts are reset to 0 when
    # they no longer have any follows.
    for snap in fs.collection("Users").stream():
        uids.add(snap.id)

    print(f"processed {total} follows across {len(uids)} users")

    batch = fs.batch()
    n = 0
    for uid in uids:
        ref = fs.collection("Users").document(uid)
        batch.set(
            ref,
            {
                "follower_count": followers_of.get(uid, 0),
                "following_count": following_of.get(uid, 0),
            },
            merge=True,
        )
        n += 1
        if n % 400 == 0:
            batch.commit()
            batch = fs.batch()
    batch.commit()

    print(f"wrote counts for {n} users")


if __name__ == "__main__":
    main()
