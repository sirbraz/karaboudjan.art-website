"""
Web Push notifications — Karaboudjan.art.

Firestore layout:
    push_subscriptions/{sub_id} = {
        user_uid, endpoint, keys: {p256dh, auth}, created_at, ua
    }

The client (frontend/service-worker.js) subscribes via PushManager and
POSTs the subscription to `/api/push/subscribe`. When an in-app
notification is fired we also fan the same content out via Web Push.

Endpoints:
    GET    /push/public-key
    POST   /push/subscribe            body = {endpoint, keys, ua?}
    POST   /push/unsubscribe          body = {endpoint}
"""
from __future__ import annotations
import hashlib
import json
import logging
import os
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from firebase_admin import firestore
from pydantic import BaseModel, Field
from pywebpush import webpush, WebPushException

from auth_firebase import require_firebase_user, fs

logger = logging.getLogger(__name__)
PUSH_COL = "push_subscriptions"

VAPID_PUBLIC = os.environ.get("VAPID_PUBLIC_KEY", "")
VAPID_PEM_PATH = os.environ.get("VAPID_PRIVATE_PEM_PATH", "")
VAPID_SUB = os.environ.get("VAPID_SUB", "mailto:admin@example.com")

# Load the private PEM once at import time
_VAPID_PRIV_PEM: Optional[str] = None
try:
    if VAPID_PEM_PATH and os.path.exists(VAPID_PEM_PATH):
        with open(VAPID_PEM_PATH, "r") as f:
            _VAPID_PRIV_PEM = f.read()
except Exception as e:  # pragma: no cover
    logger.warning("VAPID PEM load failed: %s", e)

push_router = APIRouter()


class Keys(BaseModel):
    p256dh: str
    auth: str


class SubscribeIn(BaseModel):
    endpoint: str = Field(min_length=8)
    keys: Keys
    ua: Optional[str] = None


class UnsubscribeIn(BaseModel):
    endpoint: str


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sub_id(uid: str, endpoint: str) -> str:
    return f"{uid}_{hashlib.sha256(endpoint.encode()).hexdigest()[:24]}"


@push_router.get("/push/public-key")
async def public_key():
    return {"public_key": VAPID_PUBLIC}


@push_router.post("/push/subscribe")
async def subscribe(body: SubscribeIn, user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    sid = _sub_id(uid, body.endpoint)
    fs.collection(PUSH_COL).document(sid).set({
        "id": sid,
        "user_uid": uid,
        "endpoint": body.endpoint,
        "keys": body.keys.model_dump(),
        "ua": body.ua or "",
        "created_at": _now(),
    }, merge=True)
    return {"ok": True, "id": sid}


@push_router.post("/push/unsubscribe")
async def unsubscribe(body: UnsubscribeIn, user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    sid = _sub_id(uid, body.endpoint)
    ref = fs.collection(PUSH_COL).document(sid)
    if ref.get().exists:
        ref.delete()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Fanout — called from notifications.py after creating an in-app notif.
# ---------------------------------------------------------------------------

def send_push_to_user(user_uid: str, title: str, body_text: str, url: str = "/") -> int:
    """Send the same payload to every subscription registered for `user_uid`.
    Returns number of successful sends. Silently prunes gone (410) subs."""
    if not _VAPID_PRIV_PEM or not VAPID_PUBLIC:
        return 0
    q = fs.collection(PUSH_COL).where(
        filter=firestore.FieldFilter("user_uid", "==", user_uid)
    ).limit(20)
    sent = 0
    for snap in q.stream():
        d = snap.to_dict() or {}
        try:
            webpush(
                subscription_info={
                    "endpoint": d["endpoint"],
                    "keys": d.get("keys", {}),
                },
                data=json.dumps({"title": title, "body": body_text, "url": url}),
                vapid_private_key=_VAPID_PRIV_PEM,
                vapid_claims={"sub": VAPID_SUB},
                ttl=60 * 60 * 24,
            )
            sent += 1
        except WebPushException as e:
            resp = e.response
            if resp is not None and resp.status_code in (404, 410):
                # subscription expired — drop it
                snap.reference.delete()
            else:
                logger.warning("webpush failed: %s", e)
        except Exception as e:  # pragma: no cover
            # Malformed p256dh/auth keys (ASN.1 parsing errors, InvalidKey, etc.)
            # will never succeed — drop the subscription so we stop retrying.
            msg = str(e).lower()
            if "asn.1" in msg or "invalidkey" in msg or "deserialize key" in msg or "invalid length" in msg:
                try:
                    snap.reference.delete()
                    logger.info("webpush: reaped malformed subscription %s (%s)", snap.id, type(e).__name__)
                except Exception as del_err:
                    logger.warning("webpush: could not delete malformed sub %s: %s", snap.id, del_err)
            else:
                logger.warning("webpush unexpected: %s", e)
    return sent


__all__ = ["push_router", "send_push_to_user"]
