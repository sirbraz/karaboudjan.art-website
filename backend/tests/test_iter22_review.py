"""Iteration 22 additional review verifications:
- GET /api/me/blocked returns 200 (no 500 after index fix)
- Anonymous access to followers when followers_private=false returns 200
- edited_by_admin_uid + username present on GET /api/posts/{id}
- Cannot block self returns 400 with cannot_block_self reason
"""
import os
import requests
import pytest

BASE_URL = os.environ.get(
    "REACT_APP_BACKEND_URL",
    "https://cover-fetch.preview.emergentagent.com",
).rstrip("/")
FIREBASE_API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _tok(email, password="Test1234!"):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True}, timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


def _h(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="module")
def alice():
    return _tok("qa.alice@example.com")


@pytest.fixture(scope="module")
def bob():
    return _tok("qa.bob@example.com")


def test_me_blocked_no_500(alice):
    r = requests.get(f"{BASE_URL}/api/me/blocked?limit=20", headers=_h(alice), timeout=15)
    assert r.status_code == 200, r.text
    j = r.json()
    assert "results" in j
    assert isinstance(j["results"], list)


def test_anonymous_followers_public(bob):
    # ensure public
    requests.patch(f"{BASE_URL}/api/users/me", json={"followers_private": False},
                   headers=_h(bob), timeout=10)
    r = requests.get(f"{BASE_URL}/api/users/qa_bob/followers", timeout=10)
    assert r.status_code == 200, r.text
    assert "results" in r.json()


def test_followers_private_toggle_roundtrip(bob):
    r = requests.patch(f"{BASE_URL}/api/users/me", json={"followers_private": True},
                      headers=_h(bob), timeout=10)
    assert r.status_code == 200
    assert r.json().get("followers_private") is True
    r = requests.patch(f"{BASE_URL}/api/users/me", json={"followers_private": False},
                      headers=_h(bob), timeout=10)
    assert r.status_code == 200
    assert r.json().get("followers_private") is False


def test_cannot_block_self_400(alice):
    r = requests.post(f"{BASE_URL}/api/users/qa_alice/block", headers=_h(alice), timeout=10)
    assert r.status_code == 400
    # Response should mention cannot_block_self
    try:
        detail = r.json().get("detail", "")
    except Exception:
        detail = r.text
    assert "cannot_block_self" in str(detail).lower() or "self" in str(detail).lower()


def test_admin_edit_marks_edited_by_admin_on_get(alice, bob):
    # Create post as bob
    r = requests.post(f"{BASE_URL}/api/posts/publications", headers=_h(bob),
                     json={"area": "books", "title": "TEST_iter22 review post",
                           "body": "<p>Original</p>"}, timeout=15)
    assert r.status_code == 200
    pid = r.json()["id"]
    try:
        # alice edits
        r = requests.patch(f"{BASE_URL}/api/posts/{pid}", headers=_h(alice),
                          json={"title": "TEST_iter22 review post (mod)"}, timeout=15)
        assert r.status_code == 200
        # Public GET has the admin fields
        g = requests.get(f"{BASE_URL}/api/posts/{pid}", timeout=10).json()
        assert g.get("edited_by_admin_username") == "qa_alice"
        assert g.get("edited_by_admin_uid")
    finally:
        requests.delete(f"{BASE_URL}/api/posts/{pid}", headers=_h(bob), timeout=10)


def test_find_bob_post_id_for_frontend(bob):
    """Emit bob's first publication id so frontend tests can reference it."""
    r = requests.get(f"{BASE_URL}/api/posts?author_username=qa_bob&kind=publication&limit=5",
                    timeout=10)
    assert r.status_code == 200
    results = r.json().get("results", [])
    assert isinstance(results, list)
    if results:
        print("BOB_POST_ID=", results[0].get("id"))
