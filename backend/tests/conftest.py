"""Shared test environment for the Karaboudjan backend integration suite.

The original suite assumed the Emergent preview container layout:
``/app/frontend/.env``, ``/app/backend/secrets/firebase-admin.json`` and
hard-coded calls to the production Identity Toolkit host.

This conftest makes the suite self-contained and safe for isolated runs:

* explicit env vars are always respected (CI/staging keep working);
* when nothing is configured, tests default to a LOCAL backend
  (``http://127.0.0.1:8001``) plus the Firebase Emulator Suite
  (Auth ``127.0.0.1:9099`` / Firestore ``127.0.0.1:8080``, demo project
  ``demo-karaboudjan``) with an ephemeral, generated demo service-account
  file that is only valid against the emulators;
* Identity Toolkit calls made by the tests are transparently routed to the
  local Auth emulator when ``FIREBASE_AUTH_EMULATOR_HOST`` is set, so no
  test ever contacts production Firebase;
* no production credentials or network calls are needed to collect tests.

Emulator settings are process-local (os.environ in the pytest process) and
are never written to application code or production configuration files.
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_LOCAL_BACKEND = "http://127.0.0.1:8001"
DEFAULT_FIRESTORE_EMULATOR = "127.0.0.1:8080"
DEFAULT_AUTH_EMULATOR = "127.0.0.1:9099"
DEFAULT_DEMO_PROJECT = "demo-karaboudjan"


def _load_backend_url_from_env_file() -> str | None:
    env_file = Path(
        os.environ.get(
            "KARABOUDJAN_TEST_ENV_FILE", str(REPO_ROOT / "frontend" / ".env")
        )
    )
    if not env_file.is_file():
        return None
    for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
        if line.startswith("REACT_APP_BACKEND_URL="):
            value = line.split("=", 1)[1].strip().strip('"').strip("'")
            if value:
                return value.rstrip("/")
    return None


def _generate_demo_credentials() -> str:
    """Create an ephemeral service-account JSON accepted only by the emulators.

    The RSA key is generated locally for this test run and the project id is
    the Firebase demo project id (``demo-*``), which Google's production
    services reject. It is used solely so the Admin SDK can parse credentials
    while ``FIRESTORE_EMULATOR_HOST``/``FIREBASE_AUTH_EMULATOR_HOST`` route
    every call to the local emulators.
    """
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    import json

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    ).decode("ascii")
    payload = {
        "type": "service_account",
        "project_id": DEFAULT_DEMO_PROJECT,
        "private_key_id": "test-emulator-only-key",
        "private_key": pem,
        "client_email": f"firebase-adminsdk@{DEFAULT_DEMO_PROJECT}.iam.gserviceaccount.com",
        "client_id": "000000000000000000000",
        "auth_uri": "https://accounts.google.com/o/oauth2/auth",
        "token_uri": "https://oauth2.googleapis.com/token",
        "auth_provider_x509_cert_url": "https://www.googleapis.com/oauth2/v1/certs",
        "client_x509_cert_url": (
            "https://www.googleapis.com/robot/v1/metadata/x509/"
            f"firebase-adminsdk%40{DEFAULT_DEMO_PROJECT}.iam.gserviceaccount.com"
        ),
        "universe_domain": "googleapis.com",
    }
    directory = Path(tempfile.mkdtemp(prefix="karaboudjan-test-creds-"))
    path = directory / "demo-emulator-service-account.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    return str(path)


def _configure_environment() -> None:
    # Backend URL: existing env wins; then explicit env file; then local backend.
    if not os.environ.get("REACT_APP_BACKEND_URL"):
        os.environ["REACT_APP_BACKEND_URL"] = (
            _load_backend_url_from_env_file() or DEFAULT_LOCAL_BACKEND
        )
    os.environ["REACT_APP_BACKEND_URL"] = os.environ["REACT_APP_BACKEND_URL"].rstrip(
        "/"
    )
    # Some legacy modules read BASE_URL directly; keep it aligned with the
    # explicit backend URL instead of falling back to a hard-coded localhost port.
    os.environ.setdefault("BASE_URL", os.environ["REACT_APP_BACKEND_URL"])

    cred_path = os.environ.get("FIREBASE_ADMIN_CREDENTIALS", "")
    has_real_cred_file = bool(cred_path) and Path(cred_path).is_file()

    if not has_real_cred_file:
        # Safe isolated default: NEVER fall back to production Google endpoints.
        os.environ.setdefault("FIRESTORE_EMULATOR_HOST", DEFAULT_FIRESTORE_EMULATOR)
        os.environ.setdefault("FIREBASE_AUTH_EMULATOR_HOST", DEFAULT_AUTH_EMULATOR)
        os.environ.setdefault("GCLOUD_PROJECT", DEFAULT_DEMO_PROJECT)
        os.environ.setdefault("GOOGLE_CLOUD_PROJECT", DEFAULT_DEMO_PROJECT)
        os.environ["FIREBASE_ADMIN_CREDENTIALS"] = _generate_demo_credentials()


def _rewrite_auth_url(url: str) -> str:
    """Route Google Identity Toolkit calls to the local Auth emulator."""
    emulator = os.environ.get("FIREBASE_AUTH_EMULATOR_HOST", "").strip()
    if not emulator:
        return url
    try:
        parts = urlsplit(url)
    except Exception:
        return url
    if parts.hostname not in (
        "identitytoolkit.googleapis.com",
        "securetoken.googleapis.com",
        "www.googleapis.com",
    ):
        return url
    if parts.hostname == "www.googleapis.com" and not parts.path.startswith(
        "/identitytoolkit"
    ):
        return url
    # The Firebase Auth emulator mounts each API under its original host prefix,
    # e.g. http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:...
    prefix = {
        "identitytoolkit.googleapis.com": "/identitytoolkit.googleapis.com",
        "securetoken.googleapis.com": "/securetoken.googleapis.com",
        "www.googleapis.com": "/www.googleapis.com",
    }[parts.hostname]
    path = parts.path if parts.path.startswith(prefix) else prefix + parts.path
    emu = emulator if emulator.startswith("http") else f"http://{emulator}"
    emu_parts = urlsplit(emu)
    return urlunsplit(
        (emu_parts.scheme, emu_parts.netloc, path, parts.query, parts.fragment)
    )


def _install_http_rewrites() -> None:
    if not os.environ.get("FIREBASE_AUTH_EMULATOR_HOST"):
        return
    try:
        import requests.sessions

        if not getattr(requests.sessions.Session.request, "_karaboudjan_emu", False):
            _orig_request = requests.sessions.Session.request

            def _request(self, method, url, *args, **kwargs):
                if isinstance(url, str):
                    url = _rewrite_auth_url(url)
                return _orig_request(self, method, url, *args, **kwargs)

            _request._karaboudjan_emu = True
            requests.sessions.Session.request = _request
    except Exception:
        pass

    try:
        import httpx

        if not getattr(httpx.Client.request, "_karaboudjan_emu", False):
            _orig_httpx_request = httpx.Client.request

            def _httpx_request(self, method, url, *args, **kwargs):
                if isinstance(url, str):
                    url = _rewrite_auth_url(url)
                return _orig_httpx_request(self, method, url, *args, **kwargs)

            _httpx_request._karaboudjan_emu = True
            httpx.Client.request = _httpx_request

        if not getattr(httpx.AsyncClient.request, "_karaboudjan_emu", False):
            _orig_async_request = httpx.AsyncClient.request

            async def _async_request(self, method, url, *args, **kwargs):
                if isinstance(url, str):
                    url = _rewrite_auth_url(url)
                return await _orig_async_request(self, method, url, *args, **kwargs)

            _async_request._karaboudjan_emu = True
            httpx.AsyncClient.request = _async_request
    except Exception:
        pass


_configure_environment()
_install_http_rewrites()
