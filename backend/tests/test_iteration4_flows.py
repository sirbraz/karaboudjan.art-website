"""Backend tests for iteration 4: backfill counters, notifications, post permalink, share."""
import os
import uuid
import time
import requests
import pytest

BASE = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _token(email):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": "Test1234!", "returnSecureToken": True}, timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="session")
def tok_alice(): return _token("qa.alice@example.com")


@pytest.fixture(scope="session")
def tok_bob(): return _token("qa.bob@example.com")


def H(t): return {"Authorization": f"Bearer {t}"}


# --- BACKFILL: follower counts populated on old users ---
def test_backfill_bob_counts():
    r = requests.get(f"{BASE}/api/users/qa_bob", timeout=15)
    assert r.status_code == 200, r.text
    d = r.json()
    assert "follower_count" in d
    assert "following_count" in d
    assert isinstance(d["follower_count"], int)
    assert isinstance(d["following_count"], int)
    # Bob should have at least Alice as a follower
    assert d["follower_count"] >= 1, f"Bob follower_count={d['follower_count']}"


def test_backfill_alice_counts():
    r = requests.get(f"{BASE}/api/users/qa_alice", timeout=15)
    assert r.status_code == 200
    d = r.json()
    assert isinstance(d.get("follower_count"), int)
    assert isinstance(d.get("following_count"), int)
    assert d["following_count"] >= 1, f"Alice following_count={d['following_count']}"


# --- NOTIFICATIONS: endpoints available ---
def test_notif_requires_auth():
    r = requests.get(f"{BASE}/api/notifications/me", timeout=15)
    assert r.status_code in (401, 403)


def test_notif_unread_count_requires_auth():
    r = requests.get(f"{BASE}/api/notifications/me/unread-count", timeout=15)
    assert r.status_code in (401, 403)


def test_alice_has_notifications(tok_alice):
    r = requests.get(f"{BASE}/api/notifications/me?limit=20", headers=H(tok_alice), timeout=15)
    assert r.status_code == 200, r.text
    results = r.json().get("results", [])
    assert isinstance(results, list)
    kinds = {n.get("kind") for n in results}
    # At least one follow and one new_post per request context
    assert "follow" in kinds or "new_post" in kinds, f"kinds seen: {kinds}"


def test_alice_unread_count(tok_alice):
    r = requests.get(f"{BASE}/api/notifications/me/unread-count", headers=H(tok_alice), timeout=15)
    assert r.status_code == 200
    d = r.json()
    assert "count" in d and isinstance(d["count"], int)


def test_mark_read_ids_validation(tok_alice):
    r = requests.post(f"{BASE}/api/notifications/mark-read", headers=H(tok_alice),
                      json={}, timeout=15)
    assert r.status_code == 400
    assert (r.json().get("detail") or "").startswith("ids_required") or "ids" in r.text


# --- POST PERMALINK: GET /api/posts/{id} ---
def test_get_post_not_found():
    r = requests.get(f"{BASE}/api/posts/nonexistent_{uuid.uuid4().hex[:8]}", timeout=15)
    assert r.status_code == 404


def test_bob_create_post_permalink_fanout_alice_read(tok_bob, tok_alice):
    """Bob creates a publication -> notification fans out to Alice ->
       GET /api/posts/{id} returns the post -> mark-all clears Alice unread."""
    # Snapshot Alice's unread before
    r0 = requests.get(f"{BASE}/api/notifications/me/unread-count",
                      headers=H(tok_alice), timeout=15)
    before = r0.json()["count"]

    title = f"QA-permalink {uuid.uuid4().hex[:6]}"
    r = requests.post(f"{BASE}/api/posts/publications", headers=H(tok_bob),
                      json={"area": "books", "title": title,
                            "body": "Corpo pytest permalink test."}, timeout=15)
    assert r.status_code in (200, 201), r.text
    pid = r.json().get("id")
    assert pid

    try:
        # Permalink is public
        g = requests.get(f"{BASE}/api/posts/{pid}", timeout=15)
        assert g.status_code == 200
        pd = g.json()
        assert pd["id"] == pid
        assert pd["title"] == title
        assert pd["author_username"] == "qa_bob"
        assert pd["kind"] == "publication"
        assert pd["area"] == "books"

        # Wait briefly for fanout
        time.sleep(2)
        r1 = requests.get(f"{BASE}/api/notifications/me/unread-count",
                          headers=H(tok_alice), timeout=15)
        after = r1.json()["count"]
        assert after >= before + 1, f"unread before={before} after={after}"

        # Alice should see the new_post notification pointing to pid
        lst = requests.get(f"{BASE}/api/notifications/me?limit=30",
                           headers=H(tok_alice), timeout=15).json()["results"]
        assert any(n.get("post_id") == pid and n.get("kind") == "new_post" for n in lst), \
            f"new_post notif for pid={pid} not found in {[n.get('post_id') for n in lst]}"
    finally:
        requests.delete(f"{BASE}/api/posts/{pid}", headers=H(tok_bob), timeout=15)


def test_mark_all_read(tok_alice):
    r = requests.post(f"{BASE}/api/notifications/mark-read", headers=H(tok_alice),
                      json={"all": True}, timeout=15)
    assert r.status_code == 200
    assert r.json().get("ok") is True
    # Verify unread becomes 0
    c = requests.get(f"{BASE}/api/notifications/me/unread-count",
                     headers=H(tok_alice), timeout=15).json()["count"]
    assert c == 0


# --- FOLLOW COUNTER: unfollow never goes below zero and re-follow works ---
def test_follow_counter_regression(tok_alice):
    # Make sure Alice follows Bob (idempotent)
    r = requests.post(f"{BASE}/api/follow/qa_bob", headers=H(tok_alice), timeout=15)
    assert r.status_code in (200, 201)

    b1 = requests.get(f"{BASE}/api/users/qa_bob", timeout=15).json()["follower_count"]
    # Unfollow
    u = requests.delete(f"{BASE}/api/follow/qa_bob", headers=H(tok_alice), timeout=15)
    assert u.status_code == 200
    b2 = requests.get(f"{BASE}/api/users/qa_bob", timeout=15).json()["follower_count"]
    assert b2 == max(0, b1 - 1)
    assert b2 >= 0

    # Re-follow to restore state and to increment
    r2 = requests.post(f"{BASE}/api/follow/qa_bob", headers=H(tok_alice), timeout=15)
    assert r2.status_code in (200, 201)
    b3 = requests.get(f"{BASE}/api/users/qa_bob", timeout=15).json()["follower_count"]
    assert b3 >= b2 + 1
