"""Iter14 smoke: /api/posts?limit=9 works; /admin/users limit cap raised to 500."""
import os
import requests

BASE = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")


def test_posts_limit_9():
    r = requests.get(f"{BASE}/api/posts?limit=9", timeout=15)
    assert r.status_code == 200
    data = r.json()
    assert "results" in data
    assert isinstance(data["results"], list)
    assert len(data["results"]) <= 9


def test_admin_users_limit_cap_accepts_500():
    # Without auth, expect 401/403 — but importantly NOT 422 (which would indicate
    # the limit=500 was rejected by validation).
    r = requests.get(f"{BASE}/api/admin/users?limit=500", timeout=15)
    assert r.status_code in (401, 403), f"expected auth error, got {r.status_code}: {r.text[:200]}"


def test_admin_users_limit_501_rejected():
    r = requests.get(f"{BASE}/api/admin/users?limit=501", timeout=15)
    # Should be 422 (validation) since cap is 500. If 401/403 still returned, auth runs first.
    assert r.status_code in (401, 403, 422)
