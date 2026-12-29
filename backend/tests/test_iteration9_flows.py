"""Iteration 9 backend tests:
- GET /api/collections/popular  — materialised score field, ordered desc
- POST /collections/{id}/items and DELETE /collections/{id}/items/{pid}
  must update `favorite_score` + `score_updated_at` on the doc
- GET /api/collections/recent   — newest non-empty collections
- Backfill script exits 0 and writes favorite_score
"""
import os
import sys
from pathlib import Path
import subprocess
import time
import uuid
from datetime import datetime, timezone

import pytest
import requests

BASE = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _token(email):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": "Test1234!", "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


def H(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="session")
def tok_alice():
    return _token("qa.alice@example.com")


@pytest.fixture(scope="session")
def tok_bob():
    return _token("qa.bob@example.com")


# ---------- POPULAR ----------
def test_popular_returns_200_with_score():
    r = requests.get(f"{BASE}/api/collections/popular?limit=5", timeout=30)
    assert r.status_code == 200, r.text
    data = r.json()
    assert "results" in data and isinstance(data["results"], list)
    for e in data["results"]:
        assert "collection" in e and "preview_posts" in e and "owner" in e
        assert "score" in e and isinstance(e["score"], int)
    # sorted desc by score
    scores = [e["score"] for e in data["results"]]
    assert scores == sorted(scores, reverse=True), scores


# ---------- Firestore direct read to verify materialised fields ----------
def _fs():
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from auth_firebase import fs  # noqa
    return fs


def _get_col_doc(cid):
    fs = _fs()
    snap = fs.collection("favorite_collections").document(cid).get()
    return snap.to_dict() if snap.exists else None


@pytest.fixture
def bob_post(tok_bob):
    r = requests.post(
        f"{BASE}/api/posts/publications", headers=H(tok_bob),
        json={"area": "books", "title": f"QA-i9 {uuid.uuid4().hex[:6]}",
              "body": "Body i9 materialised score test 12345"},
        timeout=20,
    )
    assert r.status_code in (200, 201), r.text
    pid = r.json()["id"]
    yield pid
    requests.delete(f"{BASE}/api/posts/{pid}", headers=H(tok_bob), timeout=15)


@pytest.fixture
def alice_col(tok_alice):
    r = requests.post(
        f"{BASE}/api/collections", headers=H(tok_alice),
        json={"name": f"QA-i9-{uuid.uuid4().hex[:6]}"}, timeout=15,
    )
    assert r.status_code == 200, r.text
    cid = r.json()["id"]
    yield cid
    requests.delete(f"{BASE}/api/collections/{cid}", headers=H(tok_alice), timeout=15)


def test_add_item_updates_favorite_score_and_timestamp(tok_alice, alice_col, bob_post):
    before = _get_col_doc(alice_col) or {}
    assert "favorite_score" not in before or True  # may be absent initially

    r = requests.post(f"{BASE}/api/collections/{alice_col}/items",
                      headers=H(tok_alice),
                      json={"post_id": bob_post}, timeout=20)
    assert r.status_code == 200, r.text

    time.sleep(0.5)
    doc = _get_col_doc(alice_col)
    assert doc is not None
    assert "favorite_score" in doc, f"missing favorite_score: {doc.keys()}"
    assert isinstance(doc["favorite_score"], int)
    assert "score_updated_at" in doc
    # timestamp within 30 s
    dt = datetime.fromisoformat(doc["score_updated_at"].replace("Z", "+00:00"))
    delta = (datetime.now(timezone.utc) - dt).total_seconds()
    assert 0 <= delta <= 30, f"score_updated_at not fresh: delta={delta}s"

    # DELETE item: score should refresh too
    r = requests.delete(f"{BASE}/api/collections/{alice_col}/items/{bob_post}",
                        headers=H(tok_alice), timeout=20)
    assert r.status_code == 200, r.text
    time.sleep(0.5)
    doc2 = _get_col_doc(alice_col)
    assert "score_updated_at" in doc2
    dt2 = datetime.fromisoformat(doc2["score_updated_at"].replace("Z", "+00:00"))
    delta2 = (datetime.now(timezone.utc) - dt2).total_seconds()
    assert delta2 <= 30, f"remove-item did not refresh timestamp: delta={delta2}s"


# ---------- RECENT ----------
def test_recent_returns_sorted_desc_by_created_at():
    r = requests.get(f"{BASE}/api/collections/recent?limit=12", timeout=30)
    assert r.status_code == 200, r.text
    data = r.json()
    assert "results" in data and isinstance(data["results"], list)
    dates = []
    for e in data["results"]:
        assert "collection" in e and "preview_posts" in e and "owner" in e
        c = e["collection"]
        # non-empty
        assert (c.get("item_count") or 0) > 0
        dates.append(c.get("created_at"))
    assert dates == sorted(dates, reverse=True), dates


def test_recent_limit_respected():
    r = requests.get(f"{BASE}/api/collections/recent?limit=3", timeout=30)
    assert r.status_code == 200
    assert len(r.json()["results"]) <= 3


# ---------- Backfill script ----------
def test_backfill_script_runs():
    p = subprocess.run(
        [sys.executable, "-m", "scripts.backfill_collection_scores"],
        cwd=str(Path(__file__).resolve().parents[1]), capture_output=True, text=True, timeout=180,
    )
    assert p.returncode == 0, f"stdout={p.stdout}\nstderr={p.stderr}"
    # log should mention "Done."
    assert "Done" in (p.stdout + p.stderr)
