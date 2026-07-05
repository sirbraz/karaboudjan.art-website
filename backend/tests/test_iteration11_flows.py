"""Iteration 11 backend tests — followers strip, /me/following, warmer, route collision."""
import os
import time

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
def bob_uid(tok_bob):
    return requests.get(f"{BASE}/api/users/me", headers=H(tok_bob), timeout=15).json().get("uid")


# --- 1. followers endpoint ---------------------------------------------------

def test_followers_404_for_missing(tok_alice):
    r = requests.get(f"{BASE}/api/collections/does-not-exist-xyz/followers?limit=8", timeout=15)
    assert r.status_code == 404


def test_followers_lists_bob_after_follow(tok_bob, bob_uid):
    # ensure unfollowed first
    requests.delete(f"{BASE}/api/collections/{ALICE_COL}/follow", headers=H(tok_bob), timeout=15)
    r0 = requests.get(f"{BASE}/api/collections/{ALICE_COL}/followers?limit=8", timeout=15)
    assert r0.status_code == 200
    body0 = r0.json()
    assert "results" in body0 and "follower_count" in body0
    assert not any(u.get("uid") == bob_uid for u in body0["results"])

    # follow
    rf = requests.post(f"{BASE}/api/collections/{ALICE_COL}/follow", headers=H(tok_bob), timeout=15)
    assert rf.status_code == 200

    r1 = requests.get(f"{BASE}/api/collections/{ALICE_COL}/followers?limit=8", timeout=15)
    assert r1.status_code == 200
    body1 = r1.json()
    assert body1["follower_count"] >= 1
    uids = [u.get("uid") for u in body1["results"]]
    assert bob_uid in uids
    bob_entry = next(u for u in body1["results"] if u.get("uid") == bob_uid)
    assert bob_entry.get("username") == "qa_bob"


def test_followers_empty_after_unfollow(tok_bob, bob_uid):
    requests.delete(f"{BASE}/api/collections/{ALICE_COL}/follow", headers=H(tok_bob), timeout=15)
    r = requests.get(f"{BASE}/api/collections/{ALICE_COL}/followers?limit=8", timeout=15)
    assert r.status_code == 200
    uids = [u.get("uid") for u in r.json()["results"]]
    assert bob_uid not in uids


# --- 2. /me/following --------------------------------------------------------

def test_me_following_requires_auth():
    r = requests.get(f"{BASE}/api/collections/me/following", timeout=15)
    assert r.status_code in (401, 403)


def test_me_following_returns_followed_collections(tok_bob):
    # ensure Bob follows Alice's coll
    requests.post(f"{BASE}/api/collections/{ALICE_COL}/follow", headers=H(tok_bob), timeout=15)
    r = requests.get(f"{BASE}/api/collections/me/following?limit=30", headers=H(tok_bob), timeout=15)
    assert r.status_code == 200, r.text
    body = r.json()
    assert "results" in body
    ids = [(e.get("collection") or {}).get("id") for e in body["results"]]
    assert ALICE_COL in ids
    entry = next(e for e in body["results"] if (e.get("collection") or {}).get("id") == ALICE_COL)
    assert "owner" in entry and entry["owner"] is not None
    assert entry["owner"].get("username") == "qa_alice"
    assert "preview_posts" in entry
    assert "followed_at" in entry


# --- 3. Route collision regression ------------------------------------------

def test_me_following_route_does_not_fallthrough_to_col_id(tok_bob):
    """`/collections/me/following` must NOT match `/collections/{col_id}` (which
    would return 404 not_found because 'me' isn't a col id, OR return a
    different JSON shape)."""
    r = requests.get(f"{BASE}/api/collections/me/following", headers=H(tok_bob), timeout=15)
    assert r.status_code == 200
    body = r.json()
    # /{col_id} returns {"collection":..., "posts":..., "owner":...}
    # /me/following returns {"results": [...]}. Assert we got the right shape.
    assert "results" in body
    assert "posts" not in body


# --- 4. Popular cache warmer -----------------------------------------------

def test_popular_cache_endpoint_cached(tok_bob):
    """Warmer should have run within ~20s of startup, so cache is warm."""
    r = requests.get(f"{BASE}/api/collections/popular?limit=5", timeout=30)
    assert r.status_code == 200
    body = r.json()
    assert "results" in body
    assert body.get("cached") is True, f"Expected cached True (warmer should keep it warm), got {body.get('cached')}"
