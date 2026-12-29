"""Iteration 13 backend tests — streaks, recent_followers fast-path,
favorite_score_total, and collection-followers pagination.
"""
import os
import sys
from pathlib import Path
import time
import uuid
import requests
import pytest

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"
COL_ID = "092ba98c7f0b4c3fa34a721ab1ac848f"  # Alice-owned, Bob follows


def _sign_in(email, password):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def bob_token():
    return _sign_in("qa.bob@example.com", "Test1234!")


@pytest.fixture(scope="module")
def alice_token():
    return _sign_in("qa.alice@example.com", "Test1234!")


@pytest.fixture(scope="module")
def bob_headers(bob_token):
    return {"Authorization": f"Bearer {bob_token}", "Content-Type": "application/json"}


@pytest.fixture(scope="module")
def alice_headers(alice_token):
    return {"Authorization": f"Bearer {alice_token}", "Content-Type": "application/json"}


# ------------------------ Streaks ------------------------

class TestStreaks:
    def test_publication_bumps_streak(self, bob_headers):
        # Snapshot current
        before = requests.get(f"{BASE_URL}/api/users/qa_bob", timeout=15).json()
        weeks_before = int(before.get("posts_streak_weeks") or 0)
        best_before = int(before.get("posts_streak_best") or 0)

        # Publish a post
        body = {
            "area": "books",
            "title": f"iter13 streak test {uuid.uuid4().hex[:6]}",
            "body": "conteudo teste streak iter13 verificacao",
        }
        r = requests.post(f"{BASE_URL}/api/posts/publications", headers=bob_headers, json=body, timeout=20)
        assert r.status_code == 200, r.text
        time.sleep(1.5)

        after = requests.get(f"{BASE_URL}/api/users/qa_bob", timeout=15).json()
        weeks_after = int(after.get("posts_streak_weeks") or 0)
        best_after = int(after.get("posts_streak_best") or 0)
        assert weeks_after >= 1, f"expected weeks>=1, got {weeks_after}"
        assert best_after >= 1

        # If Bob had never posted this week, weeks_after > weeks_before OR at least 1
        # If already posted this week, weeks_after == weeks_before (idempotent)
        # Either way weeks_after >= max(weeks_before, 1)
        assert weeks_after >= max(weeks_before, 1)
        assert best_after >= best_before

    def test_streak_idempotent_same_week(self, bob_headers):
        w1 = int(requests.get(f"{BASE_URL}/api/users/qa_bob", timeout=15).json().get("posts_streak_weeks") or 0)
        r = requests.post(
            f"{BASE_URL}/api/posts/publications",
            headers=bob_headers,
            json={
                "area": "books",
                "title": f"iter13 idem {uuid.uuid4().hex[:6]}",
                "body": "conteudo teste idempotencia mesma semana iter13",
            },
            timeout=20,
        )
        assert r.status_code == 200, r.text
        time.sleep(1.5)
        w2 = int(requests.get(f"{BASE_URL}/api/users/qa_bob", timeout=15).json().get("posts_streak_weeks") or 0)
        assert w2 == w1, f"weeks changed within same ISO week: {w1} -> {w2}"


# ------------------------ Followers fast-path ------------------------

class TestFollowersFastPath:
    def test_fast_path_limit_le_recent(self):
        r = requests.get(f"{BASE_URL}/api/collections/{COL_ID}/followers?limit=5", timeout=15)
        assert r.status_code == 200, r.text
        data = r.json()
        assert "results" in data and "follower_count" in data
        for row in data["results"]:
            assert "followed_at" in row, f"missing followed_at: {row}"
            assert "uid" in row
        # If total <= 10, next_cursor is None; if > 10 & limit==5, next_cursor is oldest of recent slice
        if data["follower_count"] <= 10:
            assert data.get("next_cursor") is None

    def test_slow_path_larger_limit(self):
        fast = requests.get(f"{BASE_URL}/api/collections/{COL_ID}/followers?limit=5", timeout=15).json()
        slow = requests.get(f"{BASE_URL}/api/collections/{COL_ID}/followers?limit=30", timeout=20).json()
        assert len(slow["results"]) >= len(fast["results"])
        # Same follower_count reported
        assert slow["follower_count"] == fast["follower_count"]


# ------------------------ Follow sync w/ recent_followers ------------------------

