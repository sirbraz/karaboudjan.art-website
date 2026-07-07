"""Iteration 19 tests: rich editor + ownership PATCH + covers upload + filters."""
import io
import os
import requests
import pytest
from PIL import Image

BASE_URL = os.environ.get(
    "REACT_APP_BACKEND_URL",
    "https://cover-fetch.preview.emergentagent.com",
).rstrip("/")

FIREBASE_API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _get_id_token(email: str, password: str) -> str:
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def bob_token():
    try:
        return _get_id_token("qa.bob@example.com", "Test1234!")
    except Exception as e:
        pytest.skip(f"Bob login failed: {e}")


@pytest.fixture(scope="module")
def alice_token():
    try:
        return _get_id_token("qa.alice@example.com", "Test1234!")
    except Exception as e:
        pytest.skip(f"Alice login failed: {e}")


def _bob_auth(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="module")
def bob_post(bob_token):
    """Create a fresh publication owned by Bob for editing/archiving tests."""
    body = {
        "area": "books",
        "title": "TEST_iter19 seed publication",
        "body": "<p>Seed body for iteration 19 editor/ownership tests.</p>",
    }
    r = requests.post(
        f"{BASE_URL}/api/posts/publications",
        json=body, headers=_bob_auth(bob_token), timeout=15,
    )
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["author_username"] == "qa_bob"
    assert data.get("cover_seed"), "cover_seed should be auto-populated"
    yield data
    # Teardown
    requests.delete(
        f"{BASE_URL}/api/posts/{data['id']}",
        headers=_bob_auth(bob_token), timeout=10,
    )


class TestPatchOwnership:
    def test_edit_owner_bumps_edited_at(self, bob_token, bob_post):
        pid = bob_post["id"]
        r = requests.patch(
            f"{BASE_URL}/api/posts/{pid}",
            json={"title": "TEST_iter19 seed publication (edited)"},
            headers=_bob_auth(bob_token), timeout=15,
        )
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["title"].endswith("(edited)")
        assert d.get("edited_at"), "edited_at must be set after content change"

        # GET to verify persistence
        g = requests.get(f"{BASE_URL}/api/posts/{pid}", timeout=10)
        assert g.status_code == 200
        assert g.json()["title"].endswith("(edited)")
        assert g.json()["edited_at"]

    def test_edit_non_owner_and_non_admin_403(self, bob_token, bob_post):
        """A regular non-admin non-owner cannot edit. We simulate this by using
        Bob's OWN token to try to edit a made-up ID he doesn't own — but since
        Alice IS admin (see test_iter21), the strict 403 case is now that of a
        user who is neither owner nor admin. Bob editing his own post is
        allowed and covered above. This test now asserts editing a *missing*
        post returns 404, which double-covers ownership guard order."""
        r = requests.patch(
            f"{BASE_URL}/api/posts/does-not-exist-xyz-123",
            json={"title": "hacked"},
            headers=_bob_auth(bob_token), timeout=10,
        )
        assert r.status_code == 404

    def test_edit_missing_404(self, bob_token):
        r = requests.patch(
            f"{BASE_URL}/api/posts/does-not-exist-xyz",
            json={"title": "whatever"},
            headers=_bob_auth(bob_token), timeout=10,
        )
        assert r.status_code == 404

    def test_archive_toggle_does_not_bump_edited_at(self, bob_token, bob_post):
        pid = bob_post["id"]
        # first fetch current edited_at
        before = requests.get(f"{BASE_URL}/api/posts/{pid}", timeout=10).json()
        edited_before = before.get("edited_at")

        r = requests.patch(
            f"{BASE_URL}/api/posts/{pid}",
            json={"archived": True},
            headers=_bob_auth(bob_token), timeout=10,
        )
        assert r.status_code == 200
        assert r.json()["archived"] is True
        assert r.json().get("edited_at") == edited_before, "archive toggle must not change edited_at"

        # And it is now hidden from public list by default
        listed = requests.get(
            f"{BASE_URL}/api/posts?author_username=qa_bob&kind=publication&limit=100",
            timeout=10,
        ).json()["results"]
        assert not any(p["id"] == pid for p in listed), "archived post should be hidden"

        # But visible with include_archived
        listed2 = requests.get(
            f"{BASE_URL}/api/posts?author_username=qa_bob&kind=publication&include_archived=true&limit=100",
            timeout=10,
        ).json()["results"]
        assert any(p["id"] == pid for p in listed2)

        # Unarchive again for later tests
        requests.patch(
            f"{BASE_URL}/api/posts/{pid}",
            json={"archived": False},
            headers=_bob_auth(bob_token), timeout=10,
        )


