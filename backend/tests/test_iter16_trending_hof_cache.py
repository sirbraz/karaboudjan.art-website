"""Iteration 16 backend tests: /posts/trending + /curators/hall-of-fame cache flag."""
import os
from datetime import datetime, timedelta, timezone
import requests

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")


class TestTrending:
    def test_trending_limit_3(self):
        r = requests.get(f"{BASE_URL}/api/posts/trending?limit=3", timeout=15)
        assert r.status_code == 200
        data = r.json()
        assert "results" in data
        results = data["results"]
        assert isinstance(results, list)
        assert len(results) <= 3
        scores = [p["engagement_score"] for p in results]
        assert scores == sorted(scores, reverse=True), f"not sorted DESC: {scores}"
        cutoff = datetime.now(timezone.utc) - timedelta(days=7)
        for p in results:
            assert p["is_trending"] is True
            assert p["engagement_score"] > 0
            created = datetime.fromisoformat(p["created_at"].replace("Z", "+00:00"))
            assert created >= cutoff, f"post {p['id']} older than 7 days"

    def test_trending_limit_10_caps_positive_engagement(self):
        r = requests.get(f"{BASE_URL}/api/posts/trending?limit=10", timeout=15)
        assert r.status_code == 200
        results = r.json()["results"]
        assert len(results) <= 10
        for p in results:
            assert p["engagement_score"] > 0

    def test_trending_not_shadowed_by_post_id(self):
        # /posts/trending must resolve to trending endpoint, not 404 from {post_id}
        r = requests.get(f"{BASE_URL}/api/posts/trending?limit=3", timeout=15)
        assert r.status_code == 200
        j = r.json()
        assert "results" in j, "shape suggests /posts/{post_id} route shadowed trending"


class TestHallOfFameCache:
    def test_hof_returns_cached_flag(self):
        r = requests.get(f"{BASE_URL}/api/curators/hall-of-fame", timeout=20)
        assert r.status_code == 200
        d = r.json()
        assert "cached" in d
        assert isinstance(d["cached"], bool)
        assert "results" in d

    def test_hof_second_call_cached_true(self):
        # Two consecutive calls; cache is already warm after first request in test above
        r1 = requests.get(f"{BASE_URL}/api/curators/hall-of-fame", timeout=20).json()
        r2 = requests.get(f"{BASE_URL}/api/curators/hall-of-fame", timeout=20).json()
        assert r2["cached"] is True, f"second call should be cached; got {r2['cached']}"
        # results shape stable
        assert r1["results"] == r2["results"]
