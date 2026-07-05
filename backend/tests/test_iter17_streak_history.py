"""Iteration 17 tests: /curators/{username}/streak-history + gallery/curator UI backends."""
import os
import requests

BASE_URL = os.environ.get(
    "REACT_APP_BACKEND_URL",
    "https://cover-fetch.preview.emergentagent.com",
).rstrip("/")


class TestStreakHistory:
    def test_valid_curator_returns_history(self):
        r = requests.get(
            f"{BASE_URL}/api/curators/qa_bob/streak-history?weeks=12", timeout=20
        )
        assert r.status_code == 200
        d = r.json()
        # top-level shape
        for key in (
            "curator", "current", "best",
            "favorite_score_total", "weeks", "last_iso_week",
        ):
            assert key in d, f"missing key: {key}"

        # curator payload has expected fields
        c = d["curator"]
        assert c["username"] == "qa_bob"
        assert c["is_curator"] is True

        # weeks array is exactly 12 entries, ordered oldest -> newest
        weeks = d["weeks"]
        assert isinstance(weeks, list)
        assert len(weeks) == 12
        for w in weeks:
            assert "iso_week" in w and isinstance(w["iso_week"], str)
            assert "count" in w and isinstance(w["count"], int)
            assert w["count"] >= 0
            assert "start_date" in w
        # Chronological order by iso_week key
        keys = [w["iso_week"] for w in weeks]
        assert keys == sorted(keys), f"weeks not sorted asc: {keys}"

    def test_default_weeks_param(self):
        r = requests.get(f"{BASE_URL}/api/curators/qa_bob/streak-history", timeout=20)
        assert r.status_code == 200
        assert len(r.json()["weeks"]) == 12

    def test_custom_weeks_range(self):
        r = requests.get(
            f"{BASE_URL}/api/curators/qa_bob/streak-history?weeks=6", timeout=20
        )
        assert r.status_code == 200
        assert len(r.json()["weeks"]) == 6

    def test_weeks_out_of_range(self):
        # weeks must be 4..52
        r = requests.get(
            f"{BASE_URL}/api/curators/qa_bob/streak-history?weeks=999", timeout=20
        )
        assert r.status_code == 422
        r2 = requests.get(
            f"{BASE_URL}/api/curators/qa_bob/streak-history?weeks=1", timeout=20
        )
        assert r2.status_code == 422

    def test_unknown_curator_404(self):
        r = requests.get(
            f"{BASE_URL}/api/curators/definitely_not_here_zzz/streak-history",
            timeout=20,
        )
        assert r.status_code == 404

    def test_invalid_username_404(self):
        # 2-char username fails validation
        r = requests.get(
            f"{BASE_URL}/api/curators/ab/streak-history", timeout=20
        )
        assert r.status_code == 404
