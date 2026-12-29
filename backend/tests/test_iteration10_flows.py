"""Iteration 10 backend tests — collection follows, popular cache, area filter,
reorder rate-limit, and cron script.
"""
import os
import sys
from pathlib import Path
import subprocess
import time
import uuid

import pytest
import requests

BASE = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"
ALICE_EMAIL = "qa.alice@example.com"
BOB_EMAIL = "qa.bob@example.com"
ALICE_COL = "092ba98c7f0b4c3fa34a721ab1ac848f"


def _token(email):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": "Test1234!", "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


def H(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="session")
def tok_alice():
    return _token(ALICE_EMAIL)


@pytest.fixture(scope="session")
def tok_bob():
    return _token(BOB_EMAIL)


@pytest.fixture(scope="session")
def alice_uid(tok_alice):
    r = requests.get(f"{BASE}/api/users/me", headers=H(tok_alice), timeout=15)
    return r.json().get("uid")


@pytest.fixture(scope="session")
def bob_uid(tok_bob):
    r = requests.get(f"{BASE}/api/users/me", headers=H(tok_bob), timeout=15)
    return r.json().get("uid")


# --- 1. Follow endpoints ---------------------------------------------------

def _cleanup_follow(tok_bob):
    requests.delete(f"{BASE}/api/collections/{ALICE_COL}/follow", headers=H(tok_bob), timeout=15)


def test_follow_status_anonymous():
    r = requests.get(f"{BASE}/api/collections/{ALICE_COL}/follow/status", timeout=15)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["following"] is False
    assert d["self"] is False
    assert "follower_count" in d


def test_follow_status_no_500_missing_auth():
    # explicitly send NO Authorization header
    r = requests.get(f"{BASE}/api/collections/{ALICE_COL}/follow/status", timeout=15)
    assert r.status_code == 200


def test_bob_follows_alice_collection(tok_bob):
    _cleanup_follow(tok_bob)
    r = requests.post(f"{BASE}/api/collections/{ALICE_COL}/follow", headers=H(tok_bob), timeout=15)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["following"] is True
    assert isinstance(d["follower_count"], int)
    assert d["follower_count"] >= 1

    # Idempotent: second call keeps same count
    prev = d["follower_count"]
    r2 = requests.post(f"{BASE}/api/collections/{ALICE_COL}/follow", headers=H(tok_bob), timeout=15)
    assert r2.status_code == 200
    assert r2.json()["follower_count"] == prev

    # Status endpoint reflects following=true and self=false for Bob
    r3 = requests.get(f"{BASE}/api/collections/{ALICE_COL}/follow/status", headers=H(tok_bob), timeout=15)
    assert r3.status_code == 200
    dd = r3.json()
    assert dd["following"] is True
    assert dd["self"] is False


def test_alice_status_self_true(tok_alice):
    r = requests.get(f"{BASE}/api/collections/{ALICE_COL}/follow/status", headers=H(tok_alice), timeout=15)
    assert r.status_code == 200
    assert r.json()["self"] is True


def test_alice_cannot_follow_own(tok_alice):
    r = requests.post(f"{BASE}/api/collections/{ALICE_COL}/follow", headers=H(tok_alice), timeout=15)
    assert r.status_code == 400
    assert "own" in (r.json().get("detail") or "").lower()


def test_bob_unfollow(tok_bob):
    # Ensure following first
    requests.post(f"{BASE}/api/collections/{ALICE_COL}/follow", headers=H(tok_bob), timeout=15)
    r = requests.get(f"{BASE}/api/collections/{ALICE_COL}/follow/status", headers=H(tok_bob), timeout=15)
    before = r.json()["follower_count"]

    r = requests.delete(f"{BASE}/api/collections/{ALICE_COL}/follow", headers=H(tok_bob), timeout=15)
    assert r.status_code == 200
    d = r.json()
    assert d["following"] is False
    assert d["follower_count"] == max(0, before - 1)


# --- 2. Fanout notification -------------------------------------------------

@pytest.fixture
def bob_post(tok_bob):
    r = requests.post(
        f"{BASE}/api/posts/publications", headers=H(tok_bob),
        json={"area": "books", "title": f"QA-i10 {uuid.uuid4().hex[:6]}",
              "body": "Body i10 fanout test 12345"},
        timeout=20,
    )
    assert r.status_code in (200, 201), r.text
    pid = r.json()["id"]
    yield pid
    requests.delete(f"{BASE}/api/posts/{pid}", headers=H(tok_bob), timeout=15)


@pytest.fixture
def alice_temp_col(tok_alice):
    r = requests.post(
        f"{BASE}/api/collections", headers=H(tok_alice),
        json={"name": f"QA-i10-{uuid.uuid4().hex[:6]}"}, timeout=15,
    )
    assert r.status_code == 200, r.text
    cid = r.json()["id"]
    yield cid
    requests.delete(f"{BASE}/api/collections/{cid}", headers=H(tok_alice), timeout=15)


