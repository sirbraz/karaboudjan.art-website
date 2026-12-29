"""Iteration 51: publications filter, deep OL pagination, feed kind filter."""
import os
from pathlib import Path
import pytest
import requests

def _load_base():
    v = os.environ.get("REACT_APP_BACKEND_URL")
    if not v:
        try:
            for line in open(Path(__file__).resolve().parents[2] / "frontend" / ".env"):
                if line.startswith("REACT_APP_BACKEND_URL="):
                    v = line.split("=", 1)[1].strip()
                    break
        except Exception:
            pass
    assert v, "REACT_APP_BACKEND_URL missing"
    return v.rstrip("/")

BASE_URL = _load_base()


def test_posts_kind_publication_only():
    r = requests.get(f"{BASE_URL}/api/posts", params={"limit": 12, "kind": "publication"}, timeout=30)
    assert r.status_code == 200
    data = r.json()
    items = data.get("results") or data.get("items") if isinstance(data, dict) else data
    assert isinstance(items, list) and len(items) > 0
    for it in items:
        assert it.get("kind") == "publication", f"Non-publication item found: {it.get('kind')} / {it.get('id')}"


def test_posts_kind_recommendation_only():
    r = requests.get(f"{BASE_URL}/api/posts", params={"limit": 12, "kind": "recommendation"}, timeout=30)
    assert r.status_code == 200
    data = r.json()
    items = data.get("results") or data.get("items") if isinstance(data, dict) else data
    assert isinstance(items, list)
    for it in items:
        assert it.get("kind") == "recommendation"
    # community should have at least the 'Essencial' review
    assert len(items) >= 1


def _login(email, password):
    r = requests.post(f"{BASE_URL}/api/auth/login", json={"email": email, "password": password}, timeout=30)
    if r.status_code != 200:
        pytest.skip(f"login failed: {r.status_code} {r.text[:200]}")
    tok = r.json().get("token") or r.json().get("id_token") or r.json().get("access_token")
    if not tok:
        # try session cookie style
        return r.cookies, None
    return None, tok


def test_feed_kind_publication_authenticated():
    # try firebase style: /api/auth/session-login or basic login
    # Attempt a few common auth patterns
    session = requests.Session()
    # Try /api/auth/login
    r = session.post(f"{BASE_URL}/api/auth/login", json={"email": "qa.alice@example.com", "password": "Test1234!"}, timeout=30)
    headers = {}
    if r.status_code == 200:
        j = r.json()
        tok = j.get("token") or j.get("id_token") or j.get("access_token") or j.get("idToken")
        if tok:
            headers["Authorization"] = f"Bearer {tok}"
    # Try feed with kind filter
    r2 = session.get(f"{BASE_URL}/api/feed", params={"limit": 60, "kind": "publication"}, headers=headers, timeout=30)
    if r2.status_code == 401:
        pytest.skip("feed requires auth we couldn't obtain via REST")
    assert r2.status_code == 200, r2.text[:300]
    data = r2.json()
    items = data.get("results") or data.get("items") if isinstance(data, dict) else data
    for it in items or []:
        assert it.get("kind") == "publication", f"non-pub in feed: {it.get('kind')}"


def test_books_page1_15():
    r = requests.get(f"{BASE_URL}/api/books", params={"page": 1, "limit": 15}, timeout=60)
    assert r.status_code == 200
    j = r.json()
    items = j.get("results") or j.get("items") or j.get("books") or []
    assert len(items) == 15
    tp = j.get("total_pages") or j.get("totalPages") or 0
    assert tp >= 90, f"total_pages too low: {tp}"


@pytest.mark.parametrize("page", [50, 100])
def test_books_deep_pagination(page):
    r = requests.get(f"{BASE_URL}/api/books", params={"page": page, "limit": 15}, timeout=90)
    assert r.status_code == 200, r.text[:300]
    j = r.json()
    items = j.get("results") or j.get("items") or j.get("books") or []
    assert len(items) == 15, f"page {page}: only {len(items)} items"
    # basic structure check
    for b in items[:3]:
        assert b.get("title") or b.get("work_key") or b.get("id")
