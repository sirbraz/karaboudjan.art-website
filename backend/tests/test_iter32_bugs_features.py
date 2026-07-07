"""Iter32 — Admin edit fix + Pessoas area + private cache invalidation."""
import os
import requests
import pytest

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "").rstrip("/")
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


LILLY_BELL_POST_ID = "d6f94d3e7e4946cdb43cf792a4334bd4"


# ------------------------ BUG FIX (d): Admin edit post ---------------------- #
class TestAdminEditPost:
    def test_alice_admin_can_edit_bubbles_lilly_bell(self, alice_token):
        # First fetch original title
        r = requests.get(f"{BASE_URL}/api/posts/{LILLY_BELL_POST_ID}", timeout=15)
        assert r.status_code == 200, r.text
        original = r.json()
        original_title = original["title"]
        original_body = original["body"]
        assert original["author_uid"] is not None
        # Alice is not the author but is admin — PATCH must succeed (200) not 403
        new_title = original_title  # keep the same, we only care about auth check
        r2 = requests.patch(
            f"{BASE_URL}/api/posts/{LILLY_BELL_POST_ID}",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"title": new_title, "body": original_body},
            timeout=15,
        )
        assert r2.status_code == 200, f"Admin edit failed (should be 200 not 403): {r2.status_code} {r2.text}"
        edited = r2.json()
        assert edited["title"] == new_title
        # If Alice is admin AND not owner, backend records edited_by_admin_uid
        # (won't assert since Alice may in theory be the owner — but test log shows)
        if edited.get("edited_by_admin_username"):
            assert edited["edited_by_admin_username"]  # non-empty

    def test_bob_non_admin_cannot_edit_others(self, bob_token):
        r = requests.get(f"{BASE_URL}/api/posts/{LILLY_BELL_POST_ID}", timeout=15)
        assert r.status_code == 200
        author_uid = r.json()["author_uid"]
        # Only run this assertion if Bob is not the author
        r2 = requests.patch(
            f"{BASE_URL}/api/posts/{LILLY_BELL_POST_ID}",
            headers={"Authorization": f"Bearer {bob_token}"},
            json={"title": "Hacked"},
            timeout=15,
        )
        # Bob is not admin — must be 403 unless he happens to be author
        me = requests.get(f"{BASE_URL}/api/me", headers={"Authorization": f"Bearer {bob_token}"}, timeout=15)
        if me.status_code == 200 and me.json().get("uid") == author_uid:
            pytest.skip("Bob is the author of Lilly Bell — can't test forbidden path")
        assert r2.status_code == 403, r2.text


# ------------------------ NEW: Pessoas area everywhere ---------------------- #
class TestPessoasArea:
    def test_collections_popular_accepts_people(self):
        r = requests.get(f"{BASE_URL}/api/collections/popular?area=people", timeout=15)
        assert r.status_code == 200, r.text
        data = r.json()
        assert "results" in data

    def test_curators_featured_accepts_people(self):
        r = requests.get(f"{BASE_URL}/api/curators/featured?area=people", timeout=15)
        assert r.status_code == 200, r.text

    def test_create_collection_people_area(self, alice_token):
        r = requests.post(
            f"{BASE_URL}/api/collections",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"name": "TEST_Iter32 people col", "dominant_area": "people", "is_private": False},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        col = r.json()
        assert col["dominant_area"] == "people"
        col_id = col["id"]
        # cleanup
        requests.delete(f"{BASE_URL}/api/collections/{col_id}", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)

    def test_create_post_people_area(self, alice_token):
        # Ensure Alice has "people" in curator_areas — if not, skip
        me = requests.get(f"{BASE_URL}/api/me", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
        if me.status_code != 200:
            pytest.skip("Cannot fetch me")
        areas = me.json().get("curator_areas") or []
        if "people" not in areas:
            pytest.skip(f"Alice not curator for people (areas={areas}) — backend still needs to accept the value in the Literal type. Verifying via error.")
        r = requests.post(
            f"{BASE_URL}/api/posts/publications",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"area": "people", "title": "TEST_Pele Iter32", "body": "Edson Arantes do Nascimento — brief bio for testing purposes."},
            timeout=15,
        )
        assert r.status_code == 200, r.text
        pid = r.json()["id"]
        requests.delete(f"{BASE_URL}/api/posts/{pid}", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)

    def test_post_people_area_accepted_by_validator(self, alice_token):
        # Even if Alice isn't a curator for "people", the Pydantic Literal must
        # accept it. A 403 response (not_curator) proves the value passed schema
        # validation. A 422 response would mean the Literal is wrong.
        r = requests.post(
            f"{BASE_URL}/api/posts/publications",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"area": "people", "title": "TEST_ValidatorCheck", "body": "Body text long enough."},
            timeout=15,
        )
        assert r.status_code in (200, 403), f"'people' area rejected by validator: {r.status_code} {r.text}"


# ------------- BUG FIX (c): Private cache invalidation --------------------- #
class TestPrivateCacheInvalidation:
    def test_toggling_private_invalidates_popular_cache(self, alice_token):
        # Create a public collection
        r = requests.post(
            f"{BASE_URL}/api/collections",
            headers={"Authorization": f"Bearer {alice_token}"},
            json={"name": "TEST_Iter32 cache col", "dominant_area": "books", "is_private": False},
            timeout=15,
        )
        assert r.status_code == 200
        col_id = r.json()["id"]
        try:
            # Toggle to private via PATCH
            r2 = requests.patch(
                f"{BASE_URL}/api/collections/{col_id}",
                headers={"Authorization": f"Bearer {alice_token}"},
                json={"is_private": True},
                timeout=15,
            )
            assert r2.status_code == 200
            assert r2.json()["is_private"] is True

            # Popular endpoint must not include this col_id
            r3 = requests.get(f"{BASE_URL}/api/collections/popular?limit=50", timeout=15)
            assert r3.status_code == 200
            ids = [(x.get("collection") or {}).get("id") for x in r3.json().get("results", [])]
            assert col_id not in ids, f"Private col {col_id} leaked to popular"
        finally:
            requests.delete(f"{BASE_URL}/api/collections/{col_id}", headers={"Authorization": f"Bearer {alice_token}"}, timeout=15)
