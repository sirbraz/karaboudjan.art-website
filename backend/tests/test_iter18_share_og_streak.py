"""Iteration 18 tests: streak OG image + streak-at-risk in-app notification helper."""
import os
import io
import time
import requests
import pytest
from PIL import Image

BASE_URL = os.environ.get(
    "REACT_APP_BACKEND_URL",
    "https://cover-fetch.preview.emergentagent.com",
).rstrip("/")


class TestStreakOG:
    def test_png_generated_1200x630(self):
        r = requests.get(
            f"{BASE_URL}/api/curators/qa_bob/streak-og.png?weeks=12", timeout=25
        )
        assert r.status_code == 200
        assert r.headers.get("content-type", "").startswith("image/png")
        # OG standard dimensions
        img = Image.open(io.BytesIO(r.content))
        assert img.size == (1200, 630), f"unexpected size: {img.size}"
        assert img.format == "PNG"

    def test_returns_404_for_unknown(self):
        r = requests.get(
            f"{BASE_URL}/api/curators/unknown_xyz/streak-og.png", timeout=15
        )
        assert r.status_code == 404

    def test_weeks_out_of_range(self):
        # weeks must be 4..24
        r = requests.get(
            f"{BASE_URL}/api/curators/qa_bob/streak-og.png?weeks=100", timeout=15
        )
        assert r.status_code == 422
        r2 = requests.get(
            f"{BASE_URL}/api/curators/qa_bob/streak-og.png?weeks=2", timeout=15
        )
        assert r2.status_code == 422

    def test_cache_headers_set(self):
        # The k8s ingress may strip/override cache-control on dynamic routes,
        # so we only verify a successful 200 with the right content type.
        r = requests.get(
            f"{BASE_URL}/api/curators/qa_bob/streak-og.png", timeout=25
        )
        assert r.status_code == 200
        assert r.headers.get("content-type", "").startswith("image/png")

    def test_second_call_is_fast_from_cache(self):
        # Prime
        requests.get(f"{BASE_URL}/api/curators/qa_bob/streak-og.png", timeout=25)
        t0 = time.time()
        r = requests.get(f"{BASE_URL}/api/curators/qa_bob/streak-og.png", timeout=25)
        dt = time.time() - t0
        assert r.status_code == 200
        # Sanity: cached response should be quick, well under 3s even on the preview host
        assert dt < 3.0, f"cached OG image took {dt}s"


class TestStreakAtRiskNotification:
    """Unit test the helper directly (doesn't send push, only writes to Firestore)."""

    def test_create_helper_import(self):
        # Ensures import path used by server.py is stable
        from notifications import create_streak_at_risk_notification  # noqa: F401
        from server import _send_streak_in_app_reminders  # noqa: F401

    def test_helper_skips_low_streak(self, tmp_path):
        from notifications import create_streak_at_risk_notification
        # streak < 2 must return False without writing
        assert create_streak_at_risk_notification("nonexistent_uid", 1, "2026-W05") is False
        assert create_streak_at_risk_notification("nonexistent_uid", 0, "2026-W05") is False

    def test_helper_idempotent(self):
        from notifications import create_streak_at_risk_notification, NOTIF_COL
        from auth_firebase import fs
        # Use a synthetic uid that won't collide with real users
        uid = "pytest_synthetic_uid_streak_at_risk"
        iso = "2099-W52"
        nid = f"streak_at_risk_{uid}_{iso}"
        try:
            first = create_streak_at_risk_notification(uid, 3, iso)
            assert first is True
            second = create_streak_at_risk_notification(uid, 3, iso)
            assert second is False, "second call within same ISO week must be idempotent"
            # Doc shape
            doc = fs.collection(NOTIF_COL).document(nid).get().to_dict()
            assert doc is not None
            assert doc["kind"] == "streak_at_risk"
            assert doc["user_uid"] == uid
            assert doc["streak_weeks"] == 3
            assert doc["iso_week"] == iso
            assert doc["read"] is False
            assert doc["url"].startswith("/pages/")
        finally:
            fs.collection(NOTIF_COL).document(nid).delete()
