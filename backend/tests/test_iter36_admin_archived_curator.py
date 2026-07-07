"""Iter36 — Admin can view archived posts of official curators.

Rule: GET /api/posts/{id} for an archived post returns:
  - 200 to the author (unchanged)
  - 200 to an admin caller IF the post's author has curator=True
  - 404 to everyone else (unchanged)

Fixtures rely on the live Firestore seed created by earlier iterations
(qa_alice is admin, qa_bob is curator with archived posts).
"""
import os
import httpx
import pytest

BASE_URL = os.environ["REACT_APP_BACKEND_URL"].rstrip("/")
FB_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _login(email: str, password: str) -> str:
    r = httpx.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FB_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def admin_token():
    return _login("qa.alice@example.com", "Test1234!")


@pytest.fixture(scope="module")
def curator_token():
    return _login("qa.bob@example.com", "Test1234!")


@pytest.fixture(scope="module")
def curator_archived_post_id(curator_token):
    """Create a fresh publication as qa_bob then archive it. Yields the id."""
    hdr = {"Authorization": f"Bearer {curator_token}"}
    r = httpx.post(
        f"{BASE_URL}/api/posts/publications",
        headers=hdr,
        json={
            "kind": "publication",
            "area": "books",
            "title": "Iter36 admin-visibility test post",
            "body": "<p>Test body</p>",
            "blurb": "",
        },
        timeout=20,
    )
    r.raise_for_status()
    pid = r.json()["id"]
    # Archive it
    r2 = httpx.patch(
        f"{BASE_URL}/api/posts/{pid}",
        headers=hdr,
        json={"archived": True},
        timeout=15,
    )
    r2.raise_for_status()
    yield pid
    # Cleanup: unarchive then delete
    try:
        httpx.patch(f"{BASE_URL}/api/posts/{pid}", headers=hdr, json={"archived": False}, timeout=10)
        httpx.delete(f"{BASE_URL}/api/posts/{pid}", headers=hdr, timeout=10)
    except Exception:
        pass


class TestArchivedPostVisibility:
    def test_anon_gets_404(self, curator_archived_post_id):
        r = httpx.get(f"{BASE_URL}/api/posts/{curator_archived_post_id}", timeout=15)
        assert r.status_code == 404

    def test_author_gets_200(self, curator_archived_post_id, curator_token):
        r = httpx.get(
            f"{BASE_URL}/api/posts/{curator_archived_post_id}",
            headers={"Authorization": f"Bearer {curator_token}"},
            timeout=15,
        )
        assert r.status_code == 200
        assert r.json()["archived"] is True

    def test_admin_gets_200_for_curator_post(self, curator_archived_post_id, admin_token):
        r = httpx.get(
            f"{BASE_URL}/api/posts/{curator_archived_post_id}",
            headers={"Authorization": f"Bearer {admin_token}"},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["archived"] is True
        assert body["author_username"] == "qa_bob"
        assert body["author_is_curator"] is True
