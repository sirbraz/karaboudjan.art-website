"""
Integration tests for /api/moderation/* — reports + strikes + suspensions.
Runs against the LIVE backend via the preview URL. Uses QA credentials
from /app/memory/test_credentials.md (qa_alice admin, qa_bob curator).
"""
import os
import time
import requests
import pytest

API_URL = os.environ.get("REACT_APP_BACKEND_URL",
    "https://cover-fetch.preview.emergentagent.com").rstrip("/")
FIREBASE_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _token(email, password):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=10,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def bob_token():
    return _token("qa.bob@example.com", "Test1234!")


@pytest.fixture(scope="module")
def alice_token():
    return _token("qa.alice@example.com", "Test1234!")


def _headers(tok):
    return {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}


def _create_alice_post(alice_token):
    r = requests.post(f"{API_URL}/api/posts/publications",
        headers=_headers(alice_token),
        json={"area": "books",
              "title": f"Report target {int(time.time()*1000)%100000}",
              "body": "Este post existe apenas para o teste automatizado de moderação — pode ser purgado."},
        timeout=10)
    r.raise_for_status()
    return r.json()["id"]


def _me_uid(tok):
    r = requests.get(f"{API_URL}/api/users/me", headers=_headers(tok), timeout=10)
    r.raise_for_status()
    return r.json()["uid"]


# ---- Reports ----
def test_bob_reports_alice_post(bob_token, alice_token):
    pid = _create_alice_post(alice_token)
    r = requests.post(f"{API_URL}/api/moderation/reports",
        headers=_headers(bob_token),
        json={"target_kind": "post", "target_id": pid, "reason": "spam"}, timeout=10)
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is True
    # Duplicate — same reporter, same target, still open
    r2 = requests.post(f"{API_URL}/api/moderation/reports",
        headers=_headers(bob_token),
        json={"target_kind": "post", "target_id": pid, "reason": "spam"}, timeout=10)
    assert r2.status_code == 400 and r2.json()["detail"] == "duplicate_report"


def test_alice_cannot_report_own_post(alice_token):
    pid = _create_alice_post(alice_token)
    r = requests.post(f"{API_URL}/api/moderation/reports",
        headers=_headers(alice_token),
        json={"target_kind": "post", "target_id": pid, "reason": "spam"}, timeout=10)
    assert r.status_code == 400 and r.json()["detail"] == "own_target"


def test_bob_cannot_list_reports(bob_token):
    r = requests.get(f"{API_URL}/api/moderation/reports", headers=_headers(bob_token), timeout=10)
    assert r.status_code == 403


def test_alice_lists_reports(alice_token):
    r = requests.get(f"{API_URL}/api/moderation/reports?status=open",
                     headers=_headers(alice_token), timeout=10)
    assert r.status_code == 200
    assert isinstance(r.json()["results"], list)


def test_resolve_dismiss(bob_token, alice_token):
    pid = _create_alice_post(alice_token)
    r = requests.post(f"{API_URL}/api/moderation/reports",
        headers=_headers(bob_token),
        json={"target_kind": "post", "target_id": pid, "reason": "off_topic"}, timeout=10)
    rid = r.json()["id"]
    r2 = requests.post(f"{API_URL}/api/moderation/reports/{rid}/resolve",
        headers=_headers(alice_token),
        json={"action": "dismiss", "notes": "não procede"}, timeout=10)
    assert r2.status_code == 200
    assert r2.json()["strike"] is None


# ---- Strikes ----
def test_manual_strike_and_read(alice_token, bob_token):
    bob_uid = _me_uid(bob_token)
    r = requests.post(f"{API_URL}/api/moderation/strikes",
        headers=_headers(alice_token),
        json={"user_uid": bob_uid, "reason": "teste automatizado", "severity": "warn"}, timeout=10)
    assert r.status_code == 200
    strike = r.json()["strike"]
    assert strike["severity"] == "warn"
    assert strike["user_uid"] == bob_uid
    # Bob reads own strikes
    r2 = requests.get(f"{API_URL}/api/users/me/strikes", headers=_headers(bob_token), timeout=10)
    assert r2.status_code == 200
    data = r2.json()
    assert data["strikes_count"] >= 1


def test_lift_suspension_endpoint(alice_token, bob_token):
    bob_uid = _me_uid(bob_token)
    r = requests.post(f"{API_URL}/api/moderation/lift",
        headers=_headers(alice_token),
        json={"user_uid": bob_uid, "action": "clear_suspension"}, timeout=10)
    assert r.status_code == 200
    assert r.json()["ok"] is True
