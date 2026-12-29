"""Backend tests for P0 flows: follows, photo upload, admin curator."""
import io
import os
import pytest
import requests
from PIL import Image

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _login(email, password):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="session")
def alice_token():
    return _login("qa.alice@example.com", "Test1234!")


@pytest.fixture(scope="session")
def bob_token():
    return _login("qa.bob@example.com", "Test1234!")


@pytest.fixture(scope="session")
def curator_target_uid():
    """Dedicated synthetic user for admin curator-toggle tests.

    Using a dedicated target avoids mutating qa_bob (curator), which other test
    modules assert on concurrently under pytest-xdist.
    """
    r = requests.get(f"{BASE_URL}/api/users/qa_target", timeout=15)
    r.raise_for_status()
    return r.json()["uid"]


# --- Follows ---
class TestFollows:
    def test_public_profile(self):
        r = requests.get(f"{BASE_URL}/api/users/qa_bob", timeout=15)
        assert r.status_code == 200
        d = r.json()
        assert d["username"] == "qa_bob"
        assert "follower_count" in d and "following_count" in d

    def test_followers_list_public(self):
        r = requests.get(f"{BASE_URL}/api/users/qa_bob/followers", timeout=15)
        assert r.status_code == 200
        assert "results" in r.json()

    def test_follow_toggle_flow(self, alice_token):
        h = {"Authorization": f"Bearer {alice_token}"}
        # ensure unfollowed
        requests.delete(f"{BASE_URL}/api/follow/qa_bob", headers=h, timeout=15)
        # follow
        r = requests.post(f"{BASE_URL}/api/follow/qa_bob", headers=h, timeout=15)
        assert r.status_code == 200 and r.json().get("ok") is True
        # status
        r = requests.get(f"{BASE_URL}/api/follow/qa_bob/status", headers=h, timeout=15)
        assert r.status_code == 200
        assert r.json()["following"] is True
        assert r.json()["self"] is False
        # unfollow
        r = requests.delete(f"{BASE_URL}/api/follow/qa_bob", headers=h, timeout=15)
        assert r.status_code == 200
        r = requests.get(f"{BASE_URL}/api/follow/qa_bob/status", headers=h, timeout=15)
        assert r.json()["following"] is False
        # Restore synthetic seed baseline (Alice follows Bob)
        requests.post(f"{BASE_URL}/api/follow/qa_bob", headers=h, timeout=15)

    def test_self_follow_status(self, alice_token):
        h = {"Authorization": f"Bearer {alice_token}"}
        r = requests.get(f"{BASE_URL}/api/follow/qa_alice/status", headers=h, timeout=15)
        assert r.status_code == 200
        assert r.json()["self"] is True


# --- Photo upload ---
class TestPhotoUpload:
    def _make_png_bytes(self, size=200):
        buf = io.BytesIO()
        Image.new("RGB", (size, size), (0, 128, 255)).save(buf, "PNG")
        return buf.getvalue()

    def test_upload_delete_photo(self, alice_token):
        h = {"Authorization": f"Bearer {alice_token}"}
        files = {"file": ("me.png", self._make_png_bytes(), "image/png")}
        r = requests.post(f"{BASE_URL}/api/users/me/photo", headers=h, files=files, timeout=30)
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["ok"] is True
        assert data["image"].startswith("/api/users/photo/")

        # persisted in profile
        r2 = requests.get(f"{BASE_URL}/api/users/qa_alice", timeout=15)
        assert r2.status_code == 200
        assert r2.json()["image"].startswith("/api/users/photo/")

        # can fetch
        r3 = requests.get(f"{BASE_URL}{data['image'].split('?')[0]}", timeout=15)
        assert r3.status_code == 200
        assert r3.headers.get("content-type", "").startswith("image/")

        # delete
        r4 = requests.delete(f"{BASE_URL}/api/users/me/photo", headers=h, timeout=15)
        assert r4.status_code == 200
        assert r4.json()["ok"] is True

    def test_upload_requires_auth(self):
        files = {"file": ("me.png", self._make_png_bytes(), "image/png")}
        r = requests.post(f"{BASE_URL}/api/users/me/photo", files=files, timeout=15)
        assert r.status_code in (401, 403)

    def test_upload_invalid_image(self, alice_token):
        h = {"Authorization": f"Bearer {alice_token}"}
        files = {"file": ("bad.png", b"not-an-image", "image/png")}
        r = requests.post(f"{BASE_URL}/api/users/me/photo", headers=h, files=files, timeout=15)
        assert r.status_code == 400


# --- Admin curator ---
class TestAdminCurator:
    def test_admin_set_curator_books_and_people_only(self, alice_token, curator_target_uid):
        # Updated per documented Iteration 64 pivot (memory/CHANGELOG.md L45-53):
        # only `books` and `people` are valid areas; legacy films/series values
        # sent by old clients must be filtered out.
        h = {"Authorization": f"Bearer {alice_token}", "Content-Type": "application/json"}
        r = requests.patch(
            f"{BASE_URL}/api/admin/users/{curator_target_uid}/curator",
            headers=h,
            json={"curator": True, "areas": ["books", "people", "films", "series"]},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["ok"] is True and d["curator"] is True
        assert set(d["areas"]) == {"books", "people"}

        # cleanup
        r2 = requests.patch(
            f"{BASE_URL}/api/admin/users/{curator_target_uid}/curator",
            headers=h,
            json={"curator": False, "areas": []},
            timeout=15,
        )
        assert r2.status_code == 200

    def test_admin_non_admin_forbidden(self, bob_token, curator_target_uid):
        h = {"Authorization": f"Bearer {bob_token}", "Content-Type": "application/json"}
        r = requests.patch(
            f"{BASE_URL}/api/admin/users/{curator_target_uid}/curator",
            headers=h,
            json={"curator": True, "areas": ["books"]},
            timeout=15,
        )
        assert r.status_code in (401, 403)
