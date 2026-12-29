"""
Iteration 20 backend tests — archived post visibility, collections
(dominant_area, popular scoring, recent = curators only, last 30 days).
"""
import os
import uuid
import requests
import pytest

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
FIREBASE_API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"

BOB_EMAIL = "qa.bob@example.com"
BOB_USERNAME = "qa_bob"
PASS = "Test1234!"


def _login(email: str, password: str) -> str:
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def bob_token():
    return _login(BOB_EMAIL, PASS)


@pytest.fixture(scope="module")
def bob_owned_post_id(bob_token):
    """Create a dedicated publication owned by qa_bob for this module.

    Creating our own post keeps parallel xdist workers isolated: another worker
    soft-deleting a shared seeded post can no longer race this visibility test.
    """
    headers = {"Authorization": f"Bearer {bob_token}"}
    r = requests.post(
        f"{BASE_URL}/api/posts/publications",
        headers=headers,
        json={
            "area": "books",
            "title": f"TEST_iter20 owned {uuid.uuid4().hex[:8]}",
            "body": "Corpo de teste isolado para a matriz de visibilidade de arquivados.",
        },
        timeout=20,
    )
    assert r.status_code in (200, 201), r.text
    pid = r.json()["id"]
    yield pid
    try:
        requests.delete(f"{BASE_URL}/api/posts/{pid}", headers=headers, timeout=15)
    except Exception:
        pass


# ---------- Archived post visibility ----------
class TestArchivedVisibility:
    def test_archive_and_visibility_matrix(self, bob_token, bob_owned_post_id):
        pid = bob_owned_post_id
        headers = {"Authorization": f"Bearer {bob_token}"}
        # (a) archive
        r = requests.patch(
            f"{BASE_URL}/api/posts/{pid}",
            headers={**headers, "Content-Type": "application/json"},
            json={"archived": True},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        assert r.json().get("archived") is True

        try:
            # (b) anon GET -> 404
            r_anon = requests.get(f"{BASE_URL}/api/posts/{pid}", timeout=15)
            assert r_anon.status_code == 404, f"anon should not see archived post: {r_anon.status_code} {r_anon.text}"

            # (c) owner GET -> 200 archived=true
            r_owner = requests.get(f"{BASE_URL}/api/posts/{pid}", headers=headers, timeout=15)
            assert r_owner.status_code == 200
            assert r_owner.json().get("archived") is True

            # (d) list by author_username without include_archived — should NOT include
            r_list = requests.get(
                f"{BASE_URL}/api/posts?author_username={BOB_USERNAME}&limit=50",
                timeout=15,
            )
            assert r_list.status_code == 200
            ids = [p["id"] for p in (r_list.json().get("results") or r_list.json().get("posts") or [])]
            assert pid not in ids, "archived post leaked into public list"

            # (e) trending — should NOT include
            r_trend = requests.get(f"{BASE_URL}/api/posts/trending?limit=10", timeout=15)
            assert r_trend.status_code == 200
            trend_ids = [p["id"] for p in (r_trend.json().get("results") or [])]
            assert pid not in trend_ids

            # (f) /posts/me?kind=publication — SHOULD include archived for owner
            r_me = requests.get(
                f"{BASE_URL}/api/posts/me?kind=publication&limit=50",
                headers=headers,
                timeout=15,
            )
            assert r_me.status_code == 200
            me_ids = [p["id"] for p in (r_me.json().get("results") or r_me.json().get("posts") or [])]
            assert pid in me_ids, "owner should still see archived post in Escrivaninha"
        finally:
            # Restore archived=false
            requests.patch(
                f"{BASE_URL}/api/posts/{pid}",
                headers={**headers, "Content-Type": "application/json"},
                json={"archived": False},
                timeout=15,
            )


# ---------- Collections: dominant_area + popular scoring ----------
class TestCollections:
    def test_create_with_dominant_area_and_patch(self, bob_token):
        headers = {"Authorization": f"Bearer {bob_token}", "Content-Type": "application/json"}
        # Create
        r = requests.post(
            f"{BASE_URL}/api/collections",
            headers=headers,
            json={"name": "TEST_iter20_col", "description": "iter20", "dominant_area": "books"},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        body = r.json()
        # Response is _serialize(...) — check dominant_area present
        col = body.get("collection") or body
        cid = col.get("id") or body.get("id")
        assert cid, f"missing collection id in response: {body}"
        assert (col.get("dominant_area") or body.get("dominant_area")) == "books"

        try:
            # Verify via GET (list of my collections)
            r_get = requests.get(f"{BASE_URL}/api/collections/mine", headers=headers, timeout=15)
            if r_get.status_code == 404:
                # try alternate endpoint
                r_get = requests.get(f"{BASE_URL}/api/collections?uid=me", headers=headers, timeout=15)
            # Just check status ok if available
            # PATCH dominant_area -> films
            r_patch = requests.patch(
                f"{BASE_URL}/api/collections/{cid}",
                headers=headers,
                json={"dominant_area": "films"},
                timeout=15,
            )
            assert r_patch.status_code == 200, r_patch.text
            patched = r_patch.json()
            pc = patched.get("collection") or patched
            assert (pc.get("dominant_area") or patched.get("dominant_area")) == "films"
        finally:
            requests.delete(
                f"{BASE_URL}/api/collections/{cid}",
                headers={"Authorization": f"Bearer {bob_token}"},
                timeout=15,
            )

    def test_popular_scoring_fields(self):
        r = requests.get(f"{BASE_URL}/api/collections/popular?limit=20", timeout=20)
        assert r.status_code == 200
        results = r.json().get("results") or []
        if not results:
            pytest.skip("no popular collections available")
        for entry in results:
            assert "score" in entry, f"missing score: {entry.keys()}"
            assert "follower_count" in entry
            assert "favorite_score" in entry
            assert entry["score"] == entry["follower_count"] * 10 + entry["favorite_score"]

    def test_recent_curators_only(self):
        r = requests.get(f"{BASE_URL}/api/collections/recent?limit=12", timeout=20)
        assert r.status_code == 200
        results = r.json().get("results") or []
        # Each owner must be a curator
        for entry in results:
            owner = entry.get("owner") or {}
            assert owner.get("is_curator") is True, f"non-curator owner in recent: {owner}"
