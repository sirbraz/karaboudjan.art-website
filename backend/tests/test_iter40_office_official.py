"""
Iteration 40 — Escrivaninha is open to everyone; is_official flag guarded by
curator_areas / admin; notifications 7-day rolling window.
"""
import os
import time
import requests
import pytest

BASE = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _get_token(email, password="Test1234!"):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def bob_token():
    return _get_token("qa.bob@example.com")


@pytest.fixture(scope="module")
def alice_token():
    return _get_token("qa.alice@example.com")


def _auth(token):
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def _me(token):
    r = requests.get(f"{BASE}/api/users/me", headers=_auth(token), timeout=15)
    r.raise_for_status()
    return r.json()


# ---- Profiles ----
def test_bob_profile_has_curator_areas(bob_token):
    me = _me(bob_token)
    print("BOB:", me.get("username"), "is_curator=", me.get("is_curator"),
          "is_admin=", me.get("is_admin"), "areas=", me.get("curator_areas"))
    # We assert only shape, since fixture may vary; report actual state.
    assert "curator_areas" in me


def test_alice_profile(alice_token):
    me = _me(alice_token)
    print("ALICE:", me.get("username"), "is_curator=", me.get("is_curator"),
          "is_admin=", me.get("is_admin"), "areas=", me.get("curator_areas"))


# ---- Publications: is_official coercion ----
def _publish(token, area, title_suffix="", is_official=False):
    body = {
        "area": area,
        "title": f"TEST_iter40 {area} {title_suffix} {int(time.time())}",
        "body": "Lorem ipsum dolor sit amet, this is a QA post used to test the is_official flag on Escrivaninha.",
        "is_official": is_official,
    }
    r = requests.post(f"{BASE}/api/posts/publications", json=body, headers=_auth(token), timeout=20)
    return r


def test_bob_publish_books_official_true(bob_token):
    me = _me(bob_token)
    areas = me.get("curator_areas") or []
    if "books" not in areas and not me.get("is_admin"):
        pytest.skip(f"Bob has no curator_areas containing books; got {areas}")
    r = _publish(bob_token, "books", "official", is_official=True)
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["is_official"] is True, f"expected True, got {data}"
    assert data["area"] == "books"


def test_bob_publish_people_official_coerced_false(bob_token):
    me = _me(bob_token)
    if me.get("is_admin"):
        pytest.skip("Bob is admin — would be allowed everywhere")
    if "people" in (me.get("curator_areas") or []):
        pytest.skip("Bob is curator of people — cannot test coercion")
    r = _publish(bob_token, "people", "coerce", is_official=True)
    assert r.status_code == 200, r.text
    data = r.json()
    # Silent coercion: post is accepted but is_official=False
    assert data["is_official"] is False, f"expected silent coercion False, got {data}"


def test_alice_admin_can_official_anywhere(alice_token):
    me = _me(alice_token)
    if not me.get("is_admin"):
        pytest.skip(f"Alice not admin: {me}")
    r = _publish(alice_token, "books", "admin", is_official=True)
    assert r.status_code == 200, r.text
    assert r.json()["is_official"] is True


def test_non_curator_publish_regular_works(bob_token):
    # Any logged-in user must be able to publish (Escrivaninha open to all)
    r = _publish(bob_token, "people", "regular", is_official=False)
    assert r.status_code == 200, r.text
    assert r.json()["is_official"] is False


# ---- Notifications 7-day filter ----
def test_notifications_me_ok(bob_token):
    r = requests.get(f"{BASE}/api/notifications/me", headers=_auth(bob_token), timeout=15)
    assert r.status_code == 200
    data = r.json()
    assert "results" in data
    # All returned items must be within 7 days
    from datetime import datetime, timezone, timedelta
    cutoff = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
    for item in data["results"]:
        assert (item.get("created_at") or "") >= cutoff, f"stale notif leaked: {item}"


def test_notifications_unread_count(bob_token):
    r = requests.get(f"{BASE}/api/notifications/me/unread-count", headers=_auth(bob_token), timeout=15)
    assert r.status_code == 200
    assert isinstance(r.json().get("count"), int)


# ---- Post GET returns is_official ----
def test_get_post_returns_is_official(bob_token):
    r = _publish(bob_token, "people", "getcheck", is_official=False)
    pid = r.json()["id"]
    r2 = requests.get(f"{BASE}/api/posts/{pid}", timeout=15)
    assert r2.status_code == 200
    assert "is_official" in r2.json()
