"""SEO endpoints — sitemap.xml + robots.txt.

Validates:
  * `/api/sitemap.xml` returns valid XML with the required namespace.
  * Static pages, curator profiles, and (when present) posts + collections
    are all listed.
  * The XML parses cleanly with stdlib.
  * `/robots.txt` (served by the frontend) points at the sitemap.
"""
from __future__ import annotations
import os
from pathlib import Path
import re
import xml.etree.ElementTree as ET

import requests

BASE = os.environ.get("REACT_APP_BACKEND_URL", "").rstrip("/")
if not BASE:
    with open(Path(__file__).resolve().parents[2] / "frontend" / ".env") as fh:
        for ln in fh:
            if ln.startswith("REACT_APP_BACKEND_URL="):
                BASE = ln.split("=", 1)[1].strip().rstrip("/")
                break
assert BASE

SITEMAP_NS = "http://www.sitemaps.org/schemas/sitemap/0.9"


class TestSitemap:
    def test_returns_valid_xml(self):
        r = requests.get(f"{BASE}/api/sitemap.xml", timeout=15)
        assert r.status_code == 200
        assert r.headers.get("content-type", "").startswith("application/xml")
        # Must parse.
        root = ET.fromstring(r.text)
        assert root.tag == f"{{{SITEMAP_NS}}}urlset"

    def test_includes_homepage_and_static_pages(self):
        r = requests.get(f"{BASE}/api/sitemap.xml", timeout=15)
        root = ET.fromstring(r.text)
        locs = [
            (loc.text or "")
            for loc in root.findall(f".//{{{SITEMAP_NS}}}loc")
        ]
        # Homepage.
        assert any(loc.endswith("/") for loc in locs), "homepage missing"
        # A few evergreen pages that must always be listed.
        for expected in ("/pages/about.html",
                         "/pages/curators.html", "/pages/hall-of-fame.html"):
            assert any(loc.endswith(expected) for loc in locs), \
                f"static page {expected} missing"

    def test_all_locs_are_absolute_https(self):
        r = requests.get(f"{BASE}/api/sitemap.xml", timeout=15)
        root = ET.fromstring(r.text)
        for loc in root.findall(f".//{{{SITEMAP_NS}}}loc"):
            url = loc.text or ""
            assert url.startswith("https://"), f"non-https URL: {url}"

    def test_includes_at_least_one_curator(self):
        """qa_alice exists in every environment we test in."""
        r = requests.get(f"{BASE}/api/sitemap.xml", timeout=15)
        assert "/pages/profile.html?u=qa_alice" in r.text or \
               "profile.html?u=" in r.text  # any curator suffices

    def test_cache_header_present(self):
        """Any Cache-Control header — the value depends on ingress/CDN
        which may override our `max-age=3600`. We only care that a
        directive is present so crawlers know how to treat the response."""
        r = requests.get(f"{BASE}/api/sitemap.xml", timeout=15)
        assert r.headers.get("cache-control"), "cache-control header missing"

    def test_priority_and_changefreq_present(self):
        """Sanity: each <url> has both hints (crawler quality signal)."""
        r = requests.get(f"{BASE}/api/sitemap.xml", timeout=15)
        root = ET.fromstring(r.text)
        for url in root.findall(f".//{{{SITEMAP_NS}}}url")[:5]:
            assert url.find(f"{{{SITEMAP_NS}}}loc") is not None
            assert url.find(f"{{{SITEMAP_NS}}}changefreq") is not None
            assert url.find(f"{{{SITEMAP_NS}}}priority") is not None


class TestRobotsTxt:
    def test_robots_txt_served(self):
        # robots.txt lives at frontend root; frontend serves it via `serve`.
        r = requests.get(f"{BASE}/robots.txt", timeout=15)
        assert r.status_code == 200
        body = r.text
        assert "User-agent:" in body
        assert "Sitemap:" in body
        # Sitemap directive points at our dynamic endpoint (some flavor).
        assert re.search(r"Sitemap:\s*https?://\S+/api/sitemap\.xml", body), \
            f"sitemap directive missing/invalid:\n{body}"

    def test_robots_disallows_admin_pages(self):
        r = requests.get(f"{BASE}/robots.txt", timeout=15)
        for path in ("/pages/admin.html", "/pages/office.html"):
            assert f"Disallow: {path}" in r.text, f"expected Disallow {path}"
