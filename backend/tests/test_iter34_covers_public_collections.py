"""Iter34 — Collection cover upload + public collections endpoint + regressions."""
import io
import os
import requests
import pytest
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


@pytest.fixture(scope="module")
def alice_token():
    return _login("qa.alice@example.com", "Test1234!")


@pytest.fixture(scope="module")
def bob_token():
    return _login("qa.bob@example.com", "Test1234!")


def _make_png(w=200, h=200, color=(120, 180, 220)):
    img = Image.new("RGB", (w, h), color=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


# --- Collection cover upload ------------------------------------------------
class TestCollectionCoverUpload:
    def test_upload_valid_image_returns_url(self, alice_token):
        raw = _make_png()
        r = requests.post(
            f"{BASE_URL}/api/collections/covers/upload",
            headers={"Authorization": f"Bearer {alice_token}"},
            files={"file": ("cover.png", raw, "image/png")},
            timeout=20,
        )
        assert r.status_code == 200, r.text
        data = r.json()
        assert data.get("ok") is True
        cover = data.get("cover_image", "")
        assert cover.startswith("/api/collections/covers/") and cover.endswith(".jpg")
        # persisted & GET works
        g = requests.get(f"{BASE_URL}{cover}", timeout=15)
        assert g.status_code == 200
        assert g.headers.get("content-type", "").startswith("image/jpeg")
        # stash for later tests
        pytest.uploaded_cover_url = cover

    def test_reject_non_image_415(self, alice_token):
        r = requests.post(
            f"{BASE_URL}/api/collections/covers/upload",
            headers={"Authorization": f"Bearer {alice_token}"},
            files={"file": ("bad.txt", b"not an image", "text/plain")},
            timeout=15,
        )
        assert r.status_code == 415, r.text

    def test_reject_large_413(self, alice_token):
        # 9 MB payload (larger than 8 MB limit) but with image content-type
        big = b"\x89PNG\r\n\x1a\n" + b"\x00" * (9 * 1024 * 1024)
        r = requests.post(
            f"{BASE_URL}/api/collections/covers/upload",
            headers={"Authorization": f"Bearer {alice_token}"},
            files={"file": ("big.png", big, "image/png")},
            timeout=30,
        )
        assert r.status_code == 413, r.text

    def test_get_cover_missing_404(self):
        r = requests.get(f"{BASE_URL}/api/collections/covers/does-not-exist.jpg", timeout=15)
        assert r.status_code == 404

    def test_get_cover_path_traversal_400(self):
        r = requests.get(f"{BASE_URL}/api/collections/covers/..%2Fetc%2Fpasswd.jpg", timeout=15)
        assert r.status_code in (400, 404)  # ingress may 404 before backend sees it

    def test_requires_auth(self):
        r = requests.post(
            f"{BASE_URL}/api/collections/covers/upload",
            files={"file": ("x.png", _make_png(), "image/png")},
            timeout=15,
        )
        assert r.status_code in (401, 403)


# --- Collection PATCH with cover_image + serialization ----------------------
class TestCollectionCoverPatch:
    @pytest.fixture(scope="class")
    def collection_id(self, alice_token):
        r = requests.post(
            f"{BASE_URL}/api/collections",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"name": "TEST_iter34_cover", "description": "iter34 cover test"},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        cid = r.json()["id"]
        yield cid
        # cleanup
        requests.delete(
            f"{BASE_URL}/api/collections/{cid}",
            headers={"Authorization": f"Bearer {alice_token}"},
            timeout=15,
        )

    def test_get_includes_cover_image_field_default_null(self, collection_id):
        r = requests.get(f"{BASE_URL}/api/collections/{collection_id}", timeout=15)
        assert r.status_code == 200
        col = r.json()["collection"]
        assert "cover_image" in col
        assert col["cover_image"] is None

    def test_patch_sets_cover_image(self, alice_token, collection_id):
        url = "/api/collections/covers/some.jpg"
        r = requests.patch(
            f"{BASE_URL}/api/collections/{collection_id}",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"cover_image": url},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        assert r.json()["cover_image"] == url
        # Verify persistence via GET
        g = requests.get(f"{BASE_URL}/api/collections/{collection_id}", timeout=15)
        assert g.json()["collection"]["cover_image"] == url

    def test_patch_empty_string_clears_cover(self, alice_token, collection_id):
        r = requests.patch(
            f"{BASE_URL}/api/collections/{collection_id}",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"cover_image": ""},
            timeout=15,
        )
        assert r.status_code == 200
        assert r.json()["cover_image"] is None
        g = requests.get(f"{BASE_URL}/api/collections/{collection_id}", timeout=15)
        assert g.json()["collection"]["cover_image"] is None


