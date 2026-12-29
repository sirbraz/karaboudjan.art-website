"""Iter44 — Badge unlock notification pipeline + regression.

Covers:
  * Reaction emoji list (frontend static check via file scan).
  * Badge unlock triggers deterministic notification.
  * /api/notifications/me returns kind=badge_unlocked.
  * Regression on core write endpoints still succeed (favorites, publications,
    follow) — award_new_badges is fire-and-forget behind try/except.
"""
from __future__ import annotations
import os
from pathlib import Path
import time
import requests
import pytest
import re
import pathlib

BASE = os.environ.get("REACT_APP_BACKEND_URL", "").rstrip("/")
if not BASE:
    with open(Path(__file__).resolve().parents[2] / "frontend" / ".env") as fh:
        for ln in fh:
            if ln.startswith("REACT_APP_BACKEND_URL="):
                BASE = ln.split("=", 1)[1].strip().rstrip("/")
                break
assert BASE

FB_KEY = "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4"


def _login(email, pw):
    r = requests.post(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={FB_KEY}",
        json={"email": email, "password": pw, "returnSecureToken": True}, timeout=15)
    r.raise_for_status()
    return r.json()["idToken"]


@pytest.fixture(scope="module")
def alice_headers():
    return {"Authorization": f"Bearer {_login('qa.alice@example.com', 'Test1234!')}"}


@pytest.fixture(scope="module")
def bob_headers():
    return {"Authorization": f"Bearer {_login('qa.bob@example.com', 'Test1234!')}"}


# ---------------------------------------------------------------- Task 1 code
class TestReactionEmojis:
    def test_emoji_order_in_post_js(self):
        p = (pathlib.Path(__file__).resolve().parents[2] / "frontend" / "assets/js/post.js").read_text(encoding="utf-8")
        m = re.search(r"REACTION_EMOJIS\s*=\s*\[([^\]]+)\]", p)
        assert m, "REACTION_EMOJIS not found"
        raw = m.group(1)
        emojis = [s.strip().strip('"').strip("'") for s in raw.split(",") if s.strip()]
        # Expect exactly 6 with 😂 at position 5 (index 4) before 🎯
        assert len(emojis) == 6, f"expected 6 emojis got {emojis}"
        assert emojis[4] == "😂", f"emoji 5 should be 😂, got {emojis[4]}"
        assert emojis[5] == "🎯", f"last should be 🎯, got {emojis[5]}"
        assert emojis == ["❤️", "👏", "😮", "🤔", "😂", "🎯"], f"unexpected order {emojis}"


# ------------------------------------------------------------ Task 2/3 code review
class TestBadgesCollapsibleCode:
    def test_badges_js_has_toggle_and_pager(self):
        src = (pathlib.Path(__file__).resolve().parents[2] / "frontend" / "assets/js/badges.js").read_text(encoding="utf-8")
        assert "PREVIEW_COUNT = 4" in src
        assert "PAGE_SIZE = 12" in src
        assert 'data-testid="badges-toggle"' in src
        assert 'data-testid="badges-pager"' in src
        assert 'data-testid="badges-prev"' in src
        assert 'data-testid="badges-next"' in src
        assert 'data-testid="badges-page-info"' in src
        assert 'aria-expanded' in src


