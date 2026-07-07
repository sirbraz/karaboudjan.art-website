"""Iter31 — Private collections + Emoji reactions on comments."""
import os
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


class TestPrivateCollections:
    def test_create_private_collection_and_only_owner_sees_it(self, alice_token, bob_token):
        # Alice creates a private collection
        r = requests.post(
            f"{BASE_URL}/api/collections",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"name": "Iter31 private test", "description": "priv", "dominant_area": "books", "is_private": True},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        col = r.json()
        assert col["is_private"] is True
        col_id = col["id"]
        try:
            # Owner (Alice) CAN fetch her own private collection
            r = requests.get(f"{BASE_URL}/api/collections/{col_id}", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
            assert r.status_code == 200
            assert r.json()["collection"]["is_private"] is True
            # Anonymous → 404
            r = requests.get(f"{BASE_URL}/api/collections/{col_id}", timeout=15)
            assert r.status_code == 404, r.text
            # Bob (not owner) → 404
            r = requests.get(f"{BASE_URL}/api/collections/{col_id}", headers={"Authorization": f"Bearer {bob_token}"}, timeout=15)
            assert r.status_code == 404, r.text
        finally:
            requests.delete(f"{BASE_URL}/api/collections/{col_id}", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)

    def test_toggle_private_via_patch(self, alice_token):
        r = requests.post(
            f"{BASE_URL}/api/collections",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"name": "Iter31 patch test", "dominant_area": "books"},
            timeout=15,
        )
        col = r.json()
        col_id = col["id"]
        assert col["is_private"] is False
        try:
            # Set private via PATCH
            r = requests.patch(
                f"{BASE_URL}/api/collections/{col_id}",
                headers={"Authorization": f"Bearer {alice_token}"},
                json={"is_private": True},
                timeout=15,
            )
            assert r.status_code == 200
            assert r.json()["is_private"] is True
            # Unset via PATCH
            r = requests.patch(
                f"{BASE_URL}/api/collections/{col_id}",
                headers={"Authorization": f"Bearer {alice_token}"},
                json={"is_private": False},
                timeout=15,
            )
            assert r.json()["is_private"] is False
        finally:
            requests.delete(f"{BASE_URL}/api/collections/{col_id}", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)

    def test_private_collections_hidden_from_popular(self, alice_token):
        # Just verify the endpoint returns non-private only. Cheap smoke check.
        r = requests.get(f"{BASE_URL}/api/collections/popular?limit=50", timeout=15)
        assert r.status_code == 200
        for entry in r.json().get("results", []):
            assert entry["collection"]["is_private"] is False, f"Private collection leaked: {entry['collection']['id']}"


class TestCommentReactions:
    def test_react_roundtrip(self, alice_token):
        # Create a test comment on the Lilly Bell post
        POST_ID = "d6f94d3e7e4946cdb43cf792a4334bd4"
        r = requests.post(
            f"{BASE_URL}/api/posts/{POST_ID}/comments",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"body": "iter31 reaction test comment"},
            timeout=15,
        )
        assert r.status_code == 200
        cid = r.json()["id"]
        try:
            # React ❤️
            r = requests.post(
                f"{BASE_URL}/api/comments/{cid}/reactions",
                headers={"Authorization": f"Bearer {alice_token}"},
                json={"emoji": "❤️"},
                timeout=15,
            )
            assert r.status_code == 200, r.text
            data = r.json()
            assert data["reactions"]["❤️"] == 1
            assert "❤️" in data["my_reactions"]

            # Idempotent — same POST returns same shape
            r = requests.post(
                f"{BASE_URL}/api/comments/{cid}/reactions",
                headers={"Authorization": f"Bearer {alice_token}"},
                json={"emoji": "❤️"},
                timeout=15,
            )
            assert r.json()["reactions"]["❤️"] == 1

            # Add 👏
            r = requests.post(
                f"{BASE_URL}/api/comments/{cid}/reactions",
                headers={"Authorization": f"Bearer {alice_token}"},
                json={"emoji": "👏"},
                timeout=15,
            )
            data = r.json()
            assert data["reactions"]["❤️"] == 1
            assert data["reactions"]["👏"] == 1
            assert set(data["my_reactions"]) == {"❤️", "👏"}

            # Batch /reactions/me
            r = requests.get(
                f"{BASE_URL}/api/posts/{POST_ID}/comments/reactions/me",
                headers={"Authorization": f"Bearer {alice_token}"},
                timeout=15,
            )
            assert r.status_code == 200
            assert cid in r.json()["results"]

            # Remove ❤️
            r = requests.delete(
                f"{BASE_URL}/api/comments/{cid}/reactions",
                headers={"Authorization": f"Bearer {alice_token}"},
                params={"emoji": "❤️"},
                timeout=15,
            )
            data = r.json()
            assert "❤️" not in data["reactions"]
            assert "❤️" not in data["my_reactions"]
        finally:
            requests.delete(f"{BASE_URL}/api/comments/{cid}", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)

    def test_invalid_emoji_rejected(self, alice_token):
        POST_ID = "d6f94d3e7e4946cdb43cf792a4334bd4"
        r = requests.post(
            f"{BASE_URL}/api/posts/{POST_ID}/comments",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"body": "iter31 invalid emoji test"},
            timeout=15,
        )
        cid = r.json()["id"]
        try:
            r = requests.post(
                f"{BASE_URL}/api/comments/{cid}/reactions",
                headers={"Authorization": f"Bearer {alice_token}"},
                json={"emoji": "💩"},
                timeout=15,
            )
            assert r.status_code == 400
            assert r.json()["detail"] == "emoji_not_allowed"
        finally:
            requests.delete(f"{BASE_URL}/api/comments/{cid}", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)

    def test_react_requires_auth(self):
        # Unauthenticated POST → 401/403
        r = requests.post(
            f"{BASE_URL}/api/comments/nonexistent/reactions",
            json={"emoji": "❤️"},
            timeout=15,
        )
        assert r.status_code in (401, 403)
