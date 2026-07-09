"""Iteration 49 — Structured 403 payloads for suspended / unverified users.

Tests:
  A) Suspended user hitting any gated write endpoint returns 403 with
     structured {reason:"suspended", message, suspended_until, remaining_label,
     suspension_reason}.
  B) Unverified user hitting any gated write endpoint returns 403 with
     {reason:"email_not_verified", message, email}.
  C) Regression: verified, non-suspended user (qa_alice) can still publish.
"""
from __future__ import annotations

import os
import time
import uuid
import requests
import pytest
from datetime import datetime, timedelta, timezone

import firebase_admin
from firebase_admin import credentials, firestore, auth as fb_auth

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API = f"{BASE_URL}/api"
FIREBASE_API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"

ALICE_EMAIL = "qa.alice@example.com"
ALICE_UID = "8itb7O3u30cu4QRL1XDakgtjc3e2"
ALICE_PW = "Test1234!"
BOB_EMAIL = "qa.bob@example.com"
BOB_PW = "Test1234!"

if not firebase_admin._apps:
    firebase_admin.initialize_app(credentials.Certificate("/app/backend/secrets/firebase-admin.json"))
_fs = firestore.client()


def _sign_in(email: str, password: str) -> str:
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    assert r.status_code == 200, f"sign-in failed for {email}: {r.status_code} {r.text}"
    return r.json()["idToken"]


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------
@pytest.fixture(scope="module")
def alice_token():
    return _sign_in(ALICE_EMAIL, ALICE_PW)


@pytest.fixture(scope="module")
def suspended_alice_token():
    """Set qa_alice suspended for 50h, yield token, then clear on teardown."""
    until = (datetime.now(timezone.utc) + timedelta(hours=50)).isoformat()
    _fs.collection("Users").document(ALICE_UID).set(
        {"suspended_until": until, "suspension_reason": "Teste de modal amigável — QA."},
        merge=True,
    )
    time.sleep(1)  # give Firestore consistency a beat
    tok = _sign_in(ALICE_EMAIL, ALICE_PW)
    yield tok
    # Cleanup
    _fs.collection("Users").document(ALICE_UID).set(
        {"suspended_until": None, "suspension_reason": None}, merge=True
    )


@pytest.fixture(scope="module")
def unverified_user():
    """Create a fresh Firebase user with email_verified=False. Yield token+uid.
    Also seed a Users/{uid} doc with a username so backend endpoints don't 500
    on profile lookups."""
    email = f"qa.unverified.{uuid.uuid4().hex[:8]}@example.com"
    pw = "Test1234!"
    username = f"unv_{uuid.uuid4().hex[:6]}"
    user = fb_auth.create_user(email=email, password=pw, email_verified=False, display_name="Unverified QA")
    _fs.collection("Users").document(user.uid).set({
        "uid": user.uid, "username": username, "name": "Unverified QA",
        "email": email, "userbio": "",
    }, merge=True)
    _fs.collection("usernames").document(username).set({"uid": user.uid, "created_at": datetime.now(timezone.utc).isoformat()}, merge=True)
    tok = _sign_in(email, pw)
    yield {"token": tok, "uid": user.uid, "email": email, "username": username}
    # Cleanup
    try:
        fb_auth.delete_user(user.uid)
    except Exception:
        pass
    try:
        _fs.collection("Users").document(user.uid).delete()
        _fs.collection("usernames").document(username).delete()
    except Exception:
        pass


def _h(t: str) -> dict:
    return {"Authorization": f"Bearer {t}", "Content-Type": "application/json"}


