"""Distributed rate limiter — unit tests.

Validates that:
  * the Firestore-backed limiter enforces the budget correctly,
  * bucket docs are created with the expected shape,
  * cleanup_expired removes only past-window docs.
"""
from __future__ import annotations
import time
import uuid

import pytest
from fastapi import HTTPException

# The module must be import-safe on its own — no server context.
from rate_limiter import check, cleanup_expired, RATE_LIMITS_COL
from auth_firebase import fs


def _fresh_key(prefix: str) -> str:
    """Unique key per test so runs don't collide."""
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def test_check_allows_up_to_limit_then_blocks():
    key = _fresh_key("t1")
    # Budget = 3 / 30s. First 3 succeed, 4th raises 429.
    for _ in range(3):
        check("unit_test", key, 3, 30)
    with pytest.raises(HTTPException) as exc:
        check("unit_test", key, 3, 30)
    assert exc.value.status_code == 429
    assert exc.value.detail == "rate_limited"


def test_bucket_doc_has_expected_shape():
    key = _fresh_key("t2")
    check("unit_test_shape", key, 10, 60)
    # Find the doc — enumerate the collection filtered by scope.
    # (Deterministic lookup would require exposing the doc id; simpler to
    # scan for this test.)
    docs = list(
        fs.collection(RATE_LIMITS_COL)
        .where("scope", "==", "unit_test_shape")
        .limit(20)
        .stream()
    )
    assert docs, "bucket doc must be created"
    match = None
    for d in docs:
        data = d.to_dict() or {}
        if data.get("limit") == 10 and data.get("window_sec") == 60:
            match = data
            break
    assert match is not None, "bucket doc for our specific limits must exist"
    assert match.get("count") >= 1
    assert "created_at" in match
    assert "expires_at" in match


def test_cleanup_expired_deletes_past_docs():
    # Seed an already-expired doc.
    from datetime import datetime, timezone, timedelta
    doc_id = f"unit_test_expired_{uuid.uuid4().hex[:8]}"
    past = datetime.now(timezone.utc) - timedelta(hours=1)
    fs.collection(RATE_LIMITS_COL).document(doc_id).set({
        "scope": "unit_test_expired",
        "count": 1,
        "limit": 1,
        "window_sec": 60,
        "created_at": past.isoformat(),
        "expires_at": past.isoformat(),
    })
    assert fs.collection(RATE_LIMITS_COL).document(doc_id).get().exists
    deleted = cleanup_expired(max_docs=50)
    assert deleted >= 1
    # Our specific doc should be gone.
    assert not fs.collection(RATE_LIMITS_COL).document(doc_id).get().exists


def test_different_keys_are_independent():
    a = _fresh_key("t3a")
    b = _fresh_key("t3b")
    # Fill A completely.
    for _ in range(2):
        check("unit_iso", a, 2, 30)
    with pytest.raises(HTTPException):
        check("unit_iso", a, 2, 30)
    # B still has full budget.
    check("unit_iso", b, 2, 30)
    check("unit_iso", b, 2, 30)
