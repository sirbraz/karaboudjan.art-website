"""Backend tests for iteration 5: favorites CRUD, web push endpoints."""
import os
import uuid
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


@pytest.fixture(scope="session")
def bob_post_id(tok_bob):
    """Create ephemeral Bob post; cleaned up after session."""
    r = requests.post(f"{BASE}/api/posts/publications", headers=H(tok_bob),
                      json={"area": "books", "title": f"QA-fav {uuid.uuid4().hex[:6]}",
                            "body": "Fav test body content 1234"}, timeout=15)
    assert r.status_code in (200, 201), r.text
    pid = r.json()["id"]
    yield pid
    requests.delete(f"{BASE}/api/posts/{pid}", headers=H(tok_bob), timeout=15)


# --- FAVORITES ---
def test_favorites_requires_auth(bob_post_id):
    r = requests.get(f"{BASE}/api/favorites/me", timeout=15)
    assert r.status_code in (401, 403)


def test_favorite_status_initial_false(tok_alice, bob_post_id):
    r = requests.get(f"{BASE}/api/favorites/{bob_post_id}/status",
                     headers=H(tok_alice), timeout=15)
    assert r.status_code == 200
    # In case Alice already favorited via UI, we allow either — but we'll set to false first
    requests.delete(f"{BASE}/api/favorites/{bob_post_id}", headers=H(tok_alice), timeout=15)
    r2 = requests.get(f"{BASE}/api/favorites/{bob_post_id}/status",
                      headers=H(tok_alice), timeout=15)
    assert r2.json() == {"favorited": False}


def test_favorite_add_then_status_and_list(tok_alice, bob_post_id):
    a = requests.post(f"{BASE}/api/favorites/{bob_post_id}",
                      headers=H(tok_alice), timeout=15)
    assert a.status_code == 200
    assert a.json().get("favorited") is True

    s = requests.get(f"{BASE}/api/favorites/{bob_post_id}/status",
                     headers=H(tok_alice), timeout=15)
    assert s.json() == {"favorited": True}

    lst = requests.get(f"{BASE}/api/favorites/me", headers=H(tok_alice), timeout=15)
    assert lst.status_code == 200
    results = lst.json().get("results", [])
    match = [p for p in results if p.get("id") == bob_post_id]
    assert match, f"post {bob_post_id} not in favorites list"
    p = match[0]
    # Ensure snapshot fields present
    assert p.get("title")
    assert p.get("author_username") == "qa_bob"
    assert "favorited_at" in p


def test_favorite_delete(tok_alice, bob_post_id):
    d = requests.delete(f"{BASE}/api/favorites/{bob_post_id}",
                        headers=H(tok_alice), timeout=15)
    assert d.status_code == 200
    assert d.json().get("favorited") is False
    s = requests.get(f"{BASE}/api/favorites/{bob_post_id}/status",
                     headers=H(tok_alice), timeout=15)
    assert s.json() == {"favorited": False}


def test_favorite_nonexistent_post_404(tok_alice):
    r = requests.post(f"{BASE}/api/favorites/nope_{uuid.uuid4().hex[:8]}",
                      headers=H(tok_alice), timeout=15)
    assert r.status_code == 404


# --- PUSH ---
def test_push_public_key_public():
    r = requests.get(f"{BASE}/api/push/public-key", timeout=15)
    assert r.status_code == 200
    d = r.json()
    assert "public_key" in d and isinstance(d["public_key"], str) and len(d["public_key"]) > 40


def test_push_subscribe_requires_auth():
    r = requests.post(f"{BASE}/api/push/subscribe",
                      json={"endpoint": "https://fake.example/x",
                            "keys": {"p256dh": "a" * 20, "auth": "b" * 10}}, timeout=15)
    assert r.status_code in (401, 403)


def test_push_subscribe_and_unsubscribe(tok_alice):
    fake_endpoint = f"https://fake.push.example/{uuid.uuid4().hex}"
    body = {"endpoint": fake_endpoint,
            "keys": {"p256dh": "BFa" + "A" * 60, "auth": "AAAAAAAAAAAAAAAA"},
            "ua": "pytest-agent/1.0"}
    r = requests.post(f"{BASE}/api/push/subscribe",
                      headers=H(tok_alice), json=body, timeout=15)
    assert r.status_code == 200, r.text
    assert r.json().get("ok") is True
    assert r.json().get("id")

    # Idempotent second call
    r2 = requests.post(f"{BASE}/api/push/subscribe",
                       headers=H(tok_alice), json=body, timeout=15)
    assert r2.status_code == 200

    u = requests.post(f"{BASE}/api/push/unsubscribe",
                      headers=H(tok_alice), json={"endpoint": fake_endpoint}, timeout=15)
    assert u.status_code == 200
    assert u.json().get("ok") is True


def test_push_subscribe_validation(tok_alice):
    # missing keys
    r = requests.post(f"{BASE}/api/push/subscribe",
                      headers=H(tok_alice),
                      json={"endpoint": "https://x.example/1"}, timeout=15)
    assert r.status_code in (400, 422)


# --- SERVICE WORKER served at root ---
def test_service_worker_served_root():
    r = requests.get(f"{BASE}/service-worker.js", timeout=15)
    assert r.status_code == 200
    assert "javascript" in r.headers.get("content-type", "").lower()
    assert "self" in r.text  # basic SW content sanity
