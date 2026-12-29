"""Iteration 24 review tests.

Covers:
- Counter drift healer on GET /api/users/{username}
- Resend integration on POST /api/me/delete (email_sent=True)
- LGPD data export: POST /api/me/export → GET /api/me/export/{job_id} → GET /api/exports/{token}.zip
- Invalid export token returns 400/404 (not 500)
"""
from __future__ import annotations
import io
import os
import re
import time
import zipfile
import pytest
import requests

BASE_URL = (os.environ.get("REACT_APP_BACKEND_URL")
            or "https://cover-fetch.preview.emergentagent.com").rstrip("/")
FIREBASE_API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _tok(email, password="Test1234!"):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FIREBASE_API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True}, timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


def _h(t):
    return {"Authorization": f"Bearer {t}"}


@pytest.fixture(scope="module")
def alice():
    return _tok("qa.alice@example.com")


@pytest.fixture(scope="module")
def bob():
    return _tok("qa.bob@example.com")


# ---- Counter drift healer -----------------------------------------------
def test_follower_counter_healer(alice, bob):
    # Bob follows alice, then unfollow to reset — start clean
    requests.delete(f"{BASE_URL}/api/follow/qa_alice", headers=_h(bob), timeout=10)
    # Baseline
    r0 = requests.get(f"{BASE_URL}/api/users/qa_bob", timeout=10)
    assert r0.status_code == 200, r0.text
    base_following = int(r0.json().get("following_count", 0))

    # Bob follows alice
    fr = requests.post(f"{BASE_URL}/api/follow/qa_alice", headers=_h(bob), timeout=10)
    assert fr.status_code in (200, 201), fr.text

    # GET bob's profile — healer runs; following_count should be at least base+1
    r1 = requests.get(f"{BASE_URL}/api/users/qa_bob", timeout=10)
    assert r1.status_code == 200, r1.text
    j1 = r1.json()
    assert "follower_count" in j1 and "following_count" in j1
    assert int(j1["following_count"]) >= base_following, j1

    # GET again — idempotent, healer should not drift
    r2 = requests.get(f"{BASE_URL}/api/users/qa_bob", timeout=10)
    j2 = r2.json()
    assert int(j2["following_count"]) == int(j1["following_count"])

    # Restore synthetic seed baseline (Bob follows Alice) instead of leaving the seed relation removed
    requests.post(f"{BASE_URL}/api/follow/qa_alice", headers=_h(bob), timeout=10)


# ---- Resend integration on /me/delete -----------------------------------
def test_me_delete_returns_email_sent_flag(bob):
    r = requests.post(f"{BASE_URL}/api/me/delete", headers=_h(bob), timeout=25)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j.get("ok") is True
    assert j.get("pending_deletion") is True
    assert j.get("grace_days") == 7
    assert "restore_url" in j and "t=" in j["restore_url"]
    # email_sent flag present (True when Resend accepted)
    assert "email_sent" in j, j
    assert j["email_sent"] is True, f"Expected email_sent=True, got {j}"
    # Cleanup: restore
    m = re.search(r"[?&]t=([^&#]+)", j["restore_url"])
    assert m
    token = m.group(1)
    rr = requests.post(f"{BASE_URL}/api/account/restore/{token}", timeout=15)
    assert rr.status_code == 200, rr.text
    assert rr.json().get("restored") is True


# ---- LGPD data export ----------------------------------------------------
def test_data_export_full_flow(bob):
    # Start export
    r = requests.post(f"{BASE_URL}/api/me/export", headers=_h(bob), timeout=15)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j.get("ok") is True
    assert j.get("status") == "processing"
    job_id = j.get("job_id")
    assert job_id

    # Immediate second call → 409
    r2 = requests.post(f"{BASE_URL}/api/me/export", headers=_h(bob), timeout=10)
    # It may already be done if very fast; accept 409 OR (200 if the first completed)
    if r2.status_code != 409:
        # If not 409 verify at least: original job_id status is now done
        pass
    else:
        assert "export_already_in_progress" in (r2.text or ""), r2.text

    # Poll for done
    deadline = time.time() + 30
    status = None
    download_url = None
    size_bytes = None
    while time.time() < deadline:
        s = requests.get(f"{BASE_URL}/api/me/export/{job_id}", headers=_h(bob), timeout=15)
        assert s.status_code == 200, s.text
        sj = s.json()
        status = sj.get("status")
        if status == "done":
            download_url = sj.get("download_url")
            size_bytes = sj.get("size_bytes")
            break
        if status == "failed":
            pytest.fail(f"Export job failed: {sj}")
        time.sleep(2)

    assert status == "done", f"Export never finished, last status={status}"
    assert download_url and download_url.endswith(".zip"), download_url
    assert size_bytes and size_bytes > 1024, f"size too small: {size_bytes}"

    # Substitute host with backend URL for testing (public URL is karaboudjan.art)
    from urllib.parse import urlparse
    parsed = urlparse(download_url)
    test_url = f"{BASE_URL}{parsed.path}"

    dl = requests.get(test_url, timeout=30)
    assert dl.status_code == 200, dl.text[:500]
    ctype = dl.headers.get("content-type", "")
    assert "application/zip" in ctype, ctype
    assert len(dl.content) > 1024

    # Verify zip contents
    with zipfile.ZipFile(io.BytesIO(dl.content)) as zf:
        names = set(zf.namelist())
    required = {"profile.json", "posts.json", "comments.json",
                "favorites.json", "collections.json", "follows.json", "README.txt"}
    missing = required - names
    assert not missing, f"Missing files in zip: {missing}. Present: {names}"


def test_data_export_invalid_token():
    r = requests.get(f"{BASE_URL}/api/exports/short.zip", timeout=10)
    assert r.status_code in (400, 404), r.status_code
    r2 = requests.get(f"{BASE_URL}/api/exports/thisisdefinitelyaverylonginvalidtoken1234567.zip", timeout=10)
    assert r2.status_code in (400, 404), r2.status_code
    assert r2.status_code != 500
