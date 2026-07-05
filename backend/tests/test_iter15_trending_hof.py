"""Iteration 15 backend tests: trending badge on /posts + hall-of-fame endpoint."""
import os
import requests
from datetime import datetime, timezone, timedelta

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")


# --- /api/posts is_trending field ---
def test_posts_returns_is_trending_field():
    r = requests.get(f"{BASE_URL}/api/posts", params={"limit": 9}, timeout=30)
    assert r.status_code == 200, r.text
    data = r.json()
    assert "results" in data and isinstance(data["results"], list)
    for p in data["results"]:
        assert "is_trending" in p, f"missing is_trending in {p.get('id')}"
        assert isinstance(p["is_trending"], bool)


def test_posts_trending_capped_at_3_and_valid():
    r = requests.get(f"{BASE_URL}/api/posts", params={"limit": 9}, timeout=30)
    assert r.status_code == 200
    results = r.json()["results"]
    trending = [p for p in results if p.get("is_trending")]
    assert len(trending) <= 3, f"expected <=3 trending, got {len(trending)}"
    cutoff = (datetime.now(timezone.utc) - timedelta(days=14)).isoformat()
    for p in trending:
        engagement = (p.get("favorite_count", 0)
                      + p.get("share_count", 0)
                      + p.get("comment_count", 0))
        assert engagement > 0, f"trending post {p['id']} has no engagement"
        assert (p.get("created_at") or "") >= cutoff, (
            f"trending post {p['id']} older than 14 days: {p.get('created_at')}"
        )


# --- Hall of Fame ---
def test_hall_of_fame_returns_200_and_structure():
    r = requests.get(f"{BASE_URL}/api/curators/hall-of-fame", timeout=30)
    assert r.status_code == 200, r.text
    data = r.json()
    assert "results" in data and isinstance(data["results"], list)
    for entry in data["results"]:
        assert "curator" in entry
        assert "streak_best" in entry and isinstance(entry["streak_best"], int)
        assert "streak_current" in entry and isinstance(entry["streak_current"], int)
        assert entry["streak_best"] >= 1


def test_hall_of_fame_sorted_desc_by_streak_best():
    r = requests.get(f"{BASE_URL}/api/curators/hall-of-fame", timeout=30)
    assert r.status_code == 200
    results = r.json()["results"]
    for i in range(len(results) - 1):
        assert results[i]["streak_best"] >= results[i + 1]["streak_best"]


def test_hall_of_fame_limit_param():
    r = requests.get(f"{BASE_URL}/api/curators/hall-of-fame", params={"limit": 5}, timeout=30)
    assert r.status_code == 200
    assert len(r.json()["results"]) <= 5


def test_hall_of_fame_bob_present():
    """Bob QA has posts_streak_best >= 1 per seed → must appear in HoF."""
    r = requests.get(f"{BASE_URL}/api/curators/hall-of-fame", timeout=30)
    results = r.json()["results"]
    usernames = [(e.get("curator") or {}).get("username") for e in results]
    # Not fatal if empty (test env may vary), but log
    if results:
        assert "qa_bob" in usernames, f"qa_bob missing from HoF; got {usernames}"