# ---------------------------------------------------------------------------
# A) Suspended user
# ---------------------------------------------------------------------------
class TestSuspendedUser:
    def test_publish_returns_structured_suspended_403(self, suspended_alice_token):
        r = requests.post(f"{API}/posts/publications", headers=_h(suspended_alice_token), json={
            "area": "books", "title": "TEST_ suspended attempt",
            "body": "This should be blocked because I am suspended.",
        })
        assert r.status_code == 403, r.text
        body = r.json()
        detail = body["detail"]
        assert isinstance(detail, dict), f"detail should be dict, got {type(detail)}"
        assert detail["reason"] == "suspended"
        assert "Sua conta está suspensa" in detail["message"]
        assert "Teste de modal amigável" in detail["message"]
        assert detail["suspended_until"]
        assert detail["remaining_label"]
        assert detail["suspension_reason"]

    def test_recommendation_suspended_403(self, suspended_alice_token):
        r = requests.post(f"{API}/posts/recommendations", headers=_h(suspended_alice_token), json={
            "area": "books", "title": "TEST_ rec suspended", "blurb": "should be blocked",
        })
        assert r.status_code == 403
        assert r.json()["detail"]["reason"] == "suspended"

    def test_ping_streak_suspended_403(self, suspended_alice_token):
        r = requests.post(f"{API}/users/me/ping-streak", headers=_h(suspended_alice_token))
        assert r.status_code == 403
        assert r.json()["detail"]["reason"] == "suspended"


# ---------------------------------------------------------------------------
# B) Email-not-verified user
# ---------------------------------------------------------------------------
class TestEmailNotVerified:
    def _assert_verify_403(self, r, expected_email):
        assert r.status_code == 403, f"expected 403, got {r.status_code}: {r.text}"
        d = r.json().get("detail")
        assert isinstance(d, dict), f"detail should be dict, got {r.text}"
        assert d.get("reason") == "email_not_verified", d
        assert "Verifique seu email" in d.get("message", "")
        assert d.get("email") == expected_email

    def test_publish_unverified(self, unverified_user):
        r = requests.post(f"{API}/posts/publications", headers=_h(unverified_user["token"]), json={
            "area": "books", "title": "TEST_ unverified", "body": "should be blocked, need to verify",
        })
        self._assert_verify_403(r, unverified_user["email"])

    def test_recommendation_unverified(self, unverified_user):
        r = requests.post(f"{API}/posts/recommendations", headers=_h(unverified_user["token"]), json={
            "area": "books", "title": "TEST_ rec unv", "blurb": "should be blocked",
        })
        self._assert_verify_403(r, unverified_user["email"])

    def test_comments_unverified(self, unverified_user):
        # Use a bogus post_id — require_active_user runs before the handler body
        r = requests.post(f"{API}/posts/does-not-exist/comments",
                          headers=_h(unverified_user["token"]),
                          json={"body": "hi"})
        self._assert_verify_403(r, unverified_user["email"])

    def test_favorites_unverified(self, unverified_user):
        r = requests.post(f"{API}/favorites/does-not-exist", headers=_h(unverified_user["token"]))
        self._assert_verify_403(r, unverified_user["email"])

    def test_follow_unverified(self, unverified_user):
        r = requests.post(f"{API}/follow/qa_bob", headers=_h(unverified_user["token"]))
        self._assert_verify_403(r, unverified_user["email"])

    def test_ping_streak_unverified(self, unverified_user):
        r = requests.post(f"{API}/users/me/ping-streak", headers=_h(unverified_user["token"]))
        self._assert_verify_403(r, unverified_user["email"])


# ---------------------------------------------------------------------------
# C) Regression: verified alice can still publish
# ---------------------------------------------------------------------------
class TestVerifiedRegression:
    _created_post_id = None

    def test_alice_can_publish(self, alice_token):
        # Ensure alice really is not suspended (should be clear after fixture teardown)
        _fs.collection("Users").document(ALICE_UID).set(
            {"suspended_until": None, "suspension_reason": None}, merge=True,
        )
        title = f"TEST_ regression {uuid.uuid4().hex[:6]}"
        r = requests.post(f"{API}/posts/publications", headers=_h(alice_token), json={
            "area": "books", "title": title,
            "body": "regression test body — this should succeed for verified user",
        })
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["kind"] == "publication"
        assert data["title"] == title
        assert data["author_username"] == "qa_alice"
        TestVerifiedRegression._created_post_id = data["id"]

    def test_cleanup_created_post(self, alice_token):
        pid = TestVerifiedRegression._created_post_id
        if not pid:
            pytest.skip("no post created")
        r = requests.delete(f"{API}/posts/{pid}", headers=_h(alice_token))
        assert r.status_code in (200, 204), r.text
        # Also hard-purge from firestore in case soft-delete leaves a tombstone
        try:
            _fs.collection("curator_posts").document(pid).delete()
        except Exception:
            pass