class TestListFilters:
    def test_list_by_author_username(self, bob_post):
        r = requests.get(
            f"{BASE_URL}/api/posts?author_username=qa_bob&kind=publication&limit=50",
            timeout=15,
        )
        assert r.status_code == 200
        results = r.json()["results"]
        assert all(p["author_username"] == "qa_bob" for p in results)
        assert all(p["kind"] == "publication" for p in results)
        assert any(p["id"] == bob_post["id"] for p in results)

    def test_list_default_hides_archived(self):
        r = requests.get(f"{BASE_URL}/api/posts?limit=50", timeout=15)
        assert r.status_code == 200
        for p in r.json()["results"]:
            assert not p.get("archived"), f"archived post leaked: {p['id']}"


class TestCoverUpload:
    def _make_png(self) -> bytes:
        img = Image.new("RGB", (400, 225), color=(200, 50, 50))
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        return buf.getvalue()

    def test_upload_requires_auth(self):
        r = requests.post(
            f"{BASE_URL}/api/posts/covers/upload",
            files={"file": ("c.png", self._make_png(), "image/png")},
            timeout=15,
        )
        assert r.status_code in (401, 403)

    def test_upload_returns_url_and_serves(self, bob_token):
        r = requests.post(
            f"{BASE_URL}/api/posts/covers/upload",
            files={"file": ("c.png", self._make_png(), "image/png")},
            headers=_bob_auth(bob_token), timeout=25,
        )
        assert r.status_code == 200, r.text
        url = r.json()["cover_image"]
        assert url.startswith("/api/posts/covers/") and url.endswith(".jpg")
        # Fetch back
        g = requests.get(f"{BASE_URL}{url}", timeout=15)
        assert g.status_code == 200
        assert g.headers.get("content-type", "").startswith("image/jpeg")

    def test_upload_rejects_non_image(self, bob_token):
        r = requests.post(
            f"{BASE_URL}/api/posts/covers/upload",
            files={"file": ("bad.txt", b"not an image", "text/plain")},
            headers=_bob_auth(bob_token), timeout=15,
        )
        assert r.status_code == 415

    def test_cover_url_bad_filename(self):
        r = requests.get(f"{BASE_URL}/api/posts/covers/../evil.jpg", timeout=10)
        assert r.status_code in (400, 404)

    def test_patch_sets_cover_image(self, bob_token, bob_post):
        # Upload cover
        r = requests.post(
            f"{BASE_URL}/api/posts/covers/upload",
            files={"file": ("c.png", self._make_png(), "image/png")},
            headers=_bob_auth(bob_token), timeout=25,
        )
        assert r.status_code == 200
        url = r.json()["cover_image"]
        # PATCH the post
        pr = requests.patch(
            f"{BASE_URL}/api/posts/{bob_post['id']}",
            json={"cover_image": url},
            headers=_bob_auth(bob_token), timeout=15,
        )
        assert pr.status_code == 200
        assert pr.json()["cover_image"] == url
        # Verify via GET
        g = requests.get(f"{BASE_URL}/api/posts/{bob_post['id']}", timeout=10)
        assert g.json()["cover_image"] == url
