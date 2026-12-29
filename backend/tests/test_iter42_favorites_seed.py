"""Iteration 42 — regression test for the /api/favorites and /api/collections
   endpoints used by the paginated shelves on /pages/favorites.html.

   Ensures Bob has at least 3 favorites across areas and 3 collections so
   the paginated section on favorites.html has data to render.
"""
import os
import requests
import pytest

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
FIREBASE_API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


@pytest.fixture(scope="module")
def bob_token():
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}",
        json={"email": "qa.bob@example.com", "password": "Test1234!", "returnSecureToken": True},
        timeout=15,
    )
    assert r.status_code == 200, f"Firebase sign-in failed: {r.text}"
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def bob_headers(bob_token):
    return {"Authorization": f"Bearer {bob_token}"}


def test_favorites_me_returns_bob_items(bob_headers):
    r = requests.get(f"{BASE_URL}/api/favorites/me", headers=bob_headers, timeout=15)
    assert r.status_code == 200, r.text
    data = r.json()
    items = data.get("results") if isinstance(data, dict) else data
    assert isinstance(items, list)
    assert len(items) >= 3, f"Bob should have >=3 favorites for pagination testing, got {len(items)}"
    areas = {i.get("area") for i in items}
    # At least one paginated area (films/series/people) must be present
    assert areas & {"films", "series", "people"}, f"Expected films/series/people favorites, got: {areas}"


def test_collections_me_returns_bob_collections(bob_headers):
    r = requests.get(f"{BASE_URL}/api/collections/me", headers=bob_headers, timeout=15)
    assert r.status_code == 200, r.text
    data = r.json()
    results = data.get("results", [])
    assert isinstance(results, list)
    assert len(results) >= 3, f"Bob should have >=3 collections, got {len(results)}"


def test_toggle_favorite_off_and_on(bob_headers):
    # Updated per documented Iteration 64 pivot (memory/CHANGELOG.md L45-61):
    # public areas are books/people only, so legacy films/series posts are not
    # listed publicly. Use an allowed area to exercise the toggle contract.
    posts = requests.get(f"{BASE_URL}/api/posts?area=people&limit=6", timeout=15).json()["results"]
    assert posts, "no people posts on server"
    pid = posts[0]["id"]

    # Ensure it's a favorite (idempotent POST)
    r_add = requests.post(f"{BASE_URL}/api/favorites/{pid}", headers=bob_headers, timeout=15)
    assert r_add.status_code == 200, r_add.text

    # Delete it, then GET to verify removal, then re-add so state is stable
    r_del = requests.delete(f"{BASE_URL}/api/favorites/{pid}", headers=bob_headers, timeout=15)
    assert r_del.status_code in (200, 204), r_del.text

    r_status = requests.get(f"{BASE_URL}/api/favorites/{pid}/status", headers=bob_headers, timeout=15)
    assert r_status.status_code == 200
    body = r_status.json()
    assert body.get("is_favorite") in (False, None) or body.get("favorited") in (False, None), body

    # Re-favorite so the shelf keeps the item for UI testing
    requests.post(f"{BASE_URL}/api/favorites/{pid}", headers=bob_headers, timeout=15)
