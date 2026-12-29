"""Iter12 — curators/featured endpoint + collections followers cursor pagination."""
import os
from pathlib import Path
import requests
import pytest

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _login(email, password):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def bob_token():
    return _login("qa.bob@example.com", "Test1234!")


@pytest.fixture(scope="module")
def alice_token():
    return _login("qa.alice@example.com", "Test1234!")


def _clear_curators_cache():
    """Delete Firestore cache doc to force cached:false."""
    try:
        import sys
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        from auth_firebase import fs
        fs.collection("system").document("curators_cache").delete()
    except Exception as e:
        print(f"cache clear failed: {e}")


# ---------- Curators featured ----------

class TestCuratorsFeatured:
    def test_featured_shape_and_cache(self):
        _clear_curators_cache()
        r1 = requests.get(f"{BASE_URL}/api/curators/featured?limit=12", timeout=30)
        assert r1.status_code == 200, r1.text
        d1 = r1.json()
        assert "results" in d1 and isinstance(d1["results"], list)
        assert d1["cached"] is False
        # Bob should be in results
        usernames = [(r.get("curator") or {}).get("username") for r in d1["results"]]
        assert "qa_bob" in usernames, f"qa_bob missing from featured curators. Got: {usernames}"
        # Alice should NOT be (she's not a curator)
        assert "qa_alice" not in usernames, "qa_alice appears but is not a curator"
        # Shape validation for Bob's entry
        bob = next(r for r in d1["results"] if r["curator"]["username"] == "qa_bob")
        for key in ("curator", "score", "recent_posts_30d", "favorite_score_total", "vote_score_total", "top_collection", "top_collection_preview", "top_voted_post"):
            assert key in bob, f"missing field {key}"
        # vote_score_total must be an int (can be negative)
        assert isinstance(bob["vote_score_total"], int), f"vote_score_total not int: {bob['vote_score_total']}"
        # top_voted_post should be either None or a dict with proper post fields
        for entry in d1["results"]:
            tvp = entry.get("top_voted_post")
            if tvp is not None:
                assert "id" in tvp and "title" in tvp and "vote_score" in tvp, (
                    f"top_voted_post malformed for {entry['curator'].get('username')}: {tvp}"
                )
        assert isinstance(bob["top_collection_preview"], list)

        # Second call should be cached
        r2 = requests.get(f"{BASE_URL}/api/curators/featured?limit=12", timeout=30)
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2["cached"] is True, "second call should be cached"

    def test_area_filter_books(self):
        r = requests.get(f"{BASE_URL}/api/curators/featured?area=books&limit=12", timeout=20)
        assert r.status_code == 200
        d = r.json()
        for entry in d["results"]:
            areas = entry["curator"].get("curator_areas") or []
            assert "books" in areas, f"curator {entry['curator'].get('username')} area filter failed: {areas}"

    def test_area_filter_films(self):
        r = requests.get(f"{BASE_URL}/api/curators/featured?area=films&limit=12", timeout=20)
        assert r.status_code == 200
        for entry in r.json()["results"]:
            assert "films" in (entry["curator"].get("curator_areas") or [])

    def test_area_filter_invalid_returns_422(self):
        r = requests.get(f"{BASE_URL}/api/curators/featured?area=music", timeout=15)
        assert r.status_code == 422


# ---------- Collection followers cursor pagination ----------

class TestFollowersCursor:
    @pytest.fixture(scope="class")
    def alice_col_id(self, alice_token):
        # find a collection owned by Alice
        r = requests.get(
            f"{BASE_URL}/api/collections/me",
            headers={"Authorization": f"Bearer {alice_token}"},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        cols = r.json().get("results") or r.json().get("collections") or r.json()
        if isinstance(cols, dict):
            cols = cols.get("results", [])
        assert len(cols) > 0, "Alice has no collections"
        return cols[0]["id"]

    def test_followers_default(self, alice_col_id):
        r = requests.get(f"{BASE_URL}/api/collections/{alice_col_id}/followers", timeout=15)
        assert r.status_code == 200
        d = r.json()
        assert "results" in d and "next_cursor" in d and "follower_count" in d

    def test_followers_cursor_pagination(self, alice_col_id, bob_token):
        # Ensure Bob follows the collection
        requests.post(
            f"{BASE_URL}/api/collections/{alice_col_id}/follow",
            headers={"Authorization": f"Bearer {bob_token}"},
            timeout=15,
        )
        future = "2999-01-01T00:00:00+00:00"
        r = requests.get(
            f"{BASE_URL}/api/collections/{alice_col_id}/followers?limit=1&before={future}",
            timeout=15,
        )
        assert r.status_code == 200
        d = r.json()
        assert len(d["results"]) <= 1
        # If total > 1, next_cursor should be set
        if d["follower_count"] > 1:
            assert d["next_cursor"] is not None, "expected next_cursor when more followers exist"
            # Second page using cursor
            r2 = requests.get(
                f"{BASE_URL}/api/collections/{alice_col_id}/followers?limit=10&before={d['next_cursor']}",
                timeout=15,
            )
            assert r2.status_code == 200
            d2 = r2.json()
            # All items must be strictly older than cursor
            for item in d2["results"]:
                assert (item.get("followed_at") or "") < d["next_cursor"]
        else:
            # only 0 or 1 follower — next_cursor should be None
            assert d["next_cursor"] is None

    def test_followers_before_exhausted(self, alice_col_id):
        # very old cursor → no results
        past = "1990-01-01T00:00:00+00:00"
        r = requests.get(
            f"{BASE_URL}/api/collections/{alice_col_id}/followers?limit=10&before={past}",
            timeout=15,
        )
        assert r.status_code == 200
        d = r.json()
        assert d["results"] == []
        assert d["next_cursor"] is None
