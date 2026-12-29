"""Safety guard for the isolated integration test environment.

Defensive rules (fail-closed):
  * the backend under test must be loopback (http/https://localhost|127.0.0.1|[::1]);
  * Firestore/Auth emulator hosts must be loopback;
  * the Firebase project id must be a demo project (``demo-*``);
  * Firebase Admin credentials must be a synthetic, locally generated demo
    service-account JSON (never a real/Google-issued key);
  * MongoDB (if used by helper scripts) must be loopback and the database name
    must look like a test/integration database.

Any ambiguous or potentially production configuration raises
``TestEnvironmentError`` instead of running destructive tests.
"""

from __future__ import annotations

import ipaddress
import json
import os
import re
import tempfile
from pathlib import Path
from typing import Mapping
from urllib.parse import urlsplit

DEFAULT_LOCAL_BACKEND = "http://127.0.0.1:8001"
DEFAULT_FIRESTORE_EMULATOR = "127.0.0.1:8080"
DEFAULT_AUTH_EMULATOR = "127.0.0.1:9099"
DEFAULT_DEMO_PROJECT = "demo-karaboudjan"
DEFAULT_MONGO_URL = "mongodb://127.0.0.1:27017"
DEFAULT_DB_NAME = "karaboudjan_test"

DEMO_PROJECT_RE = re.compile(r"^demo-[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$")
SAFE_DB_RE = re.compile(r"(test|integration|ci|local|sandbox)", re.IGNORECASE)


class TestEnvironmentError(RuntimeError):
    """Raised when the configured test environment is not provably isolated."""

    __test__ = False  # not a pytest test class (name starts with Test)


def is_loopback_host(host: str | None) -> bool:
    if not host:
        return False
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _parse_url(value: str, label: str, allowed_schemes: set[str]) -> None:
    parts = urlsplit(value)
    if parts.scheme not in allowed_schemes:
        raise TestEnvironmentError(f"{label}: scheme not allowed: {parts.scheme!r}")
    if parts.username or parts.password:
        raise TestEnvironmentError(f"{label}: embedded credentials are not allowed")
    if not is_loopback_host(parts.hostname):
        raise TestEnvironmentError(
            f"{label}: host {parts.hostname!r} is not loopback; isolated tests only"
        )
    if parts.port is None:
        raise TestEnvironmentError(f"{label}: explicit port is required")
    if parts.port < 1 or parts.port > 65535:
        raise TestEnvironmentError(f"{label}: invalid port {parts.port}")


def validate_backend_url(url: str, label: str = "REACT_APP_BACKEND_URL") -> None:
    _parse_url(url, label, {"http", "https"})


def validate_emulator_host(value: str, label: str) -> None:
    raw = value.strip()
    probe = raw if "://" in raw else f"http://{raw}"
    _parse_url(probe, label, {"http", "https"})


def validate_project_id(project: str, label: str = "GCLOUD_PROJECT") -> None:
    if not DEMO_PROJECT_RE.match(project or ""):
        raise TestEnvironmentError(
            f"{label}: project id {project!r} is not a Firebase demo project (demo-*)"
        )


def validate_demo_credentials_file(path: str, expected_project: str) -> None:
    p = Path(path)
    if not p.is_file():
        raise TestEnvironmentError(
            f"FIREBASE_ADMIN_CREDENTIALS: file not found: {path}"
        )
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception as exc:
        raise TestEnvironmentError(
            f"FIREBASE_ADMIN_CREDENTIALS: invalid JSON/service account file: {exc}"
        ) from exc
    if not isinstance(data, dict) or data.get("type") != "service_account":
        raise TestEnvironmentError(
            "FIREBASE_ADMIN_CREDENTIALS: not a service_account credential"
        )
    project = data.get("project_id")
    if not isinstance(project, str) or not DEMO_PROJECT_RE.match(project):
        raise TestEnvironmentError(
            "FIREBASE_ADMIN_CREDENTIALS: non-demo/production credentials are not allowed"
        )
    if project != expected_project:
        raise TestEnvironmentError(
            f"FIREBASE_ADMIN_CREDENTIALS: project {project!r} != configured demo project {expected_project!r}"
        )
    email = data.get("client_email") or ""
    if not email.endswith(f"@{expected_project}.iam.gserviceaccount.com"):
        raise TestEnvironmentError(
            "FIREBASE_ADMIN_CREDENTIALS: client_email is not the synthetic demo account"
        )
    key = data.get("private_key") or ""
    if "BEGIN PRIVATE KEY" not in key:
        raise TestEnvironmentError("FIREBASE_ADMIN_CREDENTIALS: missing private_key")


def validate_mongo_url(url: str) -> None:
    parts = urlsplit(url)
    if parts.scheme not in ("mongodb", "mongodb+srv"):
        raise TestEnvironmentError("MONGO_URL: scheme must be mongodb://")
    if parts.username or parts.password:
        raise TestEnvironmentError("MONGO_URL: embedded credentials are not allowed")
    if not is_loopback_host(parts.hostname):
        raise TestEnvironmentError(
            "MONGO_URL: host must be loopback for isolated tests"
        )
    if parts.scheme == "mongodb+srv":
        raise TestEnvironmentError(
            "MONGO_URL: mongodb+srv is not an isolated local database"
        )


