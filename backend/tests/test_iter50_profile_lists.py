"""Iter50 — profile lists + snapshots + mixed library feed."""
import os
import requests
import pytest

BASE = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"

def _login(email, password):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True}, timeout=15)
    r.raise_for_status()
    return r.json()["idToken"]

@pytest.fixture(scope="module")
def alice_token():
    return _login("qa.alice@example.com", "Test1234!")

# --- public lists ------------------------------------------------------------
def test_julian_public_lists_want_has_book():
    r = requests.get(f"{BASE}/api/users/julian/lists", timeout=15)
    assert r.status_code == 200
    body = r.json()
    lists = body["lists"]
    # All 4 lists must NOT be null (public defaults after migration)
    for k in ("read", "reading", "dropped", "want"):
        assert lists[k] is not None, f"list {k} is null (should be public)"
    assert any(b["book_id"] == "OL16921114W" for b in lists["want"])

def test_alice_lists_all_public(alice_token):
    r = requests.get(f"{BASE}/api/users/qa_alice/lists", timeout=15)
    assert r.status_code == 200
    for k, v in r.json()["lists"].items():
        assert v is not None, f"{k} null for qa_alice"

# --- privacy still works -----------------------------------------------------
def test_patch_visibility_persists(alice_token):
    h = {"Authorization": f"Bearer {alice_token}"}
    # set read=False
    r = requests.patch(f"{BASE}/api/users/me", json={"list_visibility": {"read": False}}, headers=h, timeout=15)
    assert r.status_code == 200
    assert r.json()["list_visibility"]["read"] is False
    # public view should now show read as null
    pub = requests.get(f"{BASE}/api/users/qa_alice/lists", timeout=15).json()
    assert pub["lists"]["read"] is None
    # restore
    requests.patch(f"{BASE}/api/users/me", json={"list_visibility": {"read": True}}, headers=h, timeout=15)
    pub2 = requests.get(f"{BASE}/api/users/qa_alice/lists", timeout=15).json()
    assert pub2["lists"]["read"] is not None

# --- snapshots OL fallback ---------------------------------------------------
def test_snapshots_ol_fallback():
    r = requests.get(f"{BASE}/api/books/snapshots?ids=OL16921114W", timeout=20)
    assert r.status_code == 200
    b = r.json()["books"]["OL16921114W"]
    assert b["cover_image"].startswith("http")
    assert "Marijuana" in b["name"]

# --- mixed library feed ------------------------------------------------------
def test_library_mixed_feed_paginated():
    r = requests.get(f"{BASE}/api/books?page=1&limit=30", timeout=20)
    assert r.status_code == 200
    d = r.json()
    assert len(d["results"]) >= 15
    assert d["total_pages"] >= 2
    # community-active books must appear first (post_count > 0)
    assert d["results"][0].get("post_count", 0) > 0
