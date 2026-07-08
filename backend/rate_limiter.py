"""Distributed rate limiter backed by Firestore.

Unifies the ad-hoc in-memory limiters that were scattered across
`server.py`, `favorite_collections.py`, `wall.py`, and `votes.py`.

## Design

Fixed-window buckets. For a given (scope, key, window), all requests within
the same `window_sec` slice share a single Firestore doc:

    rate_limits/{scope}_{key_hash}_{bucket}
      count     : int          — how many hits in this window
      created_at: iso timestamp — bucket creation (for lazy cleanup)
      expires_at: iso timestamp — when this bucket may be pruned

Each check runs a single Firestore transaction:
  1. Read the doc.
  2. If `count >= limit` → raise HTTP 429.
  3. Else increment `count` atomically.

## Distributed semantics

- Multiple pods / workers share the same bucket doc → the rate limit is
  enforced globally, not per-worker.
- Firestore transactions serialise concurrent writes on the same doc,
  so the count is authoritative.

## Fallback

If the Firestore call fails (transient network, quota, misconfig), we
degrade to the previous per-worker in-memory sliding window so we still
provide spam deterrence. Set `RATE_LIMIT_BACKEND=memory` to force the
fallback path (useful for CI / local dev).

The design is intentionally simple: no Redis, no external services —
Firestore is already our source of truth for user data.
"""
from __future__ import annotations

import hashlib
import logging
import os
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from threading import Lock

from fastapi import HTTPException
from firebase_admin import firestore

from auth_firebase import fs

logger = logging.getLogger(__name__)

RATE_LIMITS_COL = "rate_limits"
_BACKEND = os.environ.get("RATE_LIMIT_BACKEND", "firestore").strip().lower()

# --- In-memory fallback --------------------------------------------------- #
# One sliding-window per (scope, key). Best-effort: per-worker, not shared.
_memory_hits: dict[tuple[str, str], deque] = defaultdict(deque)
_memory_lock = Lock()


def _memory_check(scope: str, key: str, limit: int, window_sec: int) -> None:
    now = time.time()
    cutoff = now - window_sec
    with _memory_lock:
        dq = _memory_hits[(scope, key)]
        while dq and dq[0] < cutoff:
            dq.popleft()
        if len(dq) >= limit:
            retry_after = int(max(1, dq[0] + window_sec - now))
            raise HTTPException(
                status_code=429,
                detail="rate_limited",
                headers={"Retry-After": str(retry_after)},
            )
        dq.append(now)
        # Cheap size cap — prune stale entries occasionally.
        if len(_memory_hits) > 4096:
            stale = [k for k, d in _memory_hits.items() if not d or d[-1] < cutoff]
            for k in stale:
                _memory_hits.pop(k, None)


# --- Firestore-backed authoritative check --------------------------------- #
# We use a **sliding window counter** (a.k.a. approximate sliding window):
#   effective_count = prev_bucket.count * prev_weight + cur_bucket.count
# where prev_weight = 1 - (now % window_sec) / window_sec.
#
# This handles the fixed-window boundary problem (31 requests split 9+22 across
# two windows correctly counts as 31, not two independent 9 and 22 tallies)
# while costing only 1 extra read compared to a naive fixed window and staying
# far cheaper than a sliding window log.
def _bucket_doc_id(scope: str, key: str, bucket_index: int) -> str:
    khash = hashlib.sha1(key.encode("utf-8", "replace")).hexdigest()[:16]
    return f"{scope}_{khash}_{bucket_index}"


def _firestore_check(scope: str, key: str, limit: int, window_sec: int) -> None:
    now = time.time()
    cur_idx = int(now // window_sec)
    prev_idx = cur_idx - 1
    # Position within current window in [0, 1). At the very start of a window
    # the previous window still fully contributes (weight = 1); by the end
    # it contributes nothing (weight = 0).
    pos = (now % window_sec) / window_sec
    prev_weight = 1.0 - pos

    cur_ref = fs.collection(RATE_LIMITS_COL).document(_bucket_doc_id(scope, key, cur_idx))
    prev_ref = fs.collection(RATE_LIMITS_COL).document(_bucket_doc_id(scope, key, prev_idx))

    # Previous bucket is read outside the transaction — it never changes at
    # this point (we only write to the current bucket). One read, immutable.
    prev_snap = prev_ref.get()
    prev_count = int((prev_snap.to_dict() or {}).get("count") or 0) if prev_snap.exists else 0

    @firestore.transactional
    def _tx(tx):
        snap = cur_ref.get(transaction=tx)
        cur_count = int((snap.to_dict() or {}).get("count") or 0) if snap.exists else 0
        effective = (prev_count * prev_weight) + cur_count
        if effective >= limit:
            retry_after = max(1, int(window_sec - (time.time() % window_sec)))
            raise HTTPException(
                status_code=429,
                detail="rate_limited",
                headers={"Retry-After": str(retry_after)},
            )
        if snap.exists:
            tx.update(cur_ref, {"count": firestore.Increment(1)})
        else:
            now_dt = datetime.now(timezone.utc)
            tx.set(cur_ref, {
                "scope": scope,
                "count": 1,
                "limit": limit,
                "window_sec": window_sec,
                "created_at": now_dt.isoformat(),
                # 2× the window: past this point neither the current nor the
                # next-window sliding calculation will ever consult us again.
                "expires_at": (now_dt + timedelta(seconds=window_sec * 2)).isoformat(),
            })

    tx = fs.transaction()
    _tx(tx)


# --- Public API ----------------------------------------------------------- #
def check(scope: str, key: str, limit: int, window_sec: int) -> None:
    """Enforce `limit` hits per `key` per `window_sec` seconds under `scope`.

    Raises `HTTPException(status_code=429)` if the caller exceeds the budget.
    Falls back to in-memory tracking on any Firestore error — so we never
    fail-open silently but also don't hard-crash on transient issues.
    """
    if _BACKEND == "memory":
        _memory_check(scope, key, limit, window_sec)
        return
    try:
        _firestore_check(scope, key, limit, window_sec)
    except HTTPException:
        raise
    except Exception as e:  # pragma: no cover — Firestore hiccup
        logger.warning("rate_limiter(%s) fallback to memory: %s", scope, e)
        _memory_check(scope, key, limit, window_sec)


def cleanup_expired(max_docs: int = 500) -> int:
    """Best-effort janitor. Removes buckets whose `expires_at` is in the past.

    Meant to be called from a background task once per hour. Returns the
    number of docs deleted.
    """
    now_iso = datetime.now(timezone.utc).isoformat()
    q = (
        fs.collection(RATE_LIMITS_COL)
        .where(filter=firestore.FieldFilter("expires_at", "<", now_iso))
        .limit(max_docs)
    )
    deleted = 0
    for snap in q.stream():
        try:
            snap.reference.delete()
            deleted += 1
        except Exception:
            continue
    return deleted


__all__ = ["check", "cleanup_expired", "RATE_LIMITS_COL"]
