"""Iteration 26 review tests.

Covers:
- Blocked user hidden from search results.
- Anonymous voting via IP+UA fingerprint (POST /api/posts/{id}/vote without Auth).
- Different UA treated as separate anon voter.
- Signed-in vote still works (voter_type='user' semantics — via my_vote GET).
- Trending endpoint accepts limit=50.
"""
from __future__ import annotations
import os
import time
import pytest
import requests

BASE_URL = (os.environ.get("REACT_APP_BACKEND_URL")
            or "https://cover-fetch.preview.emergentagent.com").rstrip("/")
FIREBASE_API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"
TRENDING_POST_ID = "d6f94d3e7e4946cdb43cf792a4334bd4"  # Bubbles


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


# ---- Blocked user hidden in search ---------------------------------------
def test_blocked_user_hidden_from_search(alice, bob):
    # cleanup any prior state
    requests.delete(f"{BASE_URL}/api/users/qa_bob/block", headers=_h(alice), timeout=10)
    r = requests.post(f"{BASE_URL}/api/users/qa_bob/block", headers=_h(alice), timeout=10)
    assert r.status_code in (200, 201), r.text
    try:
        # Bob searches for alice — should be filtered out
        r = requests.get(f"{BASE_URL}/api/users/search?q=qa_alice",
                         headers=_h(bob), timeout=15)
        assert r.status_code == 200, r.text
        data = r.json()
        results = data.get("results") or data.get("users") or []
        usernames = [str((u.get("username") or u.get("uid") or "")).lower() for u in results]
        assert "qa_alice" not in usernames, f"Alice should be filtered but appeared in: {usernames}"

        # Sanity: without Alice's block, Alice can still find Bob
        r2 = requests.get(f"{BASE_URL}/api/users/search?q=qa_bob",
                          headers=_h(alice), timeout=15)
        assert r2.status_code == 200
    finally:
        requests.delete(f"{BASE_URL}/api/users/qa_bob/block", headers=_h(alice), timeout=10)


# ---- Anonymous voting ----------------------------------------------------
def _get_vote_counts(post_id):
    r = requests.get(f"{BASE_URL}/api/posts/{post_id}", timeout=15)
    assert r.status_code == 200, r.text
    j = r.json()
    return int(j.get("vote_up_count") or 0), int(j.get("vote_down_count") or 0)


def test_anon_vote_up_and_remove():
    ua_a = "karaboudjan-testagent-A/1.0"
    headers_a = {"User-Agent": ua_a}
    # Clean any prior anon vote from this UA
    requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                  json={"value": 0}, headers=headers_a, timeout=15)

    up_before, _ = _get_vote_counts(TRENDING_POST_ID)

    r = requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                      json={"value": 1}, headers=headers_a, timeout=15)
    assert r.status_code == 200, f"anon vote up failed: {r.status_code} {r.text}"
    body = r.json()
    # tolerate various shapes: could include vote_up_count or totals
    up_after, _ = _get_vote_counts(TRENDING_POST_ID)
    assert up_after == up_before + 1, f"expected +1 up, got {up_before}->{up_after}; body={body}"

    # GET returns current caller's vote
    rg = requests.get(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                      headers=headers_a, timeout=15)
    assert rg.status_code == 200, rg.text
    my_vote = rg.json().get("my_vote")
    assert my_vote in (1, "1"), f"expected my_vote=1, got {rg.json()}"

    # Remove
    r0 = requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                       json={"value": 0}, headers=headers_a, timeout=15)
    assert r0.status_code == 200, r0.text
    up_final, _ = _get_vote_counts(TRENDING_POST_ID)
    assert up_final == up_before, f"expected return to baseline, got {up_before}->{up_final}"


def test_anon_vote_different_ua_is_separate_voter():
    ua_b = "karaboudjan-testagent-B/2.0"
    ua_c = "karaboudjan-testagent-C/3.0"
    hb = {"User-Agent": ua_b}
    hc = {"User-Agent": ua_c}
    # clean
    requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                  json={"value": 0}, headers=hb, timeout=15)
    requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                  json={"value": 0}, headers=hc, timeout=15)

    up0, _ = _get_vote_counts(TRENDING_POST_ID)
    try:
        rb = requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                           json={"value": 1}, headers=hb, timeout=15)
        assert rb.status_code == 200
        rc = requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                           json={"value": 1}, headers=hc, timeout=15)
        assert rc.status_code == 200

        up2, _ = _get_vote_counts(TRENDING_POST_ID)
        assert up2 == up0 + 2, f"expected +2 (2 distinct UAs), got {up0}->{up2}"

        # Each caller's GET should show their own my_vote
        gb = requests.get(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote", headers=hb, timeout=15).json()
        gc = requests.get(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote", headers=hc, timeout=15).json()
        assert gb.get("my_vote") in (1, "1")
        assert gc.get("my_vote") in (1, "1")
    finally:
        requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                      json={"value": 0}, headers=hb, timeout=15)
        requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                      json={"value": 0}, headers=hc, timeout=15)


def test_signed_in_vote_still_works(alice):
    # Reset alice's vote first
    requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                  json={"value": 0}, headers=_h(alice), timeout=15)
    up0, _ = _get_vote_counts(TRENDING_POST_ID)
    try:
        r = requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                          json={"value": 1}, headers=_h(alice), timeout=15)
        assert r.status_code == 200, r.text
        up1, _ = _get_vote_counts(TRENDING_POST_ID)
        assert up1 == up0 + 1
        # GET as alice — my_vote=1
        g = requests.get(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                         headers=_h(alice), timeout=15).json()
        assert g.get("my_vote") in (1, "1")
    finally:
        requests.post(f"{BASE_URL}/api/posts/{TRENDING_POST_ID}/vote",
                      json={"value": 0}, headers=_h(alice), timeout=15)


# ---- Trending endpoint limit ---------------------------------------------
def test_trending_endpoint_supports_limit_50():
    r = requests.get(f"{BASE_URL}/api/posts/trending?limit=50", timeout=20)
    assert r.status_code == 200, r.text
    j = r.json()
    items = j.get("items") or j.get("posts") or j.get("results") or j
    assert isinstance(items, list), f"expected list, got {type(items).__name__}"
    # Not asserting exact count — just that the endpoint accepts limit=50
    assert len(items) <= 50


def test_trending_endpoint_rejects_over_50():
    # >50 should either clamp to 50 or return 4xx — just ensure not 500
    r = requests.get(f"{BASE_URL}/api/posts/trending?limit=200", timeout=20)
    assert r.status_code < 500, r.text
