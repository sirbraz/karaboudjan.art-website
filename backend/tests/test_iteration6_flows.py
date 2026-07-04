"""Backend tests for iteration 6 / Batch 7:
- Post stats (favorite/share/comment counters on GET /posts/{id})
- Share endpoint + share notification
- Favorite notification
- Comments CRUD + notification + counter
- Collections CRUD, add/remove/reorder items, public GET
"""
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
        json={"email": email, "password": "Test1234!", "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="session")
def tok_alice():
    return _token("qa.alice@example.com")


@pytest.fixture(scope="session")
def tok_bob():
    return _token("qa.bob@example.com")


def H(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="session")
def bob_post_id(tok_bob):
    r = requests.post(
        f"{BASE}/api/posts/publications",
        headers=H(tok_bob),
        json={"area": "books", "title": f"QA-batch7 {uuid.uuid4().hex[:6]}",
              "body": "Batch 7 stats/comments/collections test post body 12345"},
        timeout=20,
    )
    assert r.status_code in (200, 201), r.text
    pid = r.json()["id"]
    yield pid
    requests.delete(f"{BASE}/api/posts/{pid}", headers=H(tok_bob), timeout=15)


# ---------------- STATS + counters on GET /posts/{id} ----------------
def test_post_has_stats_fields(bob_post_id):
    r = requests.get(f"{BASE}/api/posts/{bob_post_id}", timeout=15)
    assert r.status_code == 200
    d = r.json()
    for k in ("favorite_count", "share_count", "comment_count"):
        assert k in d, f"missing {k} in post payload"
        assert isinstance(d[k], int)


# ---------------- FAVORITE counter + notif ----------------
def test_favorite_increments_counter_and_notifies(tok_alice, tok_bob, bob_post_id):
    # ensure clean state
    requests.delete(f"{BASE}/api/favorites/{bob_post_id}", headers=H(tok_alice), timeout=15)
    before = requests.get(f"{BASE}/api/posts/{bob_post_id}", timeout=15).json()["favorite_count"]

    r = requests.post(f"{BASE}/api/favorites/{bob_post_id}", headers=H(tok_alice), timeout=15)
    assert r.status_code == 200, r.text
    time.sleep(0.7)
    after = requests.get(f"{BASE}/api/posts/{bob_post_id}", timeout=15).json()["favorite_count"]
    assert after == before + 1, f"expected {before+1}, got {after}"

    # Bob notif
    n = requests.get(f"{BASE}/api/notifications/me?unread=1", headers=H(tok_bob), timeout=15)
    assert n.status_code == 200
    kinds = [x.get("kind") for x in n.json().get("results", [])]
    assert "post_favorited" in kinds, kinds

    # Unfavorite decrements
    requests.delete(f"{BASE}/api/favorites/{bob_post_id}", headers=H(tok_alice), timeout=15)
    time.sleep(0.5)
    after2 = requests.get(f"{BASE}/api/posts/{bob_post_id}", timeout=15).json()["favorite_count"]
    assert after2 == before, f"unfav expected {before}, got {after2}"


# ---------------- SHARE ----------------
def test_share_increments_and_notifies(tok_alice, tok_bob, bob_post_id):
    before = requests.get(f"{BASE}/api/posts/{bob_post_id}", timeout=15).json()["share_count"]
    r = requests.post(f"{BASE}/api/posts/{bob_post_id}/share", headers=H(tok_alice), timeout=15)
    assert r.status_code == 200, r.text
    assert r.json().get("ok") is True
    time.sleep(0.7)
    after = requests.get(f"{BASE}/api/posts/{bob_post_id}", timeout=15).json()["share_count"]
    assert after == before + 1

    n = requests.get(f"{BASE}/api/notifications/me?unread=1", headers=H(tok_bob), timeout=15)
    kinds = [x.get("kind") for x in n.json().get("results", [])]
    assert "post_shared" in kinds, kinds


def test_share_requires_auth(bob_post_id):
    r = requests.post(f"{BASE}/api/posts/{bob_post_id}/share", timeout=15)
    assert r.status_code in (401, 403)


# ---------------- COMMENTS ----------------
def test_comment_create_list_notify_and_counter(tok_alice, tok_bob, bob_post_id):
    before = requests.get(f"{BASE}/api/posts/{bob_post_id}", timeout=15).json()["comment_count"]
    body = f"QA-comment {uuid.uuid4().hex[:6]}"
    r = requests.post(f"{BASE}/api/posts/{bob_post_id}/comments",
                      headers=H(tok_alice), json={"body": body}, timeout=15)
    assert r.status_code == 200, r.text
    doc = r.json()
    assert doc["body"] == body
    assert doc["post_id"] == bob_post_id
    cid = doc["id"]

    # Public listing works without auth
    lst = requests.get(f"{BASE}/api/posts/{bob_post_id}/comments", timeout=15)
    assert lst.status_code == 200
    ids = [x["id"] for x in lst.json()["results"]]
    assert cid in ids

    # Counter incremented
    time.sleep(0.5)
    after = requests.get(f"{BASE}/api/posts/{bob_post_id}", timeout=15).json()["comment_count"]
    assert after == before + 1

    # Notif to Bob
    n = requests.get(f"{BASE}/api/notifications/me?unread=1", headers=H(tok_bob), timeout=15)
    kinds = [x.get("kind") for x in n.json().get("results", [])]
    assert "post_commented" in kinds, kinds

    # Delete by author (Alice)
    d = requests.delete(f"{BASE}/api/comments/{cid}", headers=H(tok_alice), timeout=15)
    assert d.status_code == 200
    time.sleep(0.4)
    after_del = requests.get(f"{BASE}/api/posts/{bob_post_id}", timeout=15).json()["comment_count"]
    assert after_del == before


def test_comment_body_too_short(tok_alice, bob_post_id):
    r = requests.post(f"{BASE}/api/posts/{bob_post_id}/comments",
                      headers=H(tok_alice), json={"body": "x"}, timeout=15)
    assert r.status_code in (400, 422)


def test_comment_post_owner_can_delete_others_comment(tok_alice, tok_bob, bob_post_id):
    r = requests.post(f"{BASE}/api/posts/{bob_post_id}/comments",
                      headers=H(tok_alice), json={"body": "will be deleted by bob"}, timeout=15)
    assert r.status_code == 200
    cid = r.json()["id"]
    d = requests.delete(f"{BASE}/api/comments/{cid}", headers=H(tok_bob), timeout=15)
    assert d.status_code == 200


def test_comment_requires_auth(bob_post_id):
    r = requests.post(f"{BASE}/api/posts/{bob_post_id}/comments",
                      json={"body": "anon try"}, timeout=15)
    assert r.status_code in (401, 403)


# ---------------- COLLECTIONS ----------------
@pytest.fixture()
def alice_collection(tok_alice):
    r = requests.post(f"{BASE}/api/collections", headers=H(tok_alice),
                      json={"name": f"QA-Verão {uuid.uuid4().hex[:5]}",
                            "description": "Livros pra ler no verão"}, timeout=15)
    assert r.status_code == 200, r.text
    col = r.json()
    yield col
    requests.delete(f"{BASE}/api/collections/{col['id']}", headers=H(tok_alice), timeout=15)


def test_create_and_list_collection(tok_alice, alice_collection):
    assert alice_collection["id"]
    assert alice_collection["name"].startswith("QA-Ver")
    lst = requests.get(f"{BASE}/api/collections/me", headers=H(tok_alice), timeout=15).json()
    ids = [c["id"] for c in lst["results"]]
    assert alice_collection["id"] in ids


def test_rename_collection(tok_alice, alice_collection):
    r = requests.patch(f"{BASE}/api/collections/{alice_collection['id']}",
                       headers=H(tok_alice), json={"name": "Renamed QA"}, timeout=15)
    assert r.status_code == 200
    assert r.json()["name"] == "Renamed QA"


def test_add_remove_reorder_and_public_get(tok_alice, tok_bob, alice_collection, bob_post_id):
    # need a second post
    r2 = requests.post(f"{BASE}/api/posts/publications", headers=H(tok_bob),
                       json={"area": "books", "title": f"QA-col2 {uuid.uuid4().hex[:5]}",
                             "body": "Second post for collection reorder test 12345"}, timeout=20)
    assert r2.status_code in (200, 201)
    pid2 = r2.json()["id"]
    try:
        cid = alice_collection["id"]
        # add both items
        r = requests.post(f"{BASE}/api/collections/{cid}/items", headers=H(tok_alice),
                          json={"post_id": bob_post_id}, timeout=15)
        assert r.status_code == 200
        r = requests.post(f"{BASE}/api/collections/{cid}/items", headers=H(tok_alice),
                          json={"post_id": pid2}, timeout=15)
        assert r.status_code == 200
        assert [it["post_id"] for it in r.json()["items"]] == [bob_post_id, pid2]

        # idempotent re-add
        r = requests.post(f"{BASE}/api/collections/{cid}/items", headers=H(tok_alice),
                          json={"post_id": bob_post_id}, timeout=15)
        assert len(r.json()["items"]) == 2

        # Reorder swap
        r = requests.post(f"{BASE}/api/collections/{cid}/reorder", headers=H(tok_alice),
                         json={"post_ids": [pid2, bob_post_id]}, timeout=15)
        assert r.status_code == 200
        assert [it["post_id"] for it in r.json()["items"]] == [pid2, bob_post_id]

        # Persisted via GET /collections/{id} — public, no auth
        pub = requests.get(f"{BASE}/api/collections/{cid}", timeout=15)
        assert pub.status_code == 200
        data = pub.json()
        assert "collection" in data and "posts" in data
        assert [it["post_id"] for it in data["collection"]["items"]] == [pid2, bob_post_id]
        assert len(data["posts"]) == 2

        # Remove one item
        r = requests.delete(f"{BASE}/api/collections/{cid}/items/{bob_post_id}",
                            headers=H(tok_alice), timeout=15)
        assert r.status_code == 200
        assert [it["post_id"] for it in r.json()["items"]] == [pid2]
    finally:
        requests.delete(f"{BASE}/api/posts/{pid2}", headers=H(tok_bob), timeout=15)


def test_collection_forbidden_for_non_owner(tok_alice, tok_bob, alice_collection):
    r = requests.patch(f"{BASE}/api/collections/{alice_collection['id']}",
                       headers=H(tok_bob), json={"name": "hacked"}, timeout=15)
    assert r.status_code == 403


def test_collection_requires_auth_for_write(alice_collection):
    r = requests.post(f"{BASE}/api/collections/{alice_collection['id']}/items",
                      json={"post_id": "x"}, timeout=15)
    assert r.status_code in (401, 403)


def test_collection_public_get_works_unauth(tok_alice, alice_collection):
    r = requests.get(f"{BASE}/api/collections/{alice_collection['id']}", timeout=15)
    assert r.status_code == 200
    assert r.json()["collection"]["id"] == alice_collection["id"]
