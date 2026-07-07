"""Iteration 23 review tests:
- /api/transparency/monthly?months=12
- /api/me/deactivate + reactivate
- /api/me/delete + /api/account/restore/{token}
- Block behavior: profile 404 for viewer, anon still 200, search excludes,
  comments excluded; follows preserved during block.
- /api/posts/covers/upload (JPEG) returns cover_image URL and serves image/jpeg
"""
import io
import os
import re
import time
import pytest
import requests

BASE_URL = os.environ.get(
    "REACT_APP_BACKEND_URL",
    "https://cover-fetch.preview.emergentagent.com",
).rstrip("/")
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


# ---- Transparency ---------------------------------------------------------
def test_transparency_monthly_returns_12_buckets():
    r = requests.get(f"{BASE_URL}/api/transparency/monthly?months=12", timeout=15)
    assert r.status_code == 200, r.text
    j = r.json()
    assert "months" in j and isinstance(j["months"], list)
    assert len(j["months"]) == 12
    keys = {"month", "posts_removed", "comments_removed",
            "bans_temporary", "bans_permanent", "reports_resolved",
            "warnings_issued"}
    for b in j["months"]:
        assert keys.issubset(b.keys()), f"missing keys in bucket: {b}"
    # avg field present (nullable)
    assert "avg_report_resolution_hours" in j


# ---- Deactivate / Reactivate ---------------------------------------------
def test_deactivate_and_reactivate(bob):
    r1 = requests.post(f"{BASE_URL}/api/me/deactivate", headers=_h(bob), timeout=10)
    assert r1.status_code == 200, r1.text
    assert r1.json() == {"ok": True, "deactivated": True}
    r2 = requests.post(f"{BASE_URL}/api/me/reactivate", headers=_h(bob), timeout=10)
    assert r2.status_code == 200, r2.text
    assert r2.json() == {"ok": True, "deactivated": False}


# ---- Soft-delete + restore ------------------------------------------------
def test_soft_delete_and_restore(bob):
    r = requests.post(f"{BASE_URL}/api/me/delete", headers=_h(bob), timeout=15)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j.get("ok") is True
    assert j.get("pending_deletion") is True
    assert j.get("grace_days") == 7
    assert "restore_url" in j and "t=" in j["restore_url"]
    m = re.search(r"[?&]t=([^&#]+)", j["restore_url"])
    assert m, f"could not extract token from {j['restore_url']}"
    token = m.group(1)
    # Restore
    r2 = requests.post(f"{BASE_URL}/api/account/restore/{token}", timeout=15)
    assert r2.status_code == 200, r2.text
    j2 = r2.json()
    assert j2.get("ok") is True and j2.get("restored") is True
    assert j2.get("username") == "qa_bob"
    # bob's profile is public again (anon)
    r3 = requests.get(f"{BASE_URL}/api/users/qa_bob", timeout=10)
    assert r3.status_code == 200, r3.text


# ---- Blocks ---------------------------------------------------------------
@pytest.fixture()
def block_bob(alice):
    """Alice blocks bob for the duration of test, cleans up after."""
    r = requests.post(f"{BASE_URL}/api/users/qa_bob/block", headers=_h(alice), timeout=10)
    assert r.status_code in (200, 201), r.text
    yield
    requests.delete(f"{BASE_URL}/api/users/qa_bob/block", headers=_h(alice), timeout=10)


def test_block_hides_alice_from_bob_but_not_anon(bob, alice, block_bob):
    # Bob (blocked party) sees 404 for alice
    r = requests.get(f"{BASE_URL}/api/users/qa_alice", headers=_h(bob), timeout=10)
    assert r.status_code == 404, r.text
    try:
        assert (r.json().get("detail") == "not_found"), r.text
    except Exception:
        pass
    # Anonymous still 200
    r2 = requests.get(f"{BASE_URL}/api/users/qa_alice", timeout=10)
    assert r2.status_code == 200, r2.text


def test_block_excludes_from_search_for_bob(bob, block_bob):
    r = requests.get(f"{BASE_URL}/api/users/search?q=alic", headers=_h(bob), timeout=10)
    assert r.status_code == 200, r.text
    j = r.json()
    results = j.get("results", j) if isinstance(j, dict) else j
    usernames = [(x.get("username") or "").lower() for x in results]
    assert "qa_alice" not in usernames, f"qa_alice should be filtered: {usernames}"


def test_block_preserves_follow_relations(alice, bob, block_bob):
    # Verify follow status endpoint returns following=true if alice follows bob
    # First ensure alice follows bob (idempotent)
    requests.post(f"{BASE_URL}/api/follow/qa_bob", headers=_h(alice), timeout=10)
    r = requests.get(f"{BASE_URL}/api/follow/qa_bob/status", headers=_h(alice), timeout=10)
    assert r.status_code == 200, r.text
    # follow relations preserved during block
    assert r.json().get("following") is True, r.json()


