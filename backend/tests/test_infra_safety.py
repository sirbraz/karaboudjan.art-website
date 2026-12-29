"""Offline tests for the fail-closed integration-test environment guard."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from _env_guard import (
    TestEnvironmentError,
    generate_demo_credentials,
    prepare_isolated_environment,
)
import seed_synthetic


def _valid_env(tmp_path: Path) -> dict[str, str]:
    cred = tmp_path / "demo.json"
    cred.write_text(
        json.dumps(
            {
                "type": "service_account",
                "project_id": "demo-karaboudjan",
                "private_key": "-----BEGIN PRIVATE KEY-----\nMOCK\n-----END PRIVATE KEY-----\n",
                "client_email": "firebase-adminsdk@demo-karaboudjan.iam.gserviceaccount.com",
            }
        ),
        encoding="utf-8",
    )
    return {
        "REACT_APP_BACKEND_URL": "https://127.0.0.1:8443",
        "BASE_URL": "https://127.0.0.1:8443",
        "FIRESTORE_EMULATOR_HOST": "127.0.0.1:8080",
        "FIREBASE_AUTH_EMULATOR_HOST": "127.0.0.1:9099",
        "GCLOUD_PROJECT": "demo-karaboudjan",
        "GOOGLE_CLOUD_PROJECT": "demo-karaboudjan",
        "FIREBASE_ADMIN_CREDENTIALS": str(cred),
        "MONGO_URL": "mongodb://127.0.0.1:27018",
        "DB_NAME": "karaboudjan_integration",
    }


def test_valid_local_isolated_environment_is_accepted(tmp_path):
    out = prepare_isolated_environment(_valid_env(tmp_path))
    assert out["REACT_APP_BACKEND_URL"] == "https://127.0.0.1:8443"
    assert out["GCLOUD_PROJECT"] == "demo-karaboudjan"
    assert out["FIREBASE_ADMIN_CREDENTIALS"].endswith("demo.json")


@pytest.mark.parametrize(
    "url",
    [
        "https://karaboudjan.art",
        "https://cover-fetch.preview.emergentagent.com",
        "https://blog-212cc.web.app",
        "http://0.0.0.0:8001",
        "https://user:pass@127.0.0.1:8443",
        "ftp://127.0.0.1:8443",
    ],
)
def test_remote_or_ambiguous_backend_urls_are_rejected(tmp_path, url):
    env = _valid_env(tmp_path)
    env["REACT_APP_BACKEND_URL"] = url
    env.pop("BASE_URL", None)
    with pytest.raises(TestEnvironmentError):
        prepare_isolated_environment(env)


def test_base_url_must_match_backend_url(tmp_path):
    env = _valid_env(tmp_path)
    env["BASE_URL"] = "http://127.0.0.1:8001"
    with pytest.raises(TestEnvironmentError):
        prepare_isolated_environment(env)


@pytest.mark.parametrize(
    "key,value",
    [
        ("FIRESTORE_EMULATOR_HOST", "firestore.googleapis.com:443"),
        ("FIRESTORE_EMULATOR_HOST", "10.0.0.5:8080"),
        ("FIREBASE_AUTH_EMULATOR_HOST", "identitytoolkit.googleapis.com:443"),
        ("FIRESTORE_EMULATOR_HOST", "127.0.0.1"),
    ],
)
def test_non_loopback_or_malformed_emulator_hosts_are_rejected(tmp_path, key, value):
    env = _valid_env(tmp_path)
    env[key] = value
    with pytest.raises(TestEnvironmentError):
        prepare_isolated_environment(env)


@pytest.mark.parametrize(
    "project", ["blog-212cc", "my-prod-project", "demo-", "demo-upper", "production"]
)
def test_non_demo_project_is_rejected(tmp_path, project):
    env = _valid_env(tmp_path)
    env["GCLOUD_PROJECT"] = project
    env["GOOGLE_CLOUD_PROJECT"] = project
    with pytest.raises(TestEnvironmentError):
        prepare_isolated_environment(env)


def test_mismatched_project_env_is_rejected(tmp_path):
    env = _valid_env(tmp_path)
    env["GOOGLE_CLOUD_PROJECT"] = "demo-other"
    with pytest.raises(TestEnvironmentError):
        prepare_isolated_environment(env)


def test_real_or_non_demo_firebase_credentials_are_rejected(tmp_path):
    env = _valid_env(tmp_path)
    real_like = tmp_path / "real.json"
    real_like.write_text(
        json.dumps(
            {
                "type": "service_account",
                "project_id": "blog-212cc",
                "private_key": "-----BEGIN PRIVATE KEY-----\nMOCK\n-----END PRIVATE KEY-----\n",
                "client_email": "firebase-adminsdk@blog-212cc.iam.gserviceaccount.com",
            }
        ),
        encoding="utf-8",
    )
    env["FIREBASE_ADMIN_CREDENTIALS"] = str(real_like)
    with pytest.raises(TestEnvironmentError):
        prepare_isolated_environment(env)


def test_missing_credentials_file_generates_synthetic_demo_credential(tmp_path):
    env = _valid_env(tmp_path)
    env["FIREBASE_ADMIN_CREDENTIALS"] = str(tmp_path / "missing.json")
    out = prepare_isolated_environment(env)
    generated = Path(out["FIREBASE_ADMIN_CREDENTIALS"])
    assert generated.is_file() and generated != tmp_path / "missing.json"
    payload = json.loads(generated.read_text(encoding="utf-8"))
    assert payload["project_id"] == "demo-karaboudjan"
    assert payload["type"] == "service_account"


def test_generated_demo_credentials_are_accepted(tmp_path):
    env = _valid_env(tmp_path)
    env["FIREBASE_ADMIN_CREDENTIALS"] = generate_demo_credentials("demo-karaboudjan")
    out = prepare_isolated_environment(env)
    assert Path(out["FIREBASE_ADMIN_CREDENTIALS"]).is_file()


@pytest.mark.parametrize(
    "mongo_url",
    [
        "mongodb://prod.example.com:27017",
        "mongodb+srv://cluster.example.net/db",
        "mongodb://user:pass@127.0.0.1:27017",
    ],
)
def test_remote_or_authenticated_mongo_urls_are_rejected(tmp_path, mongo_url):
    env = _valid_env(tmp_path)
    env["MONGO_URL"] = mongo_url
    with pytest.raises(TestEnvironmentError):
        prepare_isolated_environment(env)


@pytest.mark.parametrize("db_name", ["karaboudjan", "production", "users", ""])
def test_non_test_db_names_are_rejected(tmp_path, db_name):
    env = _valid_env(tmp_path)
    if db_name == "":
        # Empty DB_NAME falls back to the explicit test default (safe).
        env.pop("DB_NAME", None)
        out = prepare_isolated_environment(env)
        assert out["DB_NAME"] == "karaboudjan_test"
        return
    env["DB_NAME"] = db_name
    with pytest.raises(TestEnvironmentError):
        prepare_isolated_environment(env)


def test_synthetic_seed_contains_required_fixtures():
    state = seed_synthetic.build_seed_state("2026-12-29T00:00:00+00:00")
    users = {u["username"]: u for u in state["users"]}
    assert set(users) == {"qa_alice", "qa_bob", "bubbles", "julian", "qa_target"}
    assert users["qa_alice"]["admin"] == "true"
    assert users["qa_bob"]["curator"] == "true"
    assert users["qa_target"]["curator"] == "false"
    assert "people" not in users["qa_bob"]["curator_areas"]
    # mutual follow + notifications for iteration-4 backfill/fanout tests
    assert f"{seed_synthetic.ALICE_UID}_{seed_synthetic.BOB_UID}" in state["follows"]
    assert f"{seed_synthetic.BOB_UID}_{seed_synthetic.ALICE_UID}" in state["follows"]
    follow_notifs = [
        n for n in state["notifications"].values() if n["kind"] == "follow"
    ]
    assert any(n["user_uid"] == seed_synthetic.ALICE_UID for n in follow_notifs)
    assert state["users"][0]["following_count"] >= 1
    # julian public want list contains the Open Library book
    want = state["reading_lists"][
        f"{seed_synthetic.JULIAN_UID}_{seed_synthetic.JULIAN_WANT_BOOK}"
    ]
    assert want["list"] == "want" and want["book_id"] == "OL16921114W"
    # Bob favorites across paginated areas
    fav_posts = {v["post_id"] for v in state["favorites"].values()}
    assert len(fav_posts) >= 3 and "bobpostfilms0000000000000002" in fav_posts


def test_seed_refuses_non_demo_project(monkeypatch):
    monkeypatch.setenv("GCLOUD_PROJECT", "blog-212cc")
    with pytest.raises(TestEnvironmentError):
        seed_synthetic.seed(reset=False)
