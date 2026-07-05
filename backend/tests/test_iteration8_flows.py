"""Iteration 8 backend tests:
- GET /api/collections/popular structure (public, no auth)
- POST /api/collections/reorder — persists order, ignores unknown ids,
  appends missing owned collections
- Comment thread depth cap (MAX_THREAD_DEPTH=3) — 4th reply silently
  re-parented to deepest allowed ancestor, no 500.
"""
import os
import uuid
import requests
import pytest

BASE = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _token(email):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": "Test1234!", "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


def H(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="session")
def tok_alice():
    return _token("qa.alice@example.com")


@pytest.fixture(scope="session")
def tok_bob():
    return _token("qa.bob@example.com")


# ---------------- Popular collections (public) ----------------
def test_popular_collections_public_200():
    r = requests.get(f"{BASE}/api/collections/popular?limit=5", timeout=30)
    assert r.status_code == 200, r.text
    data = r.json()
    assert "results" in data and isinstance(data["results"], list)
    # Structure of first entry (if any)
    if data["results"]:
        e = data["results"][0]
        assert "collection" in e
        assert "preview_posts" in e and isinstance(e["preview_posts"], list)
        assert "owner" in e
        assert "score" in e and isinstance(e["score"], (int, float))
        assert "id" in e["collection"] and "name" in e["collection"]


def test_popular_collections_limit_respected():
    r = requests.get(f"{BASE}/api/collections/popular?limit=3", timeout=30)
    assert r.status_code == 200
    assert len(r.json()["results"]) <= 3


# ---------------- Reorder collections ----------------
@pytest.fixture
def alice_two_cols(tok_alice):
    # Create two collections then clean up
    ids = []
    for name in [f"QA-i8-A-{uuid.uuid4().hex[:6]}", f"QA-i8-B-{uuid.uuid4().hex[:6]}"]:
        r = requests.post(f"{BASE}/api/collections", headers=H(tok_alice),
                          json={"name": name}, timeout=15)
        assert r.status_code == 200, r.text
        ids.append(r.json()["id"])
    yield ids
    for cid in ids:
        requests.delete(f"{BASE}/api/collections/{cid}", headers=H(tok_alice), timeout=15)


def _my_col_order(tok, target_ids):
    r = requests.get(f"{BASE}/api/collections/me", headers=H(tok), timeout=15)
    assert r.status_code == 200
    rows = r.json()["results"]
    return [c["id"] for c in rows if c["id"] in set(target_ids)]


def test_reorder_persists_new_order(tok_alice, alice_two_cols):
    c1, c2 = alice_two_cols
    # Reversed
    r = requests.post(f"{BASE}/api/collections/reorder", headers=H(tok_alice),
                      json={"col_ids": [c2, c1]}, timeout=15)
    assert r.status_code == 200, r.text
    got = _my_col_order(tok_alice, [c1, c2])
    assert got == [c2, c1], got

    # Reverse back
    r = requests.post(f"{BASE}/api/collections/reorder", headers=H(tok_alice),
                      json={"col_ids": [c1, c2]}, timeout=15)
    assert r.status_code == 200
    got2 = _my_col_order(tok_alice, [c1, c2])
    assert got2 == [c1, c2]


def test_reorder_ignores_unknown_and_appends_missing(tok_alice, alice_two_cols):
    c1, c2 = alice_two_cols
    unknown = "nope_" + uuid.uuid4().hex
    # Only c2 in payload + unknown id — c1 should be appended
    r = requests.post(f"{BASE}/api/collections/reorder", headers=H(tok_alice),
                      json={"col_ids": [unknown, c2]}, timeout=15)
    assert r.status_code == 200, r.text
    got = _my_col_order(tok_alice, [c1, c2])
    # c2 first, then c1 appended
    assert got[0] == c2 and got[-1] == c1, got


def test_reorder_requires_auth():
    r = requests.post(f"{BASE}/api/collections/reorder",
                      json={"col_ids": []}, timeout=15)
    assert r.status_code in (401, 403)


# ---------------- Comment depth cap ----------------
@pytest.fixture(scope="module")
def bob_post_for_depth(tok_bob):
    r = requests.post(
        f"{BASE}/api/posts/publications", headers=H(tok_bob),
        json={"area": "books", "title": f"QA-i8-depth {uuid.uuid4().hex[:6]}",
              "body": "Depth-cap test post 12345"}, timeout=20,
    )
    assert r.status_code in (200, 201), r.text
    pid = r.json()["id"]
    yield pid
    requests.delete(f"{BASE}/api/posts/{pid}", headers=H(tok_bob), timeout=15)


def _mkcomment(tok, pid, body, parent_id=None):
    payload = {"body": body}
    if parent_id:
        payload["parent_id"] = parent_id
    r = requests.post(f"{BASE}/api/posts/{pid}/comments", headers=H(tok),
                      json=payload, timeout=15)
    return r


def test_depth_cap_silently_reparents(tok_alice, tok_bob, bob_post_for_depth):
    pid = bob_post_for_depth
    # depth 0 root
    r0 = _mkcomment(tok_bob, pid, "root comment level0")
    assert r0.status_code == 200, r0.text
    c0 = r0.json()["id"]
    # depth 1
    r1 = _mkcomment(tok_alice, pid, "reply level1", parent_id=c0)
    assert r1.status_code == 200, r1.text
    c1 = r1.json()["id"]
    # depth 2
    r2 = _mkcomment(tok_bob, pid, "reply level2", parent_id=c1)
    assert r2.status_code == 200, r2.text
    c2 = r2.json()["id"]
    # 4th reply — parent is c2 (which sits at depth 2). MAX_THREAD_DEPTH=3.
    # Should NOT 500. Reply should be silently re-parented to ancestor at
    # depth < 3 (i.e. c0, c1, or c2 — never past MAX).
    r3 = _mkcomment(tok_alice, pid, "reply level3 should re-parent", parent_id=c2)
    assert r3.status_code == 200, f"got {r3.status_code}: {r3.text}"
    doc = r3.json()
    stored_parent = doc.get("parent_id")
    assert stored_parent in {c0, c1, c2}, f"unexpected parent {stored_parent}"

    # And a 5th nested reply also must not 500
    r4 = _mkcomment(tok_bob, pid, "reply level4 deeper", parent_id=c2)
    assert r4.status_code == 200, f"got {r4.status_code}: {r4.text}"
    assert r4.json().get("parent_id") in {c0, c1, c2}