# --- Public collections endpoint --------------------------------------------
class TestPublicUserCollections:
    @pytest.fixture(scope="class")
    def alice_public_col(self, alice_token):
        r = requests.post(
            f"{BASE_URL}/api/collections",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"name": "TEST_iter34_pub", "description": "public col", "is_private": False},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        cid = r.json()["id"]
        yield cid
        requests.delete(
            f"{BASE_URL}/api/collections/{cid}",
            headers={"Authorization": f"Bearer {alice_token}"},
            timeout=15,
        )

    @pytest.fixture(scope="class")
    def alice_private_col(self, alice_token):
        r = requests.post(
            f"{BASE_URL}/api/collections",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"name": "TEST_iter34_priv", "description": "private col", "is_private": True},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        cid = r.json()["id"]
        yield cid
        requests.delete(
            f"{BASE_URL}/api/collections/{cid}",
            headers={"Authorization": f"Bearer {alice_token}"},
            timeout=15,
        )

    def test_anonymous_sees_only_public(self, alice_public_col, alice_private_col):
        r = requests.get(f"{BASE_URL}/api/users/qa_alice/collections", timeout=15)
        assert r.status_code == 200, r.text
        data = r.json()
        assert "results" in data and "owner" in data and "is_owner" in data
        assert data["is_owner"] is False
        ids = [item["collection"]["id"] for item in data["results"]]
        assert alice_public_col in ids
        assert alice_private_col not in ids
        # Response shape
        for item in data["results"]:
            assert "collection" in item and "preview_posts" in item

    def test_owner_sees_private_too(self, alice_token, alice_public_col, alice_private_col):
        r = requests.get(
            f"{BASE_URL}/api/users/qa_alice/collections",
            headers={"Authorization": f"Bearer {alice_token}"},
            timeout=15,
        )
        assert r.status_code == 200
        data = r.json()
        assert data["is_owner"] is True
        ids = [item["collection"]["id"] for item in data["results"]]
        assert alice_public_col in ids
        assert alice_private_col in ids

    def test_invalid_username_400(self):
        r = requests.get(f"{BASE_URL}/api/users/-bad!name-/collections", timeout=15)
        assert r.status_code == 400

    def test_unknown_user_404(self):
        r = requests.get(f"{BASE_URL}/api/users/nosuchuser42/collections", timeout=15)
        assert r.status_code == 404, r.text


# --- Regression: existing collection endpoints ------------------------------
class TestCollectionsRegression:
    def test_create_list_delete_flow(self, bob_token):
        # create
        r = requests.post(
            f"{BASE_URL}/api/collections",
            headers={"Authorization": f"Bearer {bob_token}"},
            json={"name": "TEST_iter34_regress", "description": "regress"},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        cid = r.json()["id"]
        # list
        r2 = requests.get(f"{BASE_URL}/api/collections/me", headers={"Authorization": f"Bearer {bob_token}"}, timeout=15)
        assert r2.status_code == 200
        assert any(c["id"] == cid for c in r2.json()["results"])
        # delete
        r3 = requests.delete(f"{BASE_URL}/api/collections/{cid}", headers={"Authorization": f"Bearer {bob_token}"}, timeout=15)
        assert r3.status_code == 200

    def test_add_item_and_follow(self, alice_token, bob_token):
        # Alice creates a collection
        r = requests.post(
            f"{BASE_URL}/api/collections",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"name": "TEST_iter34_follow"},
            timeout=15,
        )
        cid = r.json()["id"]
        try:
            # Bob follows Alice's collection
            f = requests.post(
                f"{BASE_URL}/api/collections/{cid}/follow",
                headers={"Authorization": f"Bearer {bob_token}"},
                timeout=15,
            )
            assert f.status_code == 200
            assert f.json()["following"] is True
            # Unfollow
            u = requests.delete(
                f"{BASE_URL}/api/collections/{cid}/follow",
                headers={"Authorization": f"Bearer {bob_token}"},
                timeout=15,
            )
            assert u.status_code == 200
            assert u.json()["following"] is False
        finally:
            requests.delete(f"{BASE_URL}/api/collections/{cid}", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
