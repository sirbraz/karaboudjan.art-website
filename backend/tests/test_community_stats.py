"""Community stats endpoint — public counters."""
from __future__ import annotations
import os
from pathlib import Path
import requests

BASE = os.environ.get("REACT_APP_BACKEND_URL", "").rstrip("/")
if not BASE:
    with open(Path(__file__).resolve().parents[2] / "frontend" / ".env") as fh:
        for ln in fh:
            if ln.startswith("REACT_APP_BACKEND_URL="):
                BASE = ln.split("=", 1)[1].strip().rstrip("/")
                break
assert BASE


class TestCommunityStats:
    def test_returns_expected_keys(self):
        r = requests.get(f"{BASE}/api/community/stats", timeout=15)
        assert r.status_code == 200
        d = r.json()
        for k in ("curators", "posts", "collections", "comments", "generated_at"):
            assert k in d, f"missing key {k}"

    def test_counts_are_non_negative_or_null(self):
        r = requests.get(f"{BASE}/api/community/stats", timeout=15)
        d = r.json()
        for k in ("curators", "posts", "collections", "comments"):
            v = d[k]
            # Null is allowed (aggregation failure fallback), but if present it
            # must be a non-negative int.
            assert v is None or (isinstance(v, int) and v >= 0), \
                f"invalid count for {k}: {v!r}"

    def test_cache_reuses_across_requests(self):
        """Two requests within the 5-min window should return the same
        generated_at (server-side cache is hit)."""
        r1 = requests.get(f"{BASE}/api/community/stats", timeout=15).json()
        r2 = requests.get(f"{BASE}/api/community/stats", timeout=15).json()
        assert r1["generated_at"] == r2["generated_at"], \
            "cache should return the same generated_at for back-to-back calls"

    def test_at_least_one_metric_is_populated(self):
        """qa_alice exists in every env, so at least `curators` should be >= 1."""
        r = requests.get(f"{BASE}/api/community/stats", timeout=15).json()
        assert (r.get("curators") or 0) >= 1
