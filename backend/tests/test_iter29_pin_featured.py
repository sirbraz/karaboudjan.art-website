"""Iter29 — pin_as_featured collection toggle + featured curator uses pinned."""
import os
from pathlib import Path
import requests
import pytest

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _login(email, password):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def alice_token():
    return _login("qa.alice@example.com", "Test1234!")


@pytest.fixture(scope="module")
def bob_token():
    return _login("qa.bob@example.com", "Test1234!")


class TestPinAsFeatured:
    def test_pin_and_unpin_roundtrip(self, alice_token):
        # Grab any of Alice's collections
        r = requests.get(f"{BASE_URL}/api/collections/me", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        assert r.status_code == 200, r.text
        cols = r.json().get("results", [])
        if not cols:
            pytest.skip("Alice has no collections seeded")
        col_id = cols[0]["id"]

        # POST /pin
        r = requests.post(f"{BASE_URL}/api/collections/{col_id}/pin", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        assert r.status_code == 200, r.text
        assert r.json().get("pinned_as_featured") is True

        # GET /collections/{id} reflects the pin
        r = requests.get(f"{BASE_URL}/api/collections/{col_id}", timeout=15)
        assert r.status_code == 200, r.text
        assert r.json().get("collection", {}).get("pinned_as_featured") is True

        # DELETE /pin
        r = requests.delete(f"{BASE_URL}/api/collections/{col_id}/pin", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        assert r.status_code == 200, r.text
        assert r.json().get("pinned_as_featured") is False

    def test_pin_requires_owner(self, alice_token, bob_token):
        # Alice picks a collection
        r = requests.get(f"{BASE_URL}/api/collections/me", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        assert r.status_code == 200
        cols = r.json().get("results", [])
        if not cols:
            pytest.skip("Alice has no collections seeded")
        col_id = cols[0]["id"]

        # Bob tries to pin Alice's collection → 403
        r = requests.post(f"{BASE_URL}/api/collections/{col_id}/pin", headers={"Authorization": f"Bearer {bob_token}"}, timeout=15)
        assert r.status_code == 403, r.text

    def test_pin_requires_auth(self, alice_token):
        r = requests.get(f"{BASE_URL}/api/collections/me", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        cols = r.json().get("results", [])
        if not cols:
            pytest.skip("Alice has no collections seeded")
        col_id = cols[0]["id"]
        r = requests.post(f"{BASE_URL}/api/collections/{col_id}/pin", timeout=15)
        assert r.status_code in (401, 403)

    def test_pin_unknown_collection_404(self, alice_token):
        r = requests.post(
            f"{BASE_URL}/api/collections/nonexistent_id_xxxxx/pin",
            headers={"Authorization": f"Bearer {alice_token}"},
            timeout=15,
        )
        assert r.status_code == 404


class TestFeaturedCuratorRespectsPin:
    def test_featured_returns_pinned_collection(self, bob_token):
        # Ensure the curators cache is stale so we rebuild
        try:
            import sys
            sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
            from auth_firebase import fs
            fs.collection("system").document("curators_cache").delete()
        except Exception:
            pass

        # Bob is a curator. Fetch his collections
        r = requests.get(f"{BASE_URL}/api/collections/me", headers={"Authorization": f"Bearer {bob_token}"}, timeout=15)
        assert r.status_code == 200
        cols = r.json().get("results", [])
        if not cols or not any(int(c.get("item_count") or 0) > 0 for c in cols):
            pytest.skip("Bob has no non-empty collections")
        col = next(c for c in cols if int(c.get("item_count") or 0) > 0)
        col_id = col["id"]

        # Pin it
        r = requests.post(f"{BASE_URL}/api/collections/{col_id}/pin", headers={"Authorization": f"Bearer {bob_token}"}, timeout=15)
        assert r.status_code == 200
        assert r.json().get("pinned_as_featured") is True

        # /curators/featured returns Bob's entry with top_collection == the pinned one
        r = requests.get(f"{BASE_URL}/api/curators/featured?limit=20", timeout=30)
        assert r.status_code == 200
        entry = next((e for e in r.json().get("results", []) if (e.get("curator") or {}).get("username") == "qa_bob"), None)
        assert entry is not None, "Bob missing from featured"
        top = entry.get("top_collection") or {}
        assert top.get("id") == col_id, f"pinned collection not surfaced: expected {col_id}, got {top.get('id')}"

        # Un-pin so we leave data clean
        requests.delete(f"{BASE_URL}/api/collections/{col_id}/pin", headers={"Authorization": f"Bearer {bob_token}"}, timeout=15)