class TestShelfBookCode:
    def test_favorites_js_shelf_book_structure(self):
        src = (pathlib.Path(__file__).resolve().parents[2] / "frontend" / "assets/js/favorites.js").read_text(encoding="utf-8")
        assert 'class="shelf-book"' in src
        assert 'shelf-book__cover' in src
        assert 'shelf-book__title' in src
        assert 'shelf-book__year' in src
        assert 'shelf-book__ribbon' in src
        assert 'shelf-book__ribbon--${listKey}' in src or "shelf-book__ribbon--" in src
        # remove btn present but hover-only in css
        assert 'shelf-book__remove' in src
        assert 'data-testid="shelf-book-card-' in src
        assert 'data-testid="shelf-unlist-' in src

    def test_css_ribbon_colors_and_hover(self):
        # Updated with documented history: the original flat ribbon colors
        # (#4CAF50/#0088A9/#B8860B/#6B7280) were replaced by gradients in
        # commit 9532987 (current CSS lines ~753-756); hover/opacity contract
        # remains unchanged.
        css = (pathlib.Path(__file__).resolve().parents[2] / "frontend" / "assets/css/minha-estante.css").read_text(encoding="utf-8")
        assert "#5EC062" in css and "#3D9440" in css and "shelf-book__ribbon--read" in css
        assert "#0EA3C4" in css and "#006D89" in css and "shelf-book__ribbon--reading" in css
        assert "#C9A063" in css and "#8B6B33" in css and "shelf-book__ribbon--want" in css
        assert "#9A938D" in css and "#6B6560" in css and "shelf-book__ribbon--dropped" in css
        # remove hidden by default (opacity: 0), visible on hover
        assert re.search(r"\.shelf-book__remove\s*\{[^}]*opacity:\s*0", css, re.S), "remove btn should default opacity 0"
        assert ".shelf-book:hover .shelf-book__remove" in css


class TestNotificationsJsBadgeUnlocked:
    def test_notif_kind_badge_unlocked_rendered(self):
        src = (pathlib.Path(__file__).resolve().parents[2] / "frontend" / "assets/js/notifications.js").read_text(encoding="utf-8")
        assert 'kind === "badge_unlocked"' in src
        assert "desbloqueou" in src
        assert "/pages/profile.html" in src


# --------------------------------------------------------- Task 4 backend flow
COLLECTOR_5 = "collector_5"


def _get_notif_ids(headers):
    r = requests.get(f"{BASE}/api/notifications/me?limit=100", headers=headers, timeout=15)
    assert r.status_code == 200, r.text
    return [n.get("id") for n in r.json().get("results", [])]


def _delete_notif(headers, nid):
    try:
        requests.delete(f"{BASE}/api/notifications/{nid}", headers=headers, timeout=10)
    except Exception:
        pass


