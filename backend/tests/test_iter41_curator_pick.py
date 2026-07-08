"""
Iteration 41 — Backend tests for POST /api/posts/{id}/curator-pick
(Escolha do Curador — silver seal for non-official posts).
"""
import os
import time
import requests
import pytest

BASE = os.environ.get("REACT_APP_BACKEND_URL", "https://cover-fetch.preview.emergentagent.com").rstrip("/")
API_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _get_token(email, password="Test1234!"):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={API_KEY}",
        json={"email": email, "password": password, "returnSecureToken": True},
        timeout=15,
    )
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def bob_token():
    return _get_token("qa.bob@example.com")


@pytest.fixture(scope="module")
def alice_token():
    return _get_token("qa.alice@example.com")


def _auth(t): return {"Authorization": f"Bearer {t}", "Content-Type": "application/json"}


def _me(t):
    return requests.get(f"{BASE}/api/users/me", headers=_auth(t), timeout=15).json()


def _publish(token, area, title_suffix="", is_official=False):
    body = {
        "area": area,
        "title": f"TEST_iter41 {area} {title_suffix} {int(time.time()*1000)}",
        "body": "Lorem ipsum. QA post used for curator-pick tests. Long enough to pass any min length.",
        "is_official": is_official,
    }
    r = requests.post(f"{BASE}/api/posts/publications", json=body, headers=_auth(token), timeout=20)
    r.raise_for_status()
    return r.json()


# ---------- Profile shape ----------
def test_profiles_shape(bob_token, alice_token):
    b = _me(bob_token); a = _me(alice_token)
    print("BOB:", b.get("username"), "areas=", b.get("curator_areas"), "is_admin=", b.get("is_admin"))
    print("ALICE:", a.get("username"), "areas=", a.get("curator_areas"), "is_admin=", a.get("is_admin"))
    assert b.get("username") == "qa_bob"
    assert a.get("username") == "qa_alice"


# ---------- Happy path + toggle ----------
def test_curator_pick_toggle_on_and_off(bob_token, alice_token):
    """Alice publishes a films non-official post; Bob (curator of films) picks it, then toggles OFF."""
    a_me = _me(alice_token)
    b_me = _me(bob_token)
    # Alice needs to be able to post films non-official — admin can, but is_official=False anyway.
    post = _publish(alice_token, "films", "pickable", is_official=False)
    pid = post["id"]
    assert post["is_official"] is False

    # Bob must be curator of films (or admin)
    if not (b_me.get("is_admin") or ("films" in (b_me.get("curator_areas") or []))):
        pytest.skip(f"Bob not curator of films: areas={b_me.get('curator_areas')}")

    # First pick (toggle ON)
    r = requests.post(f"{BASE}/api/posts/{pid}/curator-pick", headers=_auth(bob_token), timeout=15)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j.get("picked") is True
    assert j.get("picked_by_username") == "qa_bob"

    # GET post reflects picked_by_*
    g = requests.get(f"{BASE}/api/posts/{pid}", timeout=15).json()
    assert g.get("picked_by_uid")
    assert g.get("picked_by_username") == "qa_bob"
    assert g.get("picked_by_name")
    assert "picked_at" in g and g["picked_at"]

    # Second call — toggle OFF
    r2 = requests.post(f"{BASE}/api/posts/{pid}/curator-pick", headers=_auth(bob_token), timeout=15)
    assert r2.status_code == 200, r2.text
    j2 = r2.json()
    assert j2.get("picked") is False

    g2 = requests.get(f"{BASE}/api/posts/{pid}", timeout=15).json()
    assert not g2.get("picked_by_uid")
    assert not g2.get("picked_by_username")


# ---------- 400 own_post ----------
def test_curator_pick_own_post_400(bob_token):
    b_me = _me(bob_token)
    area = "films" if "films" in (b_me.get("curator_areas") or []) else (b_me.get("curator_areas") or ["books"])[0]
    post = _publish(bob_token, area, "ownpost", is_official=False)
    r = requests.post(f"{BASE}/api/posts/{post['id']}/curator-pick", headers=_auth(bob_token), timeout=15)
    assert r.status_code == 400, r.text
    assert "own_post" in r.text


# ---------- 400 already_official ----------
def test_curator_pick_already_official_400(bob_token, alice_token):
    # Alice (admin) can publish an official post in any area
    a_me = _me(alice_token)
    if not a_me.get("is_admin"):
        pytest.skip("Alice not admin")
    post = _publish(alice_token, "films", "official", is_official=True)
    assert post["is_official"] is True
    r = requests.post(f"{BASE}/api/posts/{post['id']}/curator-pick", headers=_auth(bob_token), timeout=15)
    assert r.status_code == 400, r.text
    assert "already_official" in r.text


# ---------- 403 not_curator_of_area ----------
def test_curator_pick_not_curator_of_area_403(bob_token, alice_token):
    b_me = _me(bob_token)
    if b_me.get("is_admin"):
        pytest.skip("Bob is admin — cannot test 403 area gate")
    if "people" in (b_me.get("curator_areas") or []):
        pytest.skip("Bob is curator of people — cannot test 403")
    # Alice posts in 'people' area, non-official
    post = _publish(alice_token, "people", "nogate", is_official=False)
    r = requests.post(f"{BASE}/api/posts/{post['id']}/curator-pick", headers=_auth(bob_token), timeout=15)
    assert r.status_code == 403, r.text
    assert "not_curator_of_area" in r.text


# ---------- 404 not found ----------
def test_curator_pick_not_found_404(bob_token):
    r = requests.post(f"{BASE}/api/posts/definitely-not-real-post-id-xyz/curator-pick",
                      headers=_auth(bob_token), timeout=15)
    assert r.status_code == 404
