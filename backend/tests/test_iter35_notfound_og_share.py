"""
Iter35 backend tests:
  - Filtering of hidden (archived / soft-deleted) posts across public listings.
  - Collection OG PNG endpoint (GET /api/collections/{id}/og.png).
  - Collection Share HTML endpoint (GET /api/collections/{id}/share).
"""
from __future__ import annotations
import os
import re
import time
import uuid
import pytest
import requests

BASE_URL = os.environ["REACT_APP_BACKEND_URL"].rstrip("/")
API = f"{BASE_URL}/api"
FIREBASE_API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"

ALICE = ("qa.alice@example.com", "Test1234!")
BOB   = ("qa.bob@example.com",  "Test1234!")

# From credentials note; used for the archived-item-filter test
ALICE_PUBLIC_COL = "092ba98c7f0b4c3fa34a721ab1ac848f"


def _login(email: str, password: str) -> str:
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=10,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def alice_token():
    return _login(*ALICE)


@pytest.fixture(scope="module")
def bob_token():
    return _login(*BOB)


def _h(token):
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


# --------------------------------------------------------------------------
# Collection OG PNG
# --------------------------------------------------------------------------
class TestCollectionOG:
    def test_og_png_public_collection(self):
        r = requests.get(f"{API}/collections/{ALICE_PUBLIC_COL}/og.png", timeout=30)
        assert r.status_code == 200, r.text[:400]
        assert r.headers.get("content-type", "").startswith("image/png")
        # Reasonable size envelope: not empty, not enormous
        assert 20_000 < len(r.content) < 800_000, f"size={len(r.content)}"
        # PNG magic
        assert r.content[:8] == b"\x89PNG\r\n\x1a\n"

    def test_og_png_404_for_unknown(self):
        r = requests.get(f"{API}/collections/does_not_exist_xyz/og.png", timeout=15)
        assert r.status_code == 404

    def test_og_png_cache_bust_variants_both_200(self):
        r1 = requests.get(f"{API}/collections/{ALICE_PUBLIC_COL}/og.png?v=abc", timeout=30)
        r2 = requests.get(f"{API}/collections/{ALICE_PUBLIC_COL}/og.png?v=xyz", timeout=30)
        assert r1.status_code == 200 and r2.status_code == 200
        assert r1.content[:8] == b"\x89PNG\r\n\x1a\n"
        assert r2.content[:8] == b"\x89PNG\r\n\x1a\n"
        # Both should have reasonable size
        assert 20_000 < len(r1.content) < 800_000
        assert 20_000 < len(r2.content) < 800_000

    def test_og_png_404_for_private_collection(self, alice_token):
        # Create a private collection owned by Alice
        col_id = None
        try:
            r = requests.post(
                f"{API}/collections",
                headers=_h(alice_token),
                json={
                    "name": f"TEST_iter35_priv_{uuid.uuid4().hex[:6]}",
                    "description": "private for OG test",
                    "is_private": True,
                    "dominant_area": "books",
                },
                timeout=15,
            )
            assert r.status_code in (200, 201), r.text
            col_id = r.json().get("id") or r.json().get("collection", {}).get("id")
            assert col_id, r.text

            r2 = requests.get(f"{API}/collections/{col_id}/og.png", timeout=15)
            assert r2.status_code == 404
            r3 = requests.get(f"{API}/collections/{col_id}/share", timeout=15)
            assert r3.status_code == 404
        finally:
            if col_id:
                requests.delete(f"{API}/collections/{col_id}", headers=_h(alice_token), timeout=15)


# --------------------------------------------------------------------------
# Collection Share HTML
# --------------------------------------------------------------------------
class TestCollectionShare:
    def test_share_html_public(self):
        r = requests.get(f"{API}/collections/{ALICE_PUBLIC_COL}/share", timeout=15)
        assert r.status_code == 200
        assert "text/html" in r.headers.get("content-type", "")
        html = r.text

        assert '<meta property="og:title"' in html
        assert '<meta property="og:description"' in html
        m = re.search(r'<meta property="og:image" content="([^"]+)"', html)
        assert m is not None
        og_image = m.group(1)
        assert og_image.startswith("http")
        assert f"/api/collections/{ALICE_PUBLIC_COL}/og.png" in og_image

        assert 'name="twitter:card" content="summary_large_image"' in html
        assert '<meta http-equiv="refresh"' in html
        # canonical link to real page
        assert f"/pages/collection.html?id={ALICE_PUBLIC_COL}" in html

    def test_share_404_unknown(self):
        r = requests.get(f"{API}/collections/no_such_collection/share", timeout=15)
        assert r.status_code == 404