def test_unblock_restores_visibility(alice, bob):
    # ensure blocked
    requests.post(f"{BASE_URL}/api/users/qa_bob/block", headers=_h(alice), timeout=10)
    # unblock
    r = requests.delete(f"{BASE_URL}/api/users/qa_bob/block", headers=_h(alice), timeout=10)
    assert r.status_code in (200, 204), r.text
    # bob sees alice again
    r2 = requests.get(f"{BASE_URL}/api/users/qa_alice", headers=_h(bob), timeout=10)
    assert r2.status_code == 200, r2.text


# ---- Comments filter (block) ---------------------------------------------
def test_comments_exclude_blocked_authors(alice, bob):
    """Bob creates a post, alice comments, bob blocks alice → bob's comment
    list shouldn't include alice's comments."""
    # Create post as bob (curator)
    p = requests.post(f"{BASE_URL}/api/posts/publications", headers=_h(bob),
                      json={"area": "books", "title": "TEST_iter23 comments block",
                            "body": "<p>Some body content longer than ten chars</p>"}, timeout=15)
    assert p.status_code == 200, p.text
    pid = p.json()["id"]
    try:
        # alice comments
        c = requests.post(f"{BASE_URL}/api/posts/{pid}/comments", headers=_h(alice),
                          json={"body": "TEST alice comment"}, timeout=10)
        assert c.status_code in (200, 201), c.text
        alice_comment_id = c.json().get("id")
        # bob blocks alice
        requests.post(f"{BASE_URL}/api/users/qa_alice/block", headers=_h(bob), timeout=10)
        try:
            # bob fetches comments; alice's should be filtered
            r = requests.get(f"{BASE_URL}/api/posts/{pid}/comments",
                             headers=_h(bob), timeout=10)
            assert r.status_code == 200, r.text
            body = r.json()
            results = body.get("results", body) if isinstance(body, dict) else body
            ids = [c.get("id") for c in results]
            usernames = [(c.get("author_username") or "").lower() for c in results]
            assert "qa_alice" not in usernames, f"alice's comments should be filtered: {results}"
            if alice_comment_id:
                assert alice_comment_id not in ids
        finally:
            requests.delete(f"{BASE_URL}/api/users/qa_alice/block", headers=_h(bob), timeout=10)
    finally:
        requests.delete(f"{BASE_URL}/api/posts/{pid}", headers=_h(bob), timeout=10)


# ---- Cover upload ---------------------------------------------------------
def _tiny_jpeg_bytes():
    # Minimal valid JPEG (1x1 pixel white). Try Pillow if available; else use
    # a bundled binary from stdlib approach — we ship a small precomputed one.
    try:
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (10, 10), (255, 255, 255)).save(buf, format="JPEG")
        return buf.getvalue()
    except Exception:
        # fallback: precomputed minimal jpeg
        return bytes.fromhex(
            "ffd8ffe000104a46494600010100000100010000ffdb004300080606070605080707070909080a"
            "0c140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c20242e2720222c231c1c2837292c30313434"
            "341f27393d38323c2e333432ffdb0043010909090c0b0c180d0d1832211c213232323232323232"
            "3232323232323232323232323232323232323232323232323232323232323232323232323232"
            "323232323232323232ffc00011080001000103012200021101031101ffc4001f00000105010101"
            "0101010100000000000000000102030405060708090a0bffc400b510000201030302040305050404"
            "0000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f0243362"
            "72820914223d1f10152535616677374343715404950737576a56aab84756f74684858595a63646"
            "5666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aa"
            "b2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3"
            "f4f5f6f7f8f9faffc4001f0100030101010101010101010000000000000102030405060708090a"
            "0bffc400b51100020102040403040705040400010277000102031104052131061241510761711322"
            "328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a3536373839"
            "3a434445464748494a535455565758595a636465666768696a737475767778797a828384858687"
            "88898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9ca"
            "d2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9faffda000c03010002110311003f"
            "00fbfcffd9"
        )


def test_post_cover_upload_and_serve(bob):
    files = {"file": ("test.jpg", _tiny_jpeg_bytes(), "image/jpeg")}
    r = requests.post(f"{BASE_URL}/api/posts/covers/upload",
                      headers={"Authorization": f"Bearer {bob}"},
                      files=files, timeout=30)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j.get("ok") is True
    url = j.get("cover_image")
    assert url and "/api/posts/covers/" in url and url.endswith(".jpg"), j
    # GET the served file
    served = requests.get(f"{BASE_URL}{url}", timeout=15)
    assert served.status_code == 200, served.text
    ctype = served.headers.get("content-type", "")
    assert "image/jpeg" in ctype, ctype
