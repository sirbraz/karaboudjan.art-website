"""Iter33 — Admin fiscalization + soft-delete + edit area/cover."""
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


class TestAdminFiscalization:
    def test_admin_can_list_all_curator_posts(self, alice_token):
        r = requests.get(f"{BASE_URL}/api/admin/posts/all?limit=20", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        assert r.status_code == 200, r.text
        data = r.json()
        assert "results" in data
        # Verify all results are curator posts
        for p in data["results"]:
            assert p.get("author_is_curator") is True, f"non-curator post leaked: {p['id']}"

    def test_non_admin_forbidden(self, bob_token):
        r = requests.get(f"{BASE_URL}/api/admin/posts/all", headers={"Authorization": f"Bearer {bob_token}"}, timeout=15)
        assert r.status_code == 403

    def test_state_filter(self, alice_token):
        for state in ("published", "archived", "pending_delete"):
            r = requests.get(f"{BASE_URL}/api/admin/posts/all?state={state}&limit=5", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
            assert r.status_code == 200


class TestSoftDeleteRoundtrip:
    def test_curator_delete_is_soft(self, bob_token, alice_token):
        r = requests.post(
            f"{BASE_URL}/api/posts/publications",
            headers={"Authorization": f"Bearer {bob_token}"},
            json={"area": "books", "title": "iter33 soft-del test", "blurb": "delete me", "body": "corpo do teste iter33 suficientemente longo para passar min_length"},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        pid = r.json()["id"]
        # Bob deletes
        r = requests.delete(f"{BASE_URL}/api/posts/{pid}", headers={"Authorization": f"Bearer {bob_token}"}, timeout=15)
        assert r.status_code == 200
        body = r.json()
        assert body.get("soft_deleted") is True
        assert body.get("grace_days") == 7

        # Alice sees it in pending_delete
        r = requests.get(f"{BASE_URL}/api/admin/posts/all?state=pending_delete&limit=50", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        assert r.status_code == 200
        assert any(p["id"] == pid for p in r.json()["results"]), "post not in trash"

        # Restore
        r = requests.post(f"{BASE_URL}/api/admin/posts/{pid}/restore", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        assert r.status_code == 200

        # No longer in trash
        r = requests.get(f"{BASE_URL}/api/admin/posts/all?state=pending_delete&limit=50", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        assert all(p["id"] != pid for p in r.json()["results"])

        # Cleanup: hard purge
        r = requests.post(f"{BASE_URL}/api/admin/posts/{pid}/purge", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        assert r.status_code == 200


class TestEditAreaAndCover:
    def test_patch_area_succeeds(self, alice_token):
        # Alice as admin edits Bubbles' Lilly Bell area
        POST_ID = "d6f94d3e7e4946cdb43cf792a4334bd4"
        # Get original area
        r = requests.get(f"{BASE_URL}/api/posts/{POST_ID}", timeout=15)
        original = r.json().get("area")

        target = "people" if original != "people" else "series"
        r = requests.patch(
            f"{BASE_URL}/api/posts/{POST_ID}",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"area": target},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        assert r.json()["area"] == target
        # Restore
        requests.patch(
            f"{BASE_URL}/api/posts/{POST_ID}",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"area": original},
            timeout=15,
        )

    def test_patch_area_invalid_rejected(self, alice_token):
        POST_ID = "d6f94d3e7e4946cdb43cf792a4334bd4"
        r = requests.patch(
            f"{BASE_URL}/api/posts/{POST_ID}",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"area": "invalid"},
            timeout=15,
        )
        assert r.status_code == 422
