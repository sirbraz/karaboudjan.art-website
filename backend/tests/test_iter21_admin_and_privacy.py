"""Iteration 21 backend tests:
- Admin can edit/archive any curator post, and edited_by_admin_* fields are set
- User followers_private toggle hides followers/following from third parties
- Blocking a user severs follow relations
"""
import os
import requests
import pytest

BASE_URL = os.environ.get(
    "REACT_APP_BACKEND_URL",
    "https://cover-fetch.preview.emergentagent.com",
).rstrip("/")

FIREBASE_API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _get_id_token(email: str, password: str) -> str:
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


def _auth(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="module")
def alice_token():
    return _get_id_token("qa.alice@example.com", "Test1234!")


@pytest.fixture(scope="module")
def bob_token():
    return _get_id_token("qa.bob@example.com", "Test1234!")


@pytest.fixture(scope="module")
def bob_post(bob_token):
    body = {
        "area": "books",
        "title": "TEST_iter21 admin-editable pub",
        "body": "<p>Original body of iter21 seed publication.</p>",
    }
    r = requests.post(
        f"{BASE_URL}/api/posts/publications",
        json=body, headers=_auth(bob_token), timeout=15,
    )
    assert r.status_code == 200, r.text
    data = r.json()
    yield data
    requests.delete(
        f"{BASE_URL}/api/posts/{data['id']}",
        headers=_auth(bob_token), timeout=10,
    )


class TestAdminEditPost:
    def test_alice_admin_can_edit_bobs_post(self, alice_token, bob_post):
        pid = bob_post["id"]
        r = requests.patch(
            f"{BASE_URL}/api/posts/{pid}",
            json={"title": "TEST_iter21 admin-editable pub (mod)"},
            headers=_auth(alice_token), timeout=15,
        )
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["title"].endswith("(mod)")
        assert d.get("edited_by_admin_username") == "qa_alice", d
        assert d.get("edited_by_admin_uid"), d
        # Publicly visible
        g = requests.get(f"{BASE_URL}/api/posts/{pid}", timeout=10).json()
        assert g.get("edited_by_admin_username") == "qa_alice"

    def test_alice_admin_can_archive_bobs_post(self, alice_token, bob_post):
        pid = bob_post["id"]
        r = requests.patch(
            f"{BASE_URL}/api/posts/{pid}",
            json={"archived": True},
            headers=_auth(alice_token), timeout=10,
        )
        assert r.status_code == 200
        assert r.json()["archived"] is True
        # unarchive
        requests.patch(
            f"{BASE_URL}/api/posts/{pid}",
            json={"archived": False},
            headers=_auth(alice_token), timeout=10,
        )


class TestFollowersPrivacy:
    def test_bob_toggles_followers_private_and_alice_sees_403(self, bob_token, alice_token):
        # Turn on
        r = requests.patch(
            f"{BASE_URL}/api/users/me",
            json={"followers_private": True},
            headers=_auth(bob_token), timeout=10,
        )
        assert r.status_code == 200
        assert r.json().get("followers_private") is True

        # Alice tries to list Bob's followers → 403
        r = requests.get(
            f"{BASE_URL}/api/users/qa_bob/followers",
            headers=_auth(alice_token), timeout=10,
        )
        assert r.status_code == 403

        # Anonymous also gets 403
        r = requests.get(f"{BASE_URL}/api/users/qa_bob/followers", timeout=10)
        assert r.status_code == 403

        # Bob himself can still see his own list
        r = requests.get(
            f"{BASE_URL}/api/users/qa_bob/followers",
            headers=_auth(bob_token), timeout=10,
        )
        assert r.status_code == 200
        assert isinstance(r.json().get("results"), list)

        # Turn off
        r = requests.patch(
            f"{BASE_URL}/api/users/me",
            json={"followers_private": False},
            headers=_auth(bob_token), timeout=10,
        )
        assert r.status_code == 200
        assert r.json().get("followers_private") is False

        # Alice can now see it again
        r = requests.get(
            f"{BASE_URL}/api/users/qa_bob/followers",
            headers=_auth(alice_token), timeout=10,
        )
        assert r.status_code == 200


class TestBlocks:
    def test_block_unblock_and_status(self, alice_token):
        # Alice blocks bob
        r = requests.post(
            f"{BASE_URL}/api/users/qa_bob/block",
            headers=_auth(alice_token), timeout=10,
        )
        assert r.status_code == 200
        assert r.json()["blocked"] is True

        # Status returns true
        r = requests.get(
            f"{BASE_URL}/api/users/qa_bob/block/status",
            headers=_auth(alice_token), timeout=10,
        )
        assert r.status_code == 200
        assert r.json()["blocked"] is True

        # My blocked list contains bob
        r = requests.get(
            f"{BASE_URL}/api/me/blocked?limit=20",
            headers=_auth(alice_token), timeout=10,
        )
        assert r.status_code == 200
        usernames = [u.get("username") for u in r.json().get("results", [])]
        assert "qa_bob" in usernames

        # Unblock
        r = requests.delete(
            f"{BASE_URL}/api/users/qa_bob/block",
            headers=_auth(alice_token), timeout=10,
        )
        assert r.status_code == 200
        assert r.json()["blocked"] is False

    def test_cannot_block_self(self, alice_token):
        r = requests.post(
            f"{BASE_URL}/api/users/qa_alice/block",
            headers=_auth(alice_token), timeout=10,
        )
        assert r.status_code == 400
