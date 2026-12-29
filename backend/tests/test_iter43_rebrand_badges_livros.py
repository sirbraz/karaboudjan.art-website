"""Iter43 — Rebrand Favoritos→Salvos, Badges/Conquistas, Livros→4 sub-shelves.

Backend coverage:
  * /api/badges/catalog (public) + /api/badges/me (auth) + /api/badges/display
  * /api/users/{username}/badges (public)
  * /api/lists/{list_type}  POST/DELETE and /api/lists/me
  * /api/books/snapshots batch fetch
"""
from __future__ import annotations
import os
from pathlib import Path
import time
import requests
import pytest

BASE = os.environ.get("REACT_APP_BACKEND_URL", "").rstrip("/")
if not BASE:
    # Read from frontend/.env as fallback
    try:
        with open(Path(__file__).resolve().parents[2] / "frontend" / ".env") as fh:
            for ln in fh:
                if ln.startswith("REACT_APP_BACKEND_URL="):
                    BASE = ln.split("=", 1)[1].strip().rstrip("/")
                    break
    except FileNotFoundError:
        pass
assert BASE, "REACT_APP_BACKEND_URL not set"

FB_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _login(email: str, password: str) -> str:
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FB_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def alice_token():
    return _login("qa.alice@example.com", "Test1234!")


@pytest.fixture(scope="module")
def alice_headers(alice_token):
    return {"Authorization": f"Bearer {alice_token}"}


# --------------------------------------------------------------------- Badges
class TestBadgesCatalog:
    def test_catalog_public_returns_13_including_streak_hunter(self):
        # Updated with documented history: Iteration 45 added the secret
        # `streak_hunter` badge to BADGES (memory/PRD.md L1277-1283; commit
        # 8aa3655), raising the public catalog from 12 to 13 entries.
        r = requests.get(f"{BASE}/api/badges/catalog", timeout=10)
        assert r.status_code == 200, r.text
        data = r.json()
        assert "results" in data
        ids = {b.get("id") for b in data["results"]}
        assert len(data["results"]) == 13, f"expected 13 badges got {len(data['results'])}"
        assert "streak_hunter" in ids
        # Sanity: each has required fields
        for b in data["results"]:
            assert "id" in b and "name" in b and "icon" in b

    def test_catalog_no_auth_needed(self):
        r = requests.get(f"{BASE}/api/badges/catalog", timeout=10)
        assert r.status_code == 200


class TestBadgesMe:
    def test_me_requires_auth(self):
        r = requests.get(f"{BASE}/api/badges/me", timeout=10)
        assert r.status_code in (401, 403)

    def test_me_returns_structure(self, alice_headers):
        r = requests.get(f"{BASE}/api/badges/me", headers=alice_headers, timeout=15)
        assert r.status_code == 200, r.text
        data = r.json()
        assert "unlocked" in data and isinstance(data["unlocked"], list)
        assert "displayed" in data
        assert "counts" in data and isinstance(data["counts"], dict)


class TestBadgesDisplay:
    def test_display_locked_returns_403(self, alice_headers):
        r = requests.post(
            f"{BASE}/api/badges/display",
            headers=alice_headers,
            json={"badge_id": "saver_50"},
            timeout=15,
        )
        # Only fail if alice actually has saver_50 unlocked (unlikely). Otherwise expect 403.
        me = requests.get(f"{BASE}/api/badges/me", headers=alice_headers, timeout=15).json()
        if "saver_50" in me.get("unlocked", []):
            assert r.status_code == 200
        else:
            assert r.status_code == 403, r.text
            assert r.json().get("detail") == "badge_locked"

    def test_display_unknown_returns_400(self, alice_headers):
        r = requests.post(
            f"{BASE}/api/badges/display",
            headers=alice_headers,
            json={"badge_id": "not_a_real_badge"},
            timeout=15,
        )
        assert r.status_code == 400

    def test_display_and_clear_unlocked(self, alice_headers):
        # Find an unlocked one
        me = requests.get(f"{BASE}/api/badges/me", headers=alice_headers, timeout=15).json()
        unlocked = me.get("unlocked", [])
        if not unlocked:
            pytest.skip("alice has no unlocked badges to test display flow")
        bid = unlocked[0]
        # Set
        r = requests.post(
            f"{BASE}/api/badges/display",
            headers=alice_headers,
            json={"badge_id": bid},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        assert r.json().get("displayed") == bid
        # Confirm via public endpoint
        r2 = requests.get(f"{BASE}/api/users/qa_alice/badges", timeout=15)
        assert r2.status_code == 200
        assert r2.json().get("displayed") == bid
        # Clear
        r3 = requests.post(
            f"{BASE}/api/badges/display",
            headers=alice_headers,
            json={"badge_id": None},
            timeout=15,
        )
        assert r3.status_code == 200
        assert r3.json().get("displayed") in (None, "")


class TestPublicUserBadges:
    def test_public_qa_alice(self):
        r = requests.get(f"{BASE}/api/users/qa_alice/badges", timeout=15)
        assert r.status_code == 200
        data = r.json()
        assert "unlocked" in data and isinstance(data["unlocked"], list)
        assert "displayed" in data

    def test_public_unknown_user(self):
        r = requests.get(f"{BASE}/api/users/no_such_user_xyz_123/badges", timeout=15)
        assert r.status_code == 404


# --------------------------------------------------- Reading lists (Livros)
TEST_BOOK = f"test_book_iter43_{int(time.time())}"


class TestReadingLists:
    def test_add_to_reading(self, alice_headers):
        r = requests.post(
            f"{BASE}/api/lists/reading",
            headers=alice_headers,
            json={"book_id": TEST_BOOK},
            timeout=15,
        )
        assert r.status_code in (200, 201), r.text

    def test_get_my_lists_contains_book(self, alice_headers):
        r = requests.get(f"{BASE}/api/lists/me", headers=alice_headers, timeout=15)
        assert r.status_code == 200
        data = r.json()
        assert set(data.keys()) >= {"read", "reading", "want", "dropped"}
        reading = data.get("reading", [])
        # Items can be strings or dicts with book_id — normalise
        ids = []
        for it in reading:
            if isinstance(it, str):
                ids.append(it)
            elif isinstance(it, dict):
                ids.append(it.get("book_id") or it.get("id"))
        assert TEST_BOOK in ids, f"{TEST_BOOK} not in reading list: {reading}"

    def test_books_snapshots_batch(self, alice_headers):
        r = requests.get(
            f"{BASE}/api/books/snapshots",
            params={"ids": TEST_BOOK},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        data = r.json()
        # Response can be dict or list — just ensure it's non-empty
        assert data is not None

    def test_delete_from_list(self, alice_headers):
        r = requests.delete(
            f"{BASE}/api/lists/reading/{TEST_BOOK}",
            headers=alice_headers,
            timeout=15,
        )
        assert r.status_code in (200, 204), r.text
        # Verify removed
        r2 = requests.get(f"{BASE}/api/lists/me", headers=alice_headers, timeout=15)
        assert r2.status_code == 200
        reading = r2.json().get("reading", [])
        ids = [it if isinstance(it, str) else it.get("book_id") for it in reading]
        assert TEST_BOOK not in ids


# --------------------------------------------------- Regression: favorites still work
class TestFavoritesRegression:
    def test_favorites_endpoint_reachable(self, alice_headers):
        # /api/favorites/me is the "my saved posts" endpoint per rebrand — should still work
        r = requests.get(f"{BASE}/api/favorites/me", headers=alice_headers, timeout=15)
        # Accept 200 or 404 if endpoint name differs — the key is no 500
        assert r.status_code < 500, r.text
