"""Reproducible synthetic seed for the isolated Karaboudjan integration suite.

Safety: this script refuses to run unless all Firebase endpoints are loopback
emulators, the project id is a ``demo-*`` project and the service-account file
is a synthetic demo credential (see ``_env_guard.py``). It clears ONLY the
selected demo emulator project.

Usage (from ``backend/`` with the isolated emulator env exported):
    python tests/seed_synthetic.py
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

from _env_guard import (  # noqa: E402
    DEFAULT_DEMO_PROJECT,
    validate_demo_credentials_file,
    validate_emulator_host,
    validate_project_id,
)

PROJECT = os.environ.get("SEED_PROJECT", DEFAULT_DEMO_PROJECT)
ALICE_UID = "8itb7O3u30cu4QRL1XDakgtjc3e2"
BOB_UID = "2rluwB9YdOf8495sk9eMxFlvZqc2"
BUBBLES_UID = "bubbles0000000000000000000000"
JULIAN_UID = "julian00000000000000000000001"
TARGET_UID = "target00000000000000000000001"
ALICE_COL = "092ba98c7f0b4c3fa34a721ab1ac848f"
LILLY_POST = "d6f94d3e7e4946cdb43cf792a4334bd4"
TEST_PASSWORD = "Test1234!"
JULIAN_WANT_BOOK = "OL16921114W"

USERS = [
    {
        "uid": ALICE_UID,
        "email": "qa.alice@example.com",
        "name": "QA Alice",
        "username": "qa_alice",
    },
    {
        "uid": BOB_UID,
        "email": "qa.bob@example.com",
        "name": "QA Bob",
        "username": "qa_bob",
    },
    {
        "uid": BUBBLES_UID,
        "email": "qa.bubbles@example.com",
        "name": "Bubbles",
        "username": "bubbles",
    },
    {
        "uid": JULIAN_UID,
        "email": "qa.julian@example.com",
        "name": "Julian QA",
        "username": "julian",
    },
    # Dedicated non-curator target for admin-toggle tests; never used by other suites,
    # so mutating it cannot race featured-curator/soft-delete expectations on qa_bob.
    {
        "uid": TARGET_UID,
        "email": "qa.target@example.com",
        "name": "QA Target",
        "username": "qa_target",
    },
]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _emulator_base(host_env: str) -> str:
    validate_emulator_host(host_env, "emulator host")
    return host_env if host_env.startswith("http") else f"http://{host_env}"


def _delete(url: str) -> None:
    req = urllib.request.Request(url, method="DELETE")
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            resp.read()
    except Exception as exc:  # pragma: no cover - defensive clear
        print(f"seed clear warning: {url}: {exc}", file=sys.stderr)


def build_seed_state(ts: str | None = None) -> dict:
    """Return pure data describing the synthetic fixtures (no I/O)."""
    ts = ts or _now()
    iso = datetime.now(timezone.utc).isocalendar()
    current_iso_week = f"{iso.year}-W{iso.week:02d}"
    users = []
    for u in USERS:
        doc = {
            "uid": u["uid"],
            "username": u["username"],
            "name": u["name"],
            "email": u["email"],
            "userbio": "",
            "image": "",
            "cover": "",
            "verified": "true",
            "admin": "true" if u["uid"] == ALICE_UID else "false",
            "curator": "true" if u["uid"] in (BOB_UID, BUBBLES_UID) else "false",
            "curator_areas": [],
            "list_visibility": {
                "read": True,
                "reading": True,
                "dropped": True,
                "want": True,
            },
            "follower_count": 0,
            "following_count": 0,
            "followers_private": False,
            "posts_streak_weeks": 1,
            "posts_streak_best": 1,
            "access_streak_current": 1,
            "access_streak_longest": 1,
            "author_vote_score": 0,
            "favorite_score_total": 0,
            "created_at": ts,
            "updated_at": ts,
        }
        users.append(doc)

    by_uid = {d["uid"]: d for d in users}
    by_uid[ALICE_UID]["curator_areas"] = ["books", "people"]
    by_uid[BOB_UID].update(
        curator_areas=["books", "films", "series"],
        posts_streak_weeks=3,
        posts_streak_best=5,
        posts_streak_last_iso_week=current_iso_week,  # consistent: already posted this week
        favorite_score_total=12,
    )
    by_uid[BUBBLES_UID].update(
        curator_areas=["books", "films", "series", "people"],
        posts_streak_weeks=4,
        posts_streak_best=6,
        posts_streak_last_iso_week=current_iso_week,
        favorite_score_total=20,
    )
    # qa_alice <-> qa_bob mutual follow (baseline counts + notifications + fanout)
    for d in (by_uid[ALICE_UID], by_uid[BOB_UID]):
        d["follower_count"] = 1
        d["following_count"] = 1

    def post(
        pid,
        author_uid,
        area,
        title,
        *,
        kind="publication",
        votes=0,
        fav=0,
        archived=False,
        blurb=None,
        created=None,
        is_official=True,
    ):
        author = by_uid[author_uid]
        return {
            "id": pid,
            "kind": kind,
            "area": area,
            "title": title,
            "body": f"<p>Texto de teste sintetico para {title}.</p>",
            "blurb": blurb if blurb is not None else f"Resumo de {title}",
            "book_id": ("OL" + pid[:8]) if kind == "recommendation" else None,
            "cover_image": "",
            "cover_seed": pid[:8],
            "is_official": is_official,
            "author_uid": author_uid,
            "author_username": author["username"],
            "author_name": author["name"],
            "author_image": "",
            "author_verified": True,
            "author_is_curator": author["curator"] == "true",
            "created_at": created or ts,
            "archived": archived,
            "favorite_count": fav,
            "share_count": 0,
            "comment_count": 0,
            "vote_up_count": max(votes, 0),
            "vote_down_count": 0,
            "vote_score": votes,
        }

    posts = {
        LILLY_POST: post(
            LILLY_POST, BUBBLES_UID, "series", "Lilly Bell", votes=3, fav=5
        ),
        "bobpostbooks0000000000000001": post(
            "bobpostbooks0000000000000001", BOB_UID, "books", "QA Bob Books Pub", fav=2
        ),
        "bobpostfilms0000000000000002": post(
            "bobpostfilms0000000000000002", BOB_UID, "films", "QA Bob Films Pub"
        ),
        "bobpostrecomm0000000000000003": post(
            "bobpostrecomm0000000000000003",
            BOB_UID,
            "books",
            "QA Bob Rec Books",
            kind="recommendation",
            blurb="Resumo do livro de teste",
        ),
        "bobpostseries0000000000000004": post(
            "bobpostseries0000000000000004",
            BOB_UID,
            "series",
            "QA Bob Rec Series",
            kind="recommendation",
            blurb="Resumo da serie de teste",
        ),
        "bobpostpeople0000000000000005": post(
            "bobpostpeople0000000000000005",
            BOB_UID,
            "people",
            "QA Bob Rec People",
            kind="recommendation",
            blurb="Resumo people de teste",
        ),
        "bobpostarchiv0000000000000006": post(
            "bobpostarchiv0000000000000006",
            BOB_UID,
            "books",
            "QA Bob Archived",
            archived=True,
        ),
        "alicepostbooks000000000000001": post(
            "alicepostbooks000000000000001", ALICE_UID, "books", "QA Alice Books Pub"
        ),
        "alicepostpeople000000000000002": post(
            "alicepostpeople000000000000002",
            ALICE_UID,
            "people",
            "QA Alice Rec People",
            kind="recommendation",
            blurb="Resumo people alice",
        ),
    }

    def collection(cid, uid, name, desc, order, items, dominant="books", pinned=False):
        return {
            "id": cid,
            "uid": uid,
            "name": name,
            "description": desc,
            "dominant_area": dominant,
            "is_private": False,
            "cover_image": None,
            "created_at": ts,
            "order": order,
            "items": [{"post_id": p, "added_at": ts} for p in items],
            "uses_subcol": False,
            "follower_count": 0,
            "pinned_as_featured": pinned,
            "favorite_score": 2,
            "score_updated_at": ts,
        }

    collections = {
        ALICE_COL: collection(
            ALICE_COL,
            ALICE_UID,
            "QA Alice Public Collection",
            "Colecao sintetica QA",
            0,
            ["bobpostbooks0000000000000001", "bobpostfilms0000000000000002"],
            dominant="books",
        ),
        "bobcolbooks00000000000000001": collection(
            "bobcolbooks00000000000000001",
            BOB_UID,
            "QA Bob Books Shelf",
            "Estante QA",
            0,
            ["bobpostbooks0000000000000001", "bobpostrecomm0000000000000003"],
            dominant="books",
            pinned=True,
        ),
        "bobcolfilms00000000000000002": collection(
            "bobcolfilms00000000000000002",
            BOB_UID,
            "QA Bob Films Shelf",
            "Filmes QA",
            1,
            ["bobpostfilms0000000000000002"],
            dominant="films",
        ),
        "bobcolseries0000000000000003": collection(
            "bobcolseries0000000000000003",
            BOB_UID,
            "QA Bob Series Shelf",
            "Series QA",
            2,
            ["bobpostseries0000000000000004"],
            dominant="series",
        ),
    }

    follows = {}
    notifications = {}
    for follower_uid, followee_uid in ((ALICE_UID, BOB_UID), (BOB_UID, ALICE_UID)):
        follows[f"{follower_uid}_{followee_uid}"] = {
            "follower_uid": follower_uid,
            "followee_uid": followee_uid,
            "created_at": ts,
        }
        actor = by_uid[follower_uid]
        notif_id = f"seed_follow_{follower_uid[:8]}_{followee_uid[:8]}"
        notifications[notif_id] = {
            "id": notif_id,
            "user_uid": followee_uid,
            "kind": "follow",
            "created_at": ts,
            "read": False,
            "actor_uid": follower_uid,
            "actor_username": actor["username"],
            "actor_name": actor["name"],
            "actor_image": "",
            "actor_verified": True,
            "actor_is_curator": actor["curator"] == "true",
        }

    favorites = {
        # Bob favorites across paginated areas (>=3, includes films/series/people/books)
        f"{BOB_UID}_{pid}": {"uid": BOB_UID, "post_id": pid, "created_at": ts}
        for pid in (
            "bobpostfilms0000000000000002",
            "bobpostseries0000000000000004",
            "bobpostpeople0000000000000005",
            LILLY_POST,
        )
    }
    reading_lists = {
        f"{JULIAN_UID}_{JULIAN_WANT_BOOK}": {
            "uid": JULIAN_UID,
            "book_id": JULIAN_WANT_BOOK,
            "list": "want",
            "added_at": ts,
        }
    }
    usernames = {u["username"]: {"uid": u["uid"], "created_at": ts} for u in USERS}
    return {
        "users_auth": USERS,
        "users": users,
        "usernames": usernames,
        "posts": posts,
        "collections": collections,
        "follows": follows,
        "notifications": notifications,
        "favorites": favorites,
        "reading_lists": reading_lists,
    }


def seed(reset: bool = True) -> dict:
    """Apply the synthetic seed to the isolated emulators. Returns counts."""
    project = os.environ.get("GCLOUD_PROJECT") or DEFAULT_DEMO_PROJECT
    validate_project_id(project)
    firestore_host = _emulator_base(
        os.environ.get("FIRESTORE_EMULATOR_HOST", "127.0.0.1:8080")
    )
    auth_host = _emulator_base(
        os.environ.get("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1:9099")
    )
    cred_path = os.environ.get("FIREBASE_ADMIN_CREDENTIALS")
    if not cred_path:
        raise SystemExit(
            "FIREBASE_ADMIN_CREDENTIALS must point to the synthetic demo credential"
        )
    validate_demo_credentials_file(cred_path, project)

    if reset:
        _delete(f"{auth_host}/emulator/v1/projects/{project}/accounts")
        _delete(
            f"{firestore_host}/emulator/v1/projects/{project}/databases/(default)/documents"
        )

    import firebase_admin
    from firebase_admin import auth, credentials, firestore

    if not firebase_admin._apps:
        firebase_admin.initialize_app(credentials.Certificate(cred_path))
    fs = firestore.client()
    state = build_seed_state()

    auth.import_users(
        [
            auth.ImportUserRecord(
                uid=u["uid"],
                email=u["email"],
                email_verified=True,
                display_name=u["name"],
            )
            for u in state["users_auth"]
        ]
    )
    for u in state["users_auth"]:
        auth.update_user(u["uid"], password=TEST_PASSWORD)

    for doc in state["users"]:
        fs.collection("Users").document(doc["uid"]).set(doc)
    for col_name, docs in (
        ("usernames", state["usernames"]),
        ("curator_posts", state["posts"]),
        ("favorite_collections", state["collections"]),
        ("follows", state["follows"]),
        ("notifications", state["notifications"]),
        ("post_favorites", state["favorites"]),
        ("reading_lists", state["reading_lists"]),
    ):
        for ident, doc in docs.items():
            fs.collection(col_name).document(ident).set(doc)

    return {
        "users": len(state["users"]),
        "posts": len(state["posts"]),
        "collections": len(state["collections"]),
        "follows": len(state["follows"]),
        "notifications": len(state["notifications"]),
        "favorites": len(state["favorites"]),
        "reading_lists": len(state["reading_lists"]),
    }


if __name__ == "__main__":
    try:
        counts = seed(reset=True)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(2)
    print("seed complete: " + json.dumps(counts, ensure_ascii=True))
