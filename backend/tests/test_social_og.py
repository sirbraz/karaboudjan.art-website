"""Social sharing / Open Graph endpoints.

Validates `GET /api/u/{username}` returns HTML with correct OG meta tags
for social crawlers and a browser-side redirect for humans.
"""
from __future__ import annotations
import os
from pathlib import Path
import re
import requests

BASE = os.environ.get("REACT_APP_BACKEND_URL", "").rstrip("/")
if not BASE:
    with open(Path(__file__).resolve().parents[2] / "frontend" / ".env") as fh:
        for ln in fh:
            if ln.startswith("REACT_APP_BACKEND_URL="):
                BASE = ln.split("=", 1)[1].strip().rstrip("/")
                break
assert BASE

# WhatsApp / Twitter / Discord all send User-Agents starting with "WhatsApp"
# / "Twitterbot" / "Discordbot". None of them execute JavaScript — they
# just parse <head>.
WHATSAPP_UA = "WhatsApp/2.23.20.0"


def _get_meta(html: str, prop: str, attr: str = "property") -> str | None:
    m = re.search(
        rf'<meta\s+{attr}="{re.escape(prop)}"\s+content="([^"]*)"',
        html,
        re.IGNORECASE,
    )
    return m.group(1) if m else None


class TestSocialProfileHTML:
    def test_returns_html_with_og_tags(self):
        r = requests.get(
            f"{BASE}/api/u/qa_alice",
            headers={"User-Agent": WHATSAPP_UA},
            timeout=10,
        )
        assert r.status_code == 200, r.text
        assert r.headers.get("content-type", "").startswith("text/html")
        html = r.text

        # Required OG tags for a valid rich preview.
        assert _get_meta(html, "og:type") == "profile"
        assert _get_meta(html, "og:site_name") == "Karaboudjan.art"
        title = _get_meta(html, "og:title")
        assert title and "Karaboudjan.art" in title

        # og:image must be an absolute HTTPS URL to the streak PNG.
        img = _get_meta(html, "og:image")
        assert img, "og:image missing"
        assert img.startswith("https://"), f"og:image should be absolute, got {img}"
        assert "/api/users/qa_alice/access-streak-og.png" in img

        # og:url and canonical point to the STATIC profile page (so
        # eventual clicks from previews land in the app).
        og_url = _get_meta(html, "og:url")
        assert og_url and og_url.endswith("/pages/profile.html?u=qa_alice")

        # Twitter card variant present too.
        assert _get_meta(html, "twitter:card", attr="name") == "summary_large_image"
        assert _get_meta(html, "twitter:image", attr="name")

    def test_redirects_human_browsers(self):
        r = requests.get(f"{BASE}/api/u/qa_alice", timeout=10)
        assert r.status_code == 200
        # 0-second meta refresh + JS window.location.replace.
        assert 'http-equiv="refresh"' in r.text
        assert "content=\"0;" in r.text or "content='0;" in r.text
        assert "window.location.replace" in r.text

    def test_404_for_unknown_user(self):
        r = requests.get(f"{BASE}/api/u/nonexistent_user_xyz_123456789", timeout=10)
        assert r.status_code == 404

    def test_400_for_invalid_username(self):
        r = requests.get(f"{BASE}/api/u/invalid%20name", timeout=10)
        # Either 400 (invalid_username) or 404 depending on validation path.
        assert r.status_code in (400, 404)

    def test_og_image_actually_exists(self):
        """Sanity: the URL we tell crawlers to fetch must return 200 too."""
        img = _get_meta(requests.get(f"{BASE}/api/u/qa_alice", timeout=10).text, "og:image")
        assert img
        r = requests.get(img, timeout=15)
        assert r.status_code == 200
        assert r.headers.get("content-type", "").startswith("image/")


