"""Shared, fail-closed test environment for the Karaboudjan backend suite.

The legacy suite assumed the Emergent preview container layout (``/app/...``)
and hard-coded production Identity Toolkit calls. This conftest makes the
suite self-contained and safe for isolated runs:

* explicit loopback env vars are respected; production/ambiguous config fails
  fast (see ``_env_guard.py``);
* Firestore/Auth emulators (demo project ``demo-karaboudjan``) and a synthetic
  ephemeral service-account JSON are the only Firebase targets allowed;
* Identity Toolkit/Secure Token calls made by tests are transparently routed
  to the local Auth emulator, so no test contacts production Firebase;
* tests that depend on external-contract simulators (Resend e-mail / Open
  Library) are tagged with the ``external`` marker for separate execution.

Emulator settings are process-local (os.environ in the pytest process) and are
never written to application code or production configuration files.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import pytest

TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

from _env_guard import (  # noqa: E402
    TestEnvironmentError,
    apply_isolated_environment,
)

# Tests whose contracts depend on an external service simulated locally by
# the Phase-3 harness (Resend HTTP API / Open Library REST API). They are
# tagged `external` so they can be selected/excluded explicitly while still
# being executed against the local contract fixtures.
EXTERNAL_TEST_IDS = {
    "tests/test_iter24_review.py::test_me_delete_returns_email_sent_flag",
    "tests/test_iter50_profile_lists.py::test_snapshots_ol_fallback",
    "tests/test_iter50_profile_lists.py::test_library_mixed_feed_paginated",
    "tests/test_iter51_reviews_pagination.py::test_books_page1_15",
    "tests/test_iter51_reviews_pagination.py::test_books_deep_pagination[50]",
    "tests/test_iter51_reviews_pagination.py::test_books_deep_pagination[100]",
}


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
    # The Auth emulator mounts each API under its original host prefix, e.g.
    # http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:...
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


def pytest_configure(config):
    try:
        apply_isolated_environment()
    except TestEnvironmentError as exc:
        raise pytest.UsageError(
            f"Unsafe or ambiguous test environment rejected: {exc}. "
            "Only loopback backends/emulators, demo-* Firebase projects and synthetic "
            "demo credentials are allowed for destructive integration tests."
        ) from exc
    _install_http_rewrites()
    config.addinivalue_line(
        "markers",
        "external: depends on an external-service contract simulated locally "
        "(Resend e-mail / Open Library); run with local simulators enabled",
    )


def pytest_collection_modifyitems(config, items):
    for item in items:
        nodeid = item.nodeid.replace("\\", "/")
        if nodeid in EXTERNAL_TEST_IDS:
            item.add_marker(pytest.mark.external)