def test_fanout_notifies_follower(tok_alice, tok_bob, alice_temp_col, bob_post):
    """Updated per documented Iteration 33 privacy decision (memory/PRD.md L1812-1826):
    `collection_new_item` broadcast fan-out was intentionally removed. Following a
    collection and adding an item must still work, but no legacy notification is emitted."""
    # Bob follows Alice's temp collection
    r = requests.post(f"{BASE}/api/collections/{alice_temp_col}/follow", headers=H(tok_bob), timeout=15)
    assert r.status_code == 200

    # Alice adds a post → succeeds, but must NOT broadcast a legacy notification
    r = requests.post(f"{BASE}/api/collections/{alice_temp_col}/items",
                      headers=H(tok_alice), json={"post_id": bob_post}, timeout=20)
    assert r.status_code == 200
    time.sleep(2)

    n = requests.get(f"{BASE}/api/notifications/me?limit=20", headers=H(tok_bob), timeout=15)
    assert n.status_code == 200
    items = n.json().get("results") or n.json().get("notifications") or []
    found = [x for x in items if x.get("kind") == "collection_new_item" and x.get("col_id") == alice_temp_col]
    assert not found, f"legacy collection_new_item fan-out must remain disabled, got {found[:1]}"

    # Cleanup follow
    requests.delete(f"{BASE}/api/collections/{alice_temp_col}/follow", headers=H(tok_bob), timeout=15)


def test_fanout_skips_actor(tok_alice, alice_temp_col, bob_post):
    # Alice follows would be blocked (own_collection), so she cannot self-notify.
    # Add her own post → she must not receive collection_new_item for it.
    r = requests.post(f"{BASE}/api/collections/{alice_temp_col}/items",
                      headers=H(tok_alice), json={"post_id": bob_post}, timeout=20)
    assert r.status_code == 200
    time.sleep(1.5)

    n = requests.get(f"{BASE}/api/notifications/me?limit=20", headers=H(tok_alice), timeout=15)
    assert n.status_code == 200
    items = n.json().get("results") or n.json().get("notifications") or []
    self_notifs = [x for x in items if x.get("kind") == "collection_new_item" and x.get("col_id") == alice_temp_col]
    assert not self_notifs, f"Alice should not self-notify: {self_notifs}"


# --- 3. Popular cache ------------------------------------------------------

def test_popular_cache_second_call_cached():
    # Invalidate first via cron so we know start state
    subprocess.run([sys.executable, "-m", "scripts.refresh_stale_scores"],
                   cwd=str(Path(__file__).resolve().parents[1]), capture_output=True, text=True, timeout=180)
    r1 = requests.get(f"{BASE}/api/collections/popular?limit=3", timeout=30)
    assert r1.status_code == 200, r1.text
    d1 = r1.json()
    assert "results" in d1 and "cached" in d1
    assert d1["cached"] is False, f"first call should build cache: {d1}"

    r2 = requests.get(f"{BASE}/api/collections/popular?limit=3", timeout=30)
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["cached"] is True, f"second call should be cached: {d2}"


def test_popular_area_filter():
    r = requests.get(f"{BASE}/api/collections/popular?limit=3&area=books", timeout=30)
    assert r.status_code == 200
    d = r.json()
    for entry in d["results"]:
        assert (entry.get("collection") or {}).get("dominant_area") == "books"

    r2 = requests.get(f"{BASE}/api/collections/popular?limit=3&area=films", timeout=30)
    assert r2.status_code == 200
    # Per iteration note: expected 0 with current seed
    for entry in r2.json()["results"]:
        assert (entry.get("collection") or {}).get("dominant_area") == "films"


# --- 4. Rate limit on reorder ----------------------------------------------

def test_reorder_rate_limit(tok_bob):
    # Bob has his own set of collections; reordering with empty payload is
    # legal (server just returns ok). Fire 31 quick calls; the 31st must 429.
    payload = {"col_ids": []}
    last = None
    got_429 = False
    for i in range(31):
        r = requests.post(f"{BASE}/api/collections/reorder", headers=H(tok_bob), json=payload, timeout=15)
        last = r
        if r.status_code == 429:
            got_429 = True
            break
    assert got_429, f"expected 429 within 31 calls, last={last.status_code} body={last.text[:200]}"
    assert "rate" in (last.json().get("detail") or "").lower()


# --- 5. Cron script --------------------------------------------------------

def test_cron_refresh_stale_scores_invalidates_cache():
    # Warm the cache
    requests.get(f"{BASE}/api/collections/popular?limit=3", timeout=30)
    r = requests.get(f"{BASE}/api/collections/popular?limit=3", timeout=30)
    assert r.json()["cached"] is True

    # Run the cron
    p = subprocess.run(
        [sys.executable, "-m", "scripts.refresh_stale_scores"],
        cwd=str(Path(__file__).resolve().parents[1]), capture_output=True, text=True, timeout=180,
    )
    assert p.returncode == 0, f"stdout={p.stdout}\nstderr={p.stderr}"
    assert "Done" in (p.stdout + p.stderr)

    # Next popular call should be uncached
    r = requests.get(f"{BASE}/api/collections/popular?limit=3", timeout=30)
    assert r.status_code == 200
    assert r.json()["cached"] is False, "cron should invalidate popular cache"
