"""
test_iter46_moderation_report.py — Public moderation report from admin_audit.
"""
from __future__ import annotations
import os
import pytest
import requests

BASE = os.environ.get("BASE_URL", "http://localhost:8001")


class TestModerationReportEndpoint:
    def test_endpoint_is_public(self):
        r = requests.get(f"{BASE}/api/moderation/report?months=3", timeout=15)
        assert r.status_code == 200

    def test_response_shape(self):
        r = requests.get(f"{BASE}/api/moderation/report?months=6", timeout=15)
        assert r.status_code == 200
        body = r.json()
        assert "months" in body
        assert "totals" in body
        assert "generated_at" in body
        assert "notes" in body
        assert len(body["months"]) == 6

    def test_month_shape(self):
        r = requests.get(f"{BASE}/api/moderation/report?months=2", timeout=15)
        body = r.json()
        for b in body["months"]:
            assert "month" in b
            assert "posts_purged" in b
            assert "posts_archived" in b
            assert "posts_restored" in b
            assert "posts_unarchived" in b
            assert "posts_edited_by_admin" in b
            assert "posts_purged_expired" in b
            # month is YYYY-MM
            assert len(b["month"]) == 7

    def test_no_sensitive_data(self):
        """The public payload must contain no titles, uids, or admin identity."""
        r = requests.get(f"{BASE}/api/moderation/report?months=12", timeout=15)
        raw = r.text.lower()
        # These would leak if we ever added the fields by accident.
        forbidden_substrings = ["admin_uid", "admin_username", "author_uid",
                                 "author_username", "target_id", "meta", "title"]
        for s in forbidden_substrings:
            assert s not in raw, f"public report leaks '{s}': keep aggregates only"

    def test_totals_sum_matches_months(self):
        r = requests.get(f"{BASE}/api/moderation/report?months=12", timeout=15)
        body = r.json()
        # sanity check the totals aggregation
        for key in ("posts_purged", "posts_archived", "posts_restored",
                    "posts_unarchived", "posts_edited_by_admin",
                    "posts_purged_expired", "actions_other"):
            expected = sum(m.get(key, 0) for m in body["months"])
            assert body["totals"][key] == expected, f"total mismatch for {key}"

    @pytest.mark.parametrize("bad_months", [0, 37, -1])
    def test_bounds(self, bad_months):
        r = requests.get(f"{BASE}/api/moderation/report?months={bad_months}", timeout=15)
        assert r.status_code == 422
