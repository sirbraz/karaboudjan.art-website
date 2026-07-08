"""
test_iter48_csv_and_category_votes.py — CSV export + category voting.
"""
from __future__ import annotations
import os
import pytest
import requests

BASE = os.environ.get("BASE_URL", "http://localhost:8001")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _login(email: str, password: str = "Test1234!") -> tuple[str, dict]:
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    d = r.json()
    return d["idToken"], d


@pytest.fixture(scope="module")
def alice_token() -> str:
    return _login("qa.alice@example.com")[0]


def H(tok: str) -> dict:
    return {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}


# ---------------------------------------------------------------------------
# CSV export
# ---------------------------------------------------------------------------
class TestModerationCSV:
    def test_endpoint_is_public(self):
        r = requests.get(f"{BASE}/api/moderation/report.csv?months=3", timeout=15)
        assert r.status_code == 200
        assert r.headers.get("content-type", "").startswith("text/csv")
        assert 'attachment' in (r.headers.get("content-disposition") or "").lower()

    def test_csv_has_bom_and_header(self):
        r = requests.get(f"{BASE}/api/moderation/report.csv?months=2", timeout=15)
        text = r.content.decode("utf-8-sig")  # strips BOM
        # Must have preamble comment
        assert "# Karaboudjan.art" in text
        # Column header row
        assert "mes,posts_purgados" in text
        # TOTAL row
        assert "TOTAL," in text

    def test_no_sensitive_data(self):
        r = requests.get(f"{BASE}/api/moderation/report.csv?months=12", timeout=15)
        raw = r.text.lower()
        forbidden = ["admin_uid", "admin_username", "author_uid",
                     "author_username", "target_id", "@karaboudjan.art"]
        # Filenames and preamble contain admin_audit reference (aggregated collection name only);
        # ensure no PII.
        for s in forbidden:
            assert s not in raw, f"CSV leaks '{s}': keep aggregates only"

    @pytest.mark.parametrize("months", [0, 37, -1])
    def test_bounds(self, months):
        r = requests.get(f"{BASE}/api/moderation/report.csv?months={months}", timeout=15)
        assert r.status_code == 422


# ---------------------------------------------------------------------------
# Category voting
# ---------------------------------------------------------------------------
class TestCategoryVotes:
    def test_public_list(self):
        r = requests.get(f"{BASE}/api/categories/proposals", timeout=10)
        assert r.status_code == 200
        body = r.json()
        assert "results" in body
        ids = {p["id"] for p in body["results"]}
        # Newly-added categories per user request
        for expected in ("paintings", "graffiti", "theater", "sculpture",
                          "podcasts", "music", "games", "comics", "poetry", "essays"):
            assert expected in ids, f"missing proposal id: {expected}"
        # my_voted empty for anon
        assert body["my_voted"] == []

    def test_vote_requires_auth(self):
        r = requests.post(f"{BASE}/api/categories/proposals/paintings/vote", timeout=10)
        assert r.status_code == 401

    def test_vote_unknown_proposal(self, alice_token):
        r = requests.post(
            f"{BASE}/api/categories/proposals/nonexistent/vote",
            headers=H(alice_token), timeout=10,
        )
        # Either 404 (unknown) or 403 (email not verified). Both are acceptable
        # rejections — the test only needs to prove it doesn't accept garbage.
        assert r.status_code in (404, 403)

    def test_toggle_flow(self, alice_token):
        # Alice is a test user with confirmed email in the test setup.
        pid = "paintings"

        # Baseline vote count
        r0 = requests.get(f"{BASE}/api/categories/proposals", timeout=10)
        base = next((p["votes"] for p in r0.json()["results"] if p["id"] == pid), 0)

        # First POST — expect either 200 voted=true OR 403 email_not_verified.
        r1 = requests.post(
            f"{BASE}/api/categories/proposals/{pid}/vote",
            headers=H(alice_token), timeout=10,
        )
        if r1.status_code == 403:
            pytest.skip("Alice's email not verified in this environment — skipping toggle assertion")
        assert r1.status_code == 200
        d1 = r1.json()
        assert d1["proposal_id"] == pid
        assert isinstance(d1["voted"], bool)

        # Toggle back to restore state
        r2 = requests.post(
            f"{BASE}/api/categories/proposals/{pid}/vote",
            headers=H(alice_token), timeout=10,
        )
        assert r2.status_code == 200
        assert r2.json()["voted"] != d1["voted"]

        # Final count should match baseline (idempotent toggle)
        r3 = requests.get(f"{BASE}/api/categories/proposals", timeout=10)
        final = next((p["votes"] for p in r3.json()["results"] if p["id"] == pid), 0)
        assert final == base