class TestBadgeUnlockNotification:
    """Create 2 collections to push Alice from N to N+2, aiming to unlock
    collector_5 (threshold 5). Cleanup at the end."""

    @pytest.fixture(scope="class")
    def created_ids(self, alice_headers):
        # Pre-clean any stale badge_unlocked notif for collector_5 so idempotency
        # test can verify fresh creation.
        r = requests.get(f"{BASE}/api/badges/me", headers=alice_headers, timeout=15)
        assert r.status_code == 200
        me_before = r.json()
        # If already unlocked, delete the deterministic notif so we can re-check.
        # We can't fetch uid directly, but the endpoint DELETE /notifications/{id}
        # will 404 gracefully if it doesn't exist.
        # We'll discover the notif id after creating collections.
        colls = requests.get(f"{BASE}/api/collections/me", headers=alice_headers, timeout=15)
        assert colls.status_code == 200
        # Determine how many to create to reach >= 5
        try:
            cur_count = len(colls.json().get("results", []))
        except Exception:
            cur_count = 0
        needed = max(0, 5 - cur_count) if COLLECTOR_5 not in me_before.get("unlocked", []) else 1
        # Always create at least 1 to exercise the badge hook
        if needed < 1:
            needed = 1

        ids = []
        for i in range(needed):
            payload = {"name": f"TEST_iter44_c{int(time.time())}_{i}", "description": "iter44 badge test"}
            rc = requests.post(f"{BASE}/api/collections", headers=alice_headers, json=payload, timeout=15)
            assert rc.status_code in (200, 201), rc.text
            ids.append(rc.json().get("id"))
            time.sleep(0.4)
        # Give backend time for fire-and-forget notification write
        time.sleep(2)
        yield ids, me_before
        # cleanup
        for cid in ids:
            try:
                requests.delete(f"{BASE}/api/collections/{cid}", headers=alice_headers, timeout=10)
            except Exception:
                pass

    def test_badges_me_now_includes_collector_5(self, alice_headers, created_ids):
        ids, _me_before = created_ids
        r = requests.get(f"{BASE}/api/badges/me", headers=alice_headers, timeout=15)
        assert r.status_code == 200
        unlocked = r.json().get("unlocked", [])
        # Given we created enough to reach 5, collector_5 must now be unlocked
        assert COLLECTOR_5 in unlocked, f"collector_5 not unlocked. unlocked={unlocked}"

    def test_notification_created_for_badge(self, alice_headers, created_ids):
        r = requests.get(f"{BASE}/api/notifications/me?limit=100", headers=alice_headers, timeout=15)
        assert r.status_code == 200
        notifs = r.json().get("results", [])
        badge_notifs = [n for n in notifs if n.get("kind") == "badge_unlocked"
                        and n.get("badge_id") == COLLECTOR_5]
        assert badge_notifs, f"no badge_unlocked notif for collector_5. sample kinds: {[n.get('kind') for n in notifs[:20]]}"
        n = badge_notifs[0]
        assert n.get("badge_name") == "Organizador(a)"
        # Deterministic id format
        assert str(n.get("id", "")).startswith("badge_") and n.get("id", "").endswith(f"_{COLLECTOR_5}")

    def test_notification_id_is_idempotent(self, alice_headers, created_ids):
        """Trigger award_new_badges again by touching badges/me (which persists
        snapshot) — the deterministic id should keep a single notif."""
        # Make a benign extra call
        requests.get(f"{BASE}/api/badges/me", headers=alice_headers, timeout=15)
        time.sleep(1)
        r = requests.get(f"{BASE}/api/notifications/me?limit=100", headers=alice_headers, timeout=15)
        collector_notifs = [n for n in r.json().get("results", [])
                            if n.get("kind") == "badge_unlocked" and n.get("badge_id") == COLLECTOR_5]
        assert len(collector_notifs) == 1, f"duplicate badge notifs: {len(collector_notifs)}"


# ------------------------------------------------------------ Regression
class TestRegressionCoreWrites:
    def test_favorites_add_still_works(self, alice_headers):
        # Any known public post — use the canonical trending endpoint
        # (/api/posts/trending; the old /api/trending/posts path never existed).
        r = requests.get(f"{BASE}/api/posts/trending?limit=1", timeout=10)
        assert r.status_code == 200 and r.json().get("results"), f"expected trending posts: {r.status_code} {r.text[:200]}"
        pid = r.json()["results"][0].get("id")
        rf = requests.post(f"{BASE}/api/favorites/{pid}", headers=alice_headers, timeout=15)
        assert rf.status_code in (200, 201, 409), rf.text
        # cleanup
        requests.delete(f"{BASE}/api/favorites/{pid}", headers=alice_headers, timeout=10)

    def test_follow_still_works(self, alice_headers, bob_headers):
        # Alice follows Bob then unfollows; restore baseline follow afterwards.
        r = requests.post(f"{BASE}/api/follow/qa_bob", headers=alice_headers, timeout=15)
        assert r.status_code in (200, 201, 409), r.text
        requests.delete(f"{BASE}/api/follow/qa_bob", headers=alice_headers, timeout=10)
        requests.post(f"{BASE}/api/follow/qa_bob", headers=alice_headers, timeout=15)

    def test_reading_lists_still_ok(self, alice_headers):
        book_id = f"test_book_iter44_{int(time.time())}"
        r = requests.post(f"{BASE}/api/lists/reading", headers=alice_headers,
                          json={"book_id": book_id}, timeout=15)
        assert r.status_code in (200, 201), r.text
        requests.delete(f"{BASE}/api/lists/reading/{book_id}", headers=alice_headers, timeout=10)