# ---------------------------------------------------------------------------
# Post OG landing — GET /api/p/{post_id}
# ---------------------------------------------------------------------------
def _find_post_id() -> str:
    d = requests.get(f"{BASE}/api/posts?limit=5", timeout=10).json()
    r = d.get("results") or []
    assert r, "public feed must have at least one post"
    return r[0]["id"]


class TestSocialPostHTML:
    def test_post_og_html_has_tags(self):
        pid = _find_post_id()
        r = requests.get(
            f"{BASE}/api/p/{pid}",
            headers={"User-Agent": WHATSAPP_UA},
            timeout=10,
        )
        assert r.status_code == 200, r.text
        assert r.headers.get("content-type", "").startswith("text/html")
        html = r.text
        assert _get_meta(html, "og:type") == "article"
        assert _get_meta(html, "og:site_name") == "Karaboudjan.art"
        assert _get_meta(html, "og:title")
        img = _get_meta(html, "og:image")
        assert img and img.startswith("https://") and f"/api/posts/{pid}/og.png" in img
        og_url = _get_meta(html, "og:url")
        assert og_url and og_url.endswith(f"/pages/post.html?id={pid}")

    def test_post_og_png_renders(self):
        pid = _find_post_id()
        r = requests.get(f"{BASE}/api/posts/{pid}/og.png", timeout=20)
        assert r.status_code == 200
        assert r.headers.get("content-type", "").startswith("image/")
        # PNG signature check.
        assert r.content[:8] == b"\x89PNG\r\n\x1a\n"

    def test_post_og_404_for_unknown(self):
        r = requests.get(f"{BASE}/api/p/nonexistent_post_xyz_123456789", timeout=10)
        assert r.status_code == 404


# ---------------------------------------------------------------------------
# Collection OG landing — GET /api/c/{col_id}
# ---------------------------------------------------------------------------
def _login_alice_token() -> str:
    FB_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"
    d = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FB_KEY}",
        json={"email": "qa.alice@example.com", "password": "Test1234!", "returnSecureToken": True},
        timeout=15,
    ).json()
    return d["idToken"]


def _find_public_collection_id() -> str:
    tok = _login_alice_token()
    d = requests.get(
        f"{BASE}/api/collections/me",
        headers={"Authorization": f"Bearer {tok}"},
        timeout=10,
    ).json()
    r = d.get("results") or d.get("collections") or (d if isinstance(d, list) else [])
    # Grab any non-private collection Alice owns.
    for c in r:
        if not c.get("is_private"):
            return c["id"]
    raise AssertionError("no public collection to test with")


class TestSocialCollectionHTML:
    def test_collection_og_html_has_tags(self):
        cid = _find_public_collection_id()
        r = requests.get(
            f"{BASE}/api/c/{cid}",
            headers={"User-Agent": WHATSAPP_UA},
            timeout=10,
            allow_redirects=True,
        )
        assert r.status_code == 200, r.text
        html = r.text
        # `/api/c/{id}` is a 307 alias to `/api/collections/{id}/share`
        # (defined in collection_og.py) — that endpoint uses og:type=website.
        assert _get_meta(html, "og:type") in ("website", "article")
        assert _get_meta(html, "og:site_name") == "Karaboudjan.art"
        img = _get_meta(html, "og:image")
        assert img and img.startswith("https://") and f"/api/collections/{cid}/og.png" in img
        og_url = _get_meta(html, "og:url")
        assert og_url and og_url.endswith(f"/pages/collection.html?id={cid}")

    def test_collection_og_png_renders(self):
        cid = _find_public_collection_id()
        r = requests.get(f"{BASE}/api/collections/{cid}/og.png", timeout=20)
        assert r.status_code == 200
        assert r.headers.get("content-type", "").startswith("image/")
        assert r.content[:8] == b"\x89PNG\r\n\x1a\n"

    def test_collection_og_404_for_unknown(self):
        r = requests.get(f"{BASE}/api/c/nonexistent_col_xyz_123456789", timeout=10)
        assert r.status_code == 404