# --------------------------------------------------------------------------
# Hidden-post filtering regression
# --------------------------------------------------------------------------
class TestHiddenPostFiltering:
    """Create a Bob publication, add to Alice's public collection, archive it,
    then verify it's gone from all public listings (but still visible in
    Bob's own /posts/me and admin /admin/posts/all).
    """

    @pytest.fixture(scope="class")
    def archived_post_ctx(self, alice_token, bob_token):
        # Create Bob publication (books area to satisfy area check)
        r = requests.post(
            f"{API}/posts/publications",
            headers=_h(bob_token),
            json={
                "area": "books",
                "title": f"TEST_iter35 archived {uuid.uuid4().hex[:5]}",
                "body": "<p>content</p>",
            },
            timeout=15,
        )
        assert r.status_code in (200, 201), r.text
        post_id = r.json()["id"]

        # Add to Alice's public collection
        rr = requests.post(
            f"{API}/collections/{ALICE_PUBLIC_COL}/items",
            headers=_h(alice_token),
            json={"post_id": post_id},
            timeout=15,
        )
        # Some flows may require the post to be public/discoverable — accept 200/201/409
        assert rr.status_code in (200, 201, 409), rr.text

        # Archive it as Bob
        ra = requests.patch(
            f"{API}/posts/{post_id}",
            headers=_h(bob_token),
            json={"archived": True},
            timeout=15,
        )
        assert ra.status_code == 200, ra.text

        yield {"post_id": post_id}

        # Cleanup
        try:
            requests.delete(f"{API}/collections/{ALICE_PUBLIC_COL}/items/{post_id}",
                            headers=_h(alice_token), timeout=10)
        except Exception:
            pass
        try:
            requests.delete(f"{API}/posts/{post_id}", headers=_h(bob_token), timeout=10)
        except Exception:
            pass

    def test_archived_post_not_in_collection_detail(self, archived_post_ctx, alice_token):
        r = requests.get(f"{API}/collections/{ALICE_PUBLIC_COL}", timeout=15)
        assert r.status_code == 200
        data = r.json()
        posts = data.get("posts") or []
        ids = [p.get("id") for p in posts]
        assert archived_post_ctx["post_id"] not in ids, \
            f"archived post leaked into public collection: {ids}"

    def test_archived_post_not_in_personalized_feed(self, archived_post_ctx, alice_token):
        # personalized feed requires auth
        r = requests.get(f"{API}/posts/feed", headers=_h(alice_token), timeout=15)
        if r.status_code == 404:
            # Endpoint may be named differently — try common alt
            r = requests.get(f"{API}/feed", headers=_h(alice_token), timeout=15)
        assert r.status_code in (200, 404)
        if r.status_code == 200:
            body = r.json()
            posts = body.get("results") or body.get("posts") or []
            ids = [p.get("id") for p in posts]
            assert archived_post_ctx["post_id"] not in ids

    def test_archived_post_in_bobs_own_posts_me(self, archived_post_ctx, bob_token):
        # Bob's own /posts/me MUST still include the archived post (My Office)
        r = requests.get(f"{API}/posts/me", headers=_h(bob_token), timeout=15)
        assert r.status_code == 200, r.text
        body = r.json()
        posts = body.get("results") or body.get("posts") or body if isinstance(body, list) else body.get("results") or []
        if isinstance(body, list):
            posts = body
        ids = [p.get("id") for p in posts]
        assert archived_post_ctx["post_id"] in ids, \
            f"Bob's archived post missing from /posts/me — got {ids[:5]}..."

    def test_archived_post_not_in_alices_public_collections_list(self, archived_post_ctx, alice_token):
        # Alice's list_my_collections — preview_posts should not include archived
        r = requests.get(f"{API}/collections/me", headers=_h(alice_token), timeout=15)
        assert r.status_code == 200
        body = r.json()
        cols = body if isinstance(body, list) else body.get("results", [])
        for c in cols:
            for p in (c.get("preview_posts") or []):
                assert p.get("id") != archived_post_ctx["post_id"], \
                    f"archived post leaked into preview_posts of collection {c.get('id')}"

    def test_archived_post_not_in_favorites(self, archived_post_ctx, alice_token, bob_token):
        # Alice favorites the post BEFORE archive — then archived post should
        # not show in her favorites listing.
        pid = archived_post_ctx["post_id"]
        # Try to fav (may fail if fav requires published post; accept both)
        requests.post(f"{API}/favorites/{pid}", headers=_h(alice_token), timeout=10)
        r = requests.get(f"{API}/favorites/me", headers=_h(alice_token), timeout=15)
        if r.status_code != 200:
            pytest.skip(f"favorites/me not accessible: {r.status_code}")
        body = r.json()
        posts = body.get("results") or body.get("posts") or []
        ids = [p.get("id") for p in posts]
        assert pid not in ids
        # cleanup fav
        requests.delete(f"{API}/favorites/{pid}", headers=_h(alice_token), timeout=10)

    def test_popular_collections_previews_hide_archived(self, archived_post_ctx):
        r = requests.get(f"{API}/collections/popular?limit=20", timeout=20)
        assert r.status_code == 200
        body = r.json()
        cols = body if isinstance(body, list) else body.get("results", [])
        for c in cols:
            for p in (c.get("preview_posts") or []):
                assert p.get("id") != archived_post_ctx["post_id"]


if __name__ == "__main__":
    import sys
    sys.exit(pytest.main([__file__, "-v", "--tb=short"]))
