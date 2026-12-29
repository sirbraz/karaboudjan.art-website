"""Badge counts cache invalidation wiring.

Validates that the `_badge_counts_cache` field on the user doc is dropped
right after any of the tracked write actions:
  * favorite add / remove
  * follow / unfollow

The cache is populated by GET /badges/me and read by subsequent calls
for up to 5 minutes. Every write that mutates one of the tracked counts
must invalidate the cache immediately so the next /badges/me returns
fresh numbers.
"""
from __future__ import annotations
import os
from pathlib import Path
import requests
import pytest
from firebase_admin import firestore, credentials, initialize_app, _apps

BASE = os.environ.get("REACT_APP_BACKEND_URL", "").rstrip("/")
if not BASE:
    with open(Path(__file__).resolve().parents[2] / "frontend" / ".env") as fh:
        for ln in fh:
            if ln.startswith("REACT_APP_BACKEND_URL="):
                BASE = ln.split("=", 1)[1].strip().rstrip("/")
                break
assert BASE

FB_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _login(email, pw):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FB_KEY}",
        json={"email": email, "password": pw, "returnSecureToken": True}, timeout=15)
    r.raise_for_status()
    return r.json()


def _fs():
    if not _apps:
        cred = credentials.Certificate(os.environ["FIREBASE_ADMIN_CREDENTIALS"])
        initialize_app(cred)
    return firestore.client()


@pytest.fixture(scope="module")
def alice():
    d = _login("qa.alice@example.com", "Test1234!")
    return {"headers": {"Authorization": f"Bearer {d['idToken']}"}, "uid": d["localId"]}


@pytest.fixture(scope="module")
def bob():
    d = _login("qa.bob@example.com", "Test1234!")
    return {"headers": {"Authorization": f"Bearer {d['idToken']}"}, "uid": d["localId"]}


def _seed_cache(uid: str) -> None:
    """Prime _badge_counts_cache with a stale fake so we can detect its removal."""
    _fs().collection("Users").document(uid).set(
        {"_badge_counts_cache": {"data": {"posts": 999}, "ts": 999_999_999}}, merge=True)


def _has_cache(uid: str) -> bool:
    snap = _fs().collection("Users").document(uid).get()
    return bool((snap.to_dict() or {}).get("_badge_counts_cache"))


class TestBadgeCacheInvalidation:
    def test_follow_invalidates_followee_cache(self, alice, bob):
        # Isolate initial state: the synthetic seed pre-follows so the
        # iteration-4 backfill tests have baseline counts. Start this test
        # from "not following" so the POST below performs a real follow.
        requests.delete(f"{BASE}/api/follow/qa_bob", headers=alice["headers"], timeout=15)
        _seed_cache(bob["uid"])
        assert _has_cache(bob["uid"]), "seed must land"
        r = requests.post(f"{BASE}/api/follow/qa_bob", headers=alice["headers"], timeout=15)
        assert r.status_code == 200, r.text
        assert not _has_cache(bob["uid"]), "follow must invalidate followee cache"

    def test_unfollow_invalidates_followee_cache(self, alice, bob):
        # Ensure alice is following bob (idempotent).
        requests.post(f"{BASE}/api/follow/qa_bob", headers=alice["headers"], timeout=15)
        _seed_cache(bob["uid"])
        assert _has_cache(bob["uid"])
        r = requests.delete(f"{BASE}/api/follow/qa_bob", headers=alice["headers"], timeout=15)
        assert r.status_code == 200, r.text
        assert not _has_cache(bob["uid"]), "unfollow must invalidate followee cache"
        # Restore the synthetic seed baseline (Alice follows Bob) so other tests
        # relying on baseline follow counts are not affected by this test.
        requests.post(f"{BASE}/api/follow/qa_bob", headers=alice["headers"], timeout=15)

    def test_favorite_invalidates_actor_cache(self, alice, bob):
        # Need a post to favorite. Fetch anything from the public feed.
        feed = requests.get(f"{BASE}/api/posts?limit=20", timeout=15).json()
        items = feed.get("results") or feed.get("items") or feed.get("posts") or []
        assert items, "public feed must have at least 1 post to run this test"
        post_id = items[0]["id"]

        # Add favorite → cache invalidated (award_new_badges runs).
        _seed_cache(alice["uid"])
        r = requests.post(f"{BASE}/api/favorites/{post_id}", headers=alice["headers"], timeout=15)
        assert r.status_code == 200, r.text
        assert not _has_cache(alice["uid"]), "add-favorite must invalidate actor cache"

        # Remove favorite → cache invalidated again.
        _seed_cache(alice["uid"])
        r = requests.delete(f"{BASE}/api/favorites/{post_id}", headers=alice["headers"], timeout=15)
        assert r.status_code == 200, r.text
        assert not _has_cache(alice["uid"]), "remove-favorite must invalidate actor cache"
