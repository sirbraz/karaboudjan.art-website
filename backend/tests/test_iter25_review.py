"""Iteration 25 review tests.

Covers:
- Block semantics: blocker sees shell (200 + is_blocked_by_me=true); blocked user sees 404.
- Voting: up/down/remove, own-post 400, GET returns caller's state.
- LGPD deletion flow with export-during-deletion.
- /api/exports invalid-token safety (regression from iter24).
"""
from __future__ import annotations
import os
import re
import time
import pytest
import requests

BASE_URL = (os.environ.get("REACT_APP_BACKEND_URL")
            or "https://cover-fetch.preview.emergentagent.com").rstrip("/")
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


# ---- Block semantics -----------------------------------------------------
def test_block_semantics_directional(alice, bob):
    # Ensure clean state first
    requests.delete(f"{BASE_URL}/api/users/qa_bob/block", headers=_h(alice), timeout=10)
    try:
        # Alice blocks Bob
        r = requests.post(f"{BASE_URL}/api/users/qa_bob/block", headers=_h(alice), timeout=10)
        assert r.status_code == 200, r.text
        assert r.json().get("blocked") is True

        # Alice (blocker) viewing Bob: 200 with is_blocked_by_me=true
        r_a = requests.get(f"{BASE_URL}/api/users/qa_bob", headers=_h(alice), timeout=10)
        assert r_a.status_code == 200, r_a.text
        ja = r_a.json()
        assert ja.get("is_blocked_by_me") is True, ja
        assert ja.get("username") == "qa_bob"

        # Bob (blocked) viewing Alice: 404
        r_b = requests.get(f"{BASE_URL}/api/users/qa_alice", headers=_h(bob), timeout=10)
        assert r_b.status_code == 404, f"Expected 404, got {r_b.status_code}: {r_b.text}"
    finally:
        # Cleanup
        requests.delete(f"{BASE_URL}/api/users/qa_bob/block", headers=_h(alice), timeout=10)


# ---- Votes ----------------------------------------------------------------
BUBBLES_POST_ID = "d6f94d3e7e4946cdb43cf792a4334bd4"


def test_vote_up_down_remove_and_own_post(alice, bob):
    pid = BUBBLES_POST_ID
    # Start from clean state
    requests.post(f"{BASE_URL}/api/posts/{pid}/vote", headers=_h(alice), json={"value": 0}, timeout=10)

    # Upvote as alice
    r = requests.post(f"{BASE_URL}/api/posts/{pid}/vote", headers=_h(alice), json={"value": 1}, timeout=10)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["my_vote"] == 1
    assert j["vote_up_count"] >= 1
    assert j["vote_score"] >= 1 - j.get("vote_down_count", 0)  # score reflects up - down

    baseline_up = j["vote_up_count"]
    baseline_down = j["vote_down_count"]

    # Flip to downvote
    r = requests.post(f"{BASE_URL}/api/posts/{pid}/vote", headers=_h(alice), json={"value": -1}, timeout=10)
    assert r.status_code == 200, r.text
    j2 = r.json()
    assert j2["my_vote"] == -1
    assert j2["vote_up_count"] == baseline_up - 1
    assert j2["vote_down_count"] == baseline_down + 1

    # GET returns caller state
    r = requests.get(f"{BASE_URL}/api/posts/{pid}/vote", headers=_h(alice), timeout=10)
    assert r.status_code == 200
    assert r.json()["my_vote"] == -1

    # Remove
    r = requests.post(f"{BASE_URL}/api/posts/{pid}/vote", headers=_h(alice), json={"value": 0}, timeout=10)
    assert r.status_code == 200
    assert r.json()["my_vote"] == 0

    # Bob can also try voting — that's fine (Bob is not the author, Bubbles is)
    # Try to find a post authored by Bob to test own-vote rejection
    # Query his posts via curators or wall endpoint — simpler: try Bubbles post as author is not Bob so we need Bob's own post.
    # Instead just verify anyone voting their own returns 400 by finding one.
    r_bob_posts = requests.get(f"{BASE_URL}/api/wall/qa_bob?limit=1", timeout=10)
    if r_bob_posts.status_code == 200:
        posts = r_bob_posts.json().get("results") or r_bob_posts.json().get("posts") or []
        if posts:
            bob_pid = posts[0].get("id") or posts[0].get("post_id") or posts[0].get("uid")
            if bob_pid:
                rr = requests.post(f"{BASE_URL}/api/posts/{bob_pid}/vote", headers=_h(bob), json={"value": 1}, timeout=10)
                assert rr.status_code == 400, f"Expected 400 for own-vote, got {rr.status_code}: {rr.text}"
                assert "cannot_vote_own_post" in rr.text


# ---- LGPD deletion cycle w/ export -----------------------------------------
def test_deletion_cycle_with_export(bob):
    # Start soft delete
    r = requests.post(f"{BASE_URL}/api/me/delete", headers=_h(bob), timeout=25)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j.get("pending_deletion") is True
    assert j.get("grace_days") == 7
    assert "export_url" in j and "export-during-deletion.html" in j["export_url"]
    assert "restore_url" in j
    m = re.search(r"[?&]t=([^&#]+)", j["restore_url"])
    assert m
    token = m.group(1)

    try:
        # Trigger export via anonymous token endpoint
        er = requests.post(f"{BASE_URL}/api/account/export-during-deletion/{token}", timeout=15)
        assert er.status_code == 200, er.text
        ej = er.json()
        assert ej.get("ok") is True
        assert ej.get("status") == "processing"
        job_id = ej.get("job_id")
        assert job_id

        # Poll status
        deadline = time.time() + 20
        status = None
        while time.time() < deadline:
            s = requests.get(f"{BASE_URL}/api/account/export-during-deletion/{token}/status/{job_id}", timeout=10)
            assert s.status_code == 200, s.text
            status = s.json().get("status")
            if status == "done":
                break
            if status == "failed":
                pytest.fail(f"Export failed: {s.text}")
            time.sleep(1)
        assert status == "done", f"Never reached done; last={status}"
    finally:
        # Restore
        rr = requests.post(f"{BASE_URL}/api/account/restore/{token}", timeout=15)
        assert rr.status_code == 200, rr.text
        assert rr.json().get("restored") is True


# ---- Regression: some iter24 tests still pass -----------------------------
def test_export_invalid_token_regression():
    r = requests.get(f"{BASE_URL}/api/exports/short.zip", timeout=10)
    assert r.status_code in (400, 404)
    r2 = requests.get(f"{BASE_URL}/api/exports/thisisdefinitelyaverylonginvalidtoken1234567.zip", timeout=10)
    assert r2.status_code in (400, 404)
    assert r2.status_code != 500
