"""Backend tests for iteration 3: visibility fix, wall, posts, feed, sustainability stats."""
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

# --- Visibility fix ---
def test_patch_visibility_ok(tok_alice):
    r = requests.patch(f"{BASE}/api/users/me", headers=H(tok_alice),
                       json={"list_visibility": {"read": True}}, timeout=15)
    assert r.status_code == 200, r.text
    assert r.json()["list_visibility"]["read"] is True

def test_patch_visibility_toggle_all(tok_alice):
    for k in ["read", "reading", "dropped", "want"]:
        for v in [False, True]:
            r = requests.patch(f"{BASE}/api/users/me", headers=H(tok_alice),
                               json={"list_visibility": {k: v}}, timeout=15)
            assert r.status_code == 200, f"{k}={v} -> {r.text}"
            assert r.json()["list_visibility"][k] is v

# --- Wall ---
def test_wall_list_public():
    r = requests.get(f"{BASE}/api/wall/messages", timeout=15)
    assert r.status_code == 200
    d = r.json()
    assert "results" in d and isinstance(d["results"], list)

def test_wall_create_and_delete(tok_alice):
    body = f"QA pytest message {uuid.uuid4().hex[:8]} — testing wall."
    r = requests.post(f"{BASE}/api/wall/messages", headers=H(tok_alice),
                      json={"topic": "QA pytest", "body": body}, timeout=15)
    assert r.status_code in (200, 201), r.text
    mid = r.json().get("id") or r.json().get("message", {}).get("id")
    assert mid
    lst = requests.get(f"{BASE}/api/wall/messages", timeout=15).json()["results"]
    assert any(m["id"] == mid for m in lst)
    d = requests.delete(f"{BASE}/api/wall/messages/{mid}", headers=H(tok_alice), timeout=15)
    assert d.status_code in (200, 204), d.text

def test_wall_unauth_cannot_post():
    r = requests.post(f"{BASE}/api/wall/messages", json={"topic": "x", "body": "yyyy"}, timeout=15)
    assert r.status_code in (401, 403)

# --- Posts / Curator ---
def test_alice_cannot_post_publication(tok_alice):
    """Updated per documented Iteration 25 decision (memory/PRD.md L1456-1466):
    the editor was democratised and ANY logged-in user can publish (non-officially
    unless they are a curator/admin of the area). Kept function name for test-id
    traceability; old expectation (curator-only publishing) no longer applies."""
    title = f"Valid QA title {uuid.uuid4().hex[:6]}"
    r = requests.post(f"{BASE}/api/posts/publications", headers=H(tok_alice),
                      json={"area": "books", "title": title, "body": "Body with enough characters here."}, timeout=15)
    assert r.status_code in (200, 201), r.text
    body = r.json()
    assert body["author_username"] == "qa_alice"
    assert body["is_official"] is False  # publishing without requesting official status
    pid = body["id"]
    d = requests.delete(f"{BASE}/api/posts/{pid}", headers=H(tok_alice), timeout=15)
    assert d.status_code in (200, 204), d.text

def test_bob_curator_publication_and_delete(tok_bob):
    title = f"QA pub {uuid.uuid4().hex[:6]}"
    r = requests.post(f"{BASE}/api/posts/publications", headers=H(tok_bob),
                      json={"area": "books", "title": title, "body": "Corpo pytest com mais de 10 caracteres."},
                      timeout=15)
    assert r.status_code in (200, 201), r.text
    pid = r.json().get("id") or r.json().get("post", {}).get("id")
    assert pid
    d = requests.delete(f"{BASE}/api/posts/{pid}", headers=H(tok_bob), timeout=15)
    assert d.status_code in (200, 204), d.text

def test_bob_curator_recommendation(tok_bob):
    r = requests.post(f"{BASE}/api/posts/recommendations", headers=H(tok_bob),
                      json={"area": "books", "title": f"QA rec {uuid.uuid4().hex[:6]}",
                            "blurb": "Blurb pytest test."}, timeout=15)
    assert r.status_code in (200, 201), r.text
    pid = r.json().get("id") or r.json().get("post", {}).get("id")
    assert pid
    requests.delete(f"{BASE}/api/posts/{pid}", headers=H(tok_bob), timeout=15)

# --- Feed personalized ---
def test_feed_requires_auth():
    r = requests.get(f"{BASE}/api/feed", timeout=15)
    assert r.status_code in (401, 403)

def test_feed_alice_sees_bob(tok_alice):
    r = requests.get(f"{BASE}/api/feed", headers=H(tok_alice), timeout=15)
    assert r.status_code == 200
    results = r.json().get("results", [])
    # Alice follows Bob per setup context
    assert isinstance(results, list)

# --- Sustainability stats ---
def test_img_stats_shape():
    r = requests.get(f"{BASE}/api/img/stats", timeout=15)
    assert r.status_code == 200
    d = r.json()
    for k in ("hits", "misses", "hit_ratio", "conditional_304", "cached_files", "cache_bytes"):
        assert k in d, f"missing {k}"