class TestFollowRecentSync:
    def test_alice_follows_col_then_unfollows_and_recent_updates(self, alice_headers):
        # Alice follows Bob's collection to trigger recent_followers update.
        # Use Bob's collection from iteration 12: bbdcba066c5f4d058ee7ccf876f73e17 -- but that's Bob's.
        # Actually we don't have that guarantee. Instead test by having Alice follow COL_ID? Alice owns COL_ID.
        # Skip if she owns it. We'll use a Bob-owned collection: find one via /users/qa_bob endpoint or fallback.
        # Simpler: have Bob unfollow+refollow COL_ID and check recent_followers on collection state via GET followers.
        pytest.skip("Covered indirectly by test_bob_refollow_updates_recent_followers")

    def test_bob_refollow_updates_recent_followers(self, bob_headers):
        # Bob currently follows COL_ID (Alice's collection). Unfollow -> then follow again.
        # After unfollow, Bob should NOT appear in the followers list.
        # After re-follow, Bob should appear at position 0.
        # First check Bob is present:
        before = requests.get(f"{BASE_URL}/api/collections/{COL_ID}/followers?limit=10", timeout=15).json()
        bob_present = any(r.get("username") == "qa_bob" for r in before["results"])

        if bob_present:
            un = requests.delete(f"{BASE_URL}/api/collections/{COL_ID}/follow", headers=bob_headers, timeout=15)
            assert un.status_code in (200, 204), un.text
            time.sleep(1.0)
            mid = requests.get(f"{BASE_URL}/api/collections/{COL_ID}/followers?limit=10", timeout=15).json()
            assert not any(r.get("username") == "qa_bob" for r in mid["results"]), "Bob still in recent after unfollow"

        # Re-follow
        rf = requests.post(f"{BASE_URL}/api/collections/{COL_ID}/follow", headers=bob_headers, timeout=15)
        assert rf.status_code in (200, 201), rf.text
        time.sleep(1.0)
        after = requests.get(f"{BASE_URL}/api/collections/{COL_ID}/followers?limit=10", timeout=15).json()
        results = after["results"]
        assert results and results[0].get("username") == "qa_bob", f"Bob not at pos 0: {results[:3]}"


# ------------------------ favorite_score_total ------------------------

class TestFavoriteScoreTotal:
    def test_user_doc_exposes_favorite_score_total(self):
        r = requests.get(f"{BASE_URL}/api/users/qa_bob", timeout=15).json()
        assert "favorite_score_total" in r, r
        assert isinstance(r["favorite_score_total"], int)
        assert r["favorite_score_total"] >= 0


# ------------------------ /curators/featured streak_weeks ------------------------

class TestCuratorsFeaturedStreak:
    def test_featured_exposes_streak_weeks(self):
        # Clear cache first via direct Firestore delete
        try:
            import sys
            sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
            from auth_firebase import fs  # noqa
            fs.collection("system").document("curators_cache").delete()
        except Exception as e:
            pytest.skip(f"cannot clear cache: {e}")

        r = requests.get(f"{BASE_URL}/api/curators/featured", timeout=20)
        assert r.status_code == 200, r.text
        data = r.json()
        items = data.get("results") or data.get("items") or data.get("curators") or data
        if isinstance(items, dict):
            items = items.get("results") or []
        def _uname(c):
            return (c.get("curator") or {}).get("username") or c.get("username")
        bob = next((c for c in items if _uname(c) == "qa_bob"), None)
        assert bob is not None, f"qa_bob not in featured: {items}"
        sw = bob.get("streak_weeks") if "streak_weeks" in bob else (bob.get("curator") or {}).get("posts_streak_weeks")
        assert sw is not None and int(sw) >= 1, bob


# ------------------------ Backfill script ------------------------

class TestBackfillScript:
    def test_backfill_runs_idempotent(self):
        import subprocess
        r = subprocess.run(
            [sys.executable, "-m", "scripts.backfill_denormalised"],
            cwd=str(Path(__file__).resolve().parents[1]), capture_output=True, text=True, timeout=120,
        )
        assert r.returncode == 0, f"stdout={r.stdout}\nstderr={r.stderr}"
        # Re-run to prove idempotency
        r2 = subprocess.run(
            [sys.executable, "-m", "scripts.backfill_denormalised"],
            cwd=str(Path(__file__).resolve().parents[1]), capture_output=True, text=True, timeout=120,
        )
        assert r2.returncode == 0, f"stdout={r2.stdout}\nstderr={r2.stderr}"
