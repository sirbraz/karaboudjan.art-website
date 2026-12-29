"""
test_iter45.py — Bug fix + streak badge + rate limit + audit log.

Uses live backend at BASE_URL (see conftest.py in this folder for TOKEN helpers).
"""
from __future__ import annotations
import os
import time
import uuid
import pytest
import requests

BASE = os.environ.get("BASE_URL", "http://localhost:8001")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _login(email: str, password: str = "Test1234!") -> str:
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def alice_token() -> str:
    return _login("qa.alice@example.com")


@pytest.fixture(scope="module")
def bob_token() -> str:
    return _login("qa.bob@example.com")


def H(tok: str) -> dict:
    return {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}


# ---------------------------------------------------------------------------
# Streak badge
# ---------------------------------------------------------------------------
class TestStreakBadge:
    def test_catalog_includes_streak(self):
        r = requests.get(f"{BASE}/api/badges/catalog", timeout=10)
        assert r.status_code == 200
        ids = [b["id"] for b in r.json()["results"]]
        assert "streak_hunter" in ids
        streak = next(b for b in r.json()["results"] if b["id"] == "streak_hunter")
        assert streak["kind"] == "secret"
        assert streak["icon"] == "trophy"

    def test_streak_hidden_from_metric_kinds(self):
        """Secret badges must NOT expose a `threshold` — they're unlocked internally."""
        r = requests.get(f"{BASE}/api/badges/catalog", timeout=10)
        streak = next(b for b in r.json()["results"] if b["id"] == "streak_hunter")
        assert "threshold" not in streak


# ---------------------------------------------------------------------------
# Rate limiter for anonymous votes
# ---------------------------------------------------------------------------
class TestAnonVoteRateLimit:
    @pytest.fixture(scope="class")
    def a_public_post_id(self, bob_token) -> str:
        """Create a dedicated public post so other workers' deletions/archiving
        can never leave this rate-limit test without a target post."""
        headers = {"Authorization": f"Bearer {bob_token}"}
        r = requests.post(
            f"{BASE}/api/posts/publications",
            headers=headers,
            json={
                "area": "books",
                "title": f"TEST_iter45 anon vote {uuid.uuid4().hex[:8]}",
                "body": "Publicacao isolada para o limite de votos anonimos.",
            },
            timeout=20,
        )
        assert r.status_code in (200, 201), r.text
        pid = r.json()["id"]
        yield pid
        try:
            requests.delete(f"{BASE}/api/posts/{pid}", headers=headers, timeout=15)
        except Exception:
            pass

    def test_sixth_anonymous_vote_is_throttled(self, a_public_post_id):
        # Use a distinct User-Agent so we're a fresh anon voter (bucket keyed on IP+UA).
        # Note: The rate limiter uses IP+UA fingerprint; multiple test runs from the
        # same IP+UA will accumulate. Best-effort test.
        ua = f"iter45-test-{int(time.time())}"
        codes = []
        for _ in range(6):
            r = requests.post(
                f"{BASE}/api/posts/{a_public_post_id}/vote",
                headers={"User-Agent": ua, "Content-Type": "application/json"},
                json={"value": 1}, timeout=10,
            )
            codes.append(r.status_code)
        # At least one 429 must appear within 6 rapid calls.
        assert 429 in codes, f"expected 429 in sequence, got {codes}"


# ---------------------------------------------------------------------------
# Admin audit log
# ---------------------------------------------------------------------------
class TestAdminAudit:
    def test_non_admin_forbidden(self, bob_token):
        # Bob is not admin — must 403.
        r = requests.get(f"{BASE}/api/admin/audit", headers=H(bob_token), timeout=10)
        assert r.status_code == 403

    def test_admin_can_read(self, alice_token):
        r = requests.get(f"{BASE}/api/admin/audit?limit=5", headers=H(alice_token), timeout=10)
        assert r.status_code == 200
        body = r.json()
        assert "results" in body
        assert isinstance(body["results"], list)
        assert "count" in body

    def test_purge_creates_audit_entry(self, alice_token, bob_token):
        # Bob creates a disposable post; Alice purges it; audit entry appears.
        r = requests.post(
            f"{BASE}/api/posts/publications", headers=H(bob_token),
            json={"title": "AUDIT_iter45_disposable", "body": "disposable body for audit test", "area": "books"},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        pid = r.json()["id"]
        p = requests.post(
            f"{BASE}/api/admin/posts/{pid}/purge", headers=H(alice_token), timeout=15,
        )
        assert p.status_code == 200
        # Query audit log
        a = requests.get(
            f"{BASE}/api/admin/audit?action=purge&limit=20",
            headers=H(alice_token), timeout=15,
        )
        assert a.status_code == 200
        results = a.json()["results"]
        matches = [e for e in results if e.get("target_id") == pid]
        assert matches, f"no audit entry found for purge of {pid}"
        entry = matches[0]
        assert entry["action"] == "purge"
        assert entry["target_kind"] == "post"
        assert entry["admin_username"] == "qa_alice"
        assert entry["meta"].get("title") == "AUDIT_iter45_disposable"


# ---------------------------------------------------------------------------
# Cover upload response — regression for the office.js bug.
# ---------------------------------------------------------------------------
class TestCoverUploadResponse:
    def test_endpoint_returns_cover_image_key(self, alice_token):
        # A tiny 1x1 PNG upload — verifies the response shape used by office.js
        import io
        # 67-byte tiny PNG
        png = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
               b"\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
               b"\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xc0\xc0\x00\x00\x00\x05\x00\x01"
               b"^\xf3*:\x00\x00\x00\x00IEND\xaeB`\x82")
        files = {"file": ("t.png", io.BytesIO(png), "image/png")}
        r = requests.post(
            f"{BASE}/api/posts/covers/upload",
            files=files,
            headers={"Authorization": f"Bearer {alice_token}"},
            timeout=20,
        )
        assert r.status_code == 200, r.text
        body = r.json()
        # Must contain `cover_image` — the key office.js was previously mis-reading.
        assert "cover_image" in body
        assert isinstance(body["cover_image"], str)
        assert body["cover_image"].startswith("/api/") or body["cover_image"].startswith("http")