def validate_db_name(name: str) -> None:
    if not SAFE_DB_RE.search(name or ""):
        raise TestEnvironmentError(
            f"DB_NAME: {name!r} does not look like a test/integration database"
        )


def generate_demo_credentials(project: str) -> str:
    """Create an ephemeral synthetic demo service-account JSON in a temp dir."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    validate_project_id(project)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode("ascii")
    payload = {
        "type": "service_account",
        "project_id": project,
        "private_key_id": "test-emulator-only-key",
        "private_key": pem,
        "client_email": f"firebase-adminsdk@{project}.iam.gserviceaccount.com",
        "client_id": "000000000000000000000",
        "auth_uri": "https://accounts.google.com/o/oauth2/auth",
        "token_uri": "https://oauth2.googleapis.com/token",
        "auth_provider_x509_cert_url": "https://www.googleapis.com/oauth2/v1/certs",
        "client_x509_cert_url": (
            "https://www.googleapis.com/robot/v1/metadata/x509/"
            f"firebase-adminsdk%40{project}.iam.gserviceaccount.com"
        ),
        "universe_domain": "googleapis.com",
    }
    directory = Path(tempfile.mkdtemp(prefix="karaboudjan-test-creds-"))
    path = directory / "demo-emulator-service-account.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    return str(path)


def _project_from_env(env: Mapping[str, str]) -> str:
    a = env.get("GCLOUD_PROJECT") or ""
    b = env.get("GOOGLE_CLOUD_PROJECT") or ""
    if a and b and a != b:
        raise TestEnvironmentError(
            f"GCLOUD_PROJECT ({a!r}) and GOOGLE_CLOUD_PROJECT ({b!r}) disagree"
        )
    project = a or b or DEFAULT_DEMO_PROJECT
    validate_project_id(project, "GCLOUD_PROJECT/GOOGLE_CLOUD_PROJECT")
    return project


def prepare_isolated_environment(
    env: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Validate inherited env and return the isolated test environment updates.

    Does not mutate ``env`` (the caller applies the returned mapping to
    ``os.environ`` before importing test modules / spawning helpers).
    """
    source = dict(os.environ if env is None else env)
    updates: dict[str, str] = {}

    # Backend URL (explicit only; never auto-read a production .env file)
    backend = source.get("REACT_APP_BACKEND_URL") or DEFAULT_LOCAL_BACKEND
    validate_backend_url(backend, "REACT_APP_BACKEND_URL")
    updates["REACT_APP_BACKEND_URL"] = backend.rstrip("/")

    base_url = source.get("BASE_URL") or updates["REACT_APP_BACKEND_URL"]
    validate_backend_url(base_url, "BASE_URL")
    updates["BASE_URL"] = base_url.rstrip("/")
    if updates["BASE_URL"] != updates["REACT_APP_BACKEND_URL"]:
        # Both are loopback, but tests expect them to describe the same backend.
        raise TestEnvironmentError(
            "BASE_URL and REACT_APP_BACKEND_URL must point to the same isolated backend"
        )
    updates["REQUESTS_CA_BUNDLE"] = source.get("REQUESTS_CA_BUNDLE", "")
    updates["SSL_CERT_FILE"] = source.get("SSL_CERT_FILE", "")
    if not updates["REQUESTS_CA_BUNDLE"]:
        updates.pop("REQUESTS_CA_BUNDLE")
    if not updates["SSL_CERT_FILE"]:
        updates.pop("SSL_CERT_FILE")

    # Emulator hosts
    for key, default in (
        ("FIRESTORE_EMULATOR_HOST", DEFAULT_FIRESTORE_EMULATOR),
        ("FIREBASE_AUTH_EMULATOR_HOST", DEFAULT_AUTH_EMULATOR),
    ):
        value = source.get(key) or default
        validate_emulator_host(value, key)
        updates[key] = value.strip()

    # Demo project id (both variables consistent)
    project = _project_from_env(source)
    updates["GCLOUD_PROJECT"] = project
    updates["GOOGLE_CLOUD_PROJECT"] = project

    # Synthetic demo credentials only
    cred_path = source.get("FIREBASE_ADMIN_CREDENTIALS") or ""
    if cred_path and Path(cred_path).is_file():
        validate_demo_credentials_file(cred_path, project)
    else:
        cred_path = generate_demo_credentials(project)
    updates["FIREBASE_ADMIN_CREDENTIALS"] = cred_path
    # Never let Google client libraries pick up an inherited real ADC file.
    updates["GOOGLE_APPLICATION_CREDENTIALS"] = ""

    # MongoDB helper environment (subprocess scripts)
    mongo_url = source.get("MONGO_URL") or DEFAULT_MONGO_URL
    validate_mongo_url(mongo_url)
    updates["MONGO_URL"] = mongo_url
    db_name = source.get("DB_NAME") or DEFAULT_DB_NAME
    validate_db_name(db_name)
    updates["DB_NAME"] = db_name

    return updates


def apply_isolated_environment() -> dict[str, str]:
    updates = prepare_isolated_environment(os.environ)
    for key, value in updates.items():
        if key == "GOOGLE_APPLICATION_CREDENTIALS" and value == "":
            os.environ.pop(key, None)
        else:
            os.environ[key] = value
    return updates
