"""
Account lifecycle endpoints — soft-delete with 7-day grace, deactivate,
and account-restore flow.

Firestore user document additions:
  deactivated:          bool    — hidden from feeds/searches but still authenticatable
  pending_deletion_at:  ISO str — set when user requests deletion; if now > that + 7d,
                                  a nightly job (or lazy check) will hard-delete.
  restore_token:        str     — one-time token emailed at deletion time for undo.

Endpoints:
  POST   /me/deactivate                  — flip deactivated=true
  POST   /me/reactivate                  — flip deactivated=false (also called on next login)
  POST   /me/delete                      — starts 7-day soft-delete, returns { restore_url }
  POST   /me/delete/cancel               — cancels soft-delete (owner-initiated, must be logged in)
  GET    /account/restore/{token}        — landing that flips off pending_deletion_at
  POST   /account/restore/{token}        — same as GET but for POST clients
"""
from __future__ import annotations
import os
import secrets
import logging
from datetime import datetime, timezone, timedelta

from fastapi import APIRouter, Depends, HTTPException, Request
from firebase_admin import firestore

from auth_firebase import require_firebase_user, fs, USERS_COL, _serialize_user, USERNAMES_COL

logger = logging.getLogger(__name__)

account_router = APIRouter()

DELETION_GRACE_DAYS = 7
FRONTEND_URL = os.environ.get("FRONTEND_URL", "https://karaboudjan.art")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.isoformat()


@account_router.post("/me/deactivate")
async def deactivate_me(user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    fs.collection(USERS_COL).document(uid).set({
        "deactivated": True,
        "deactivated_at": _iso(_now()),
        "updated_at": _iso(_now()),
    }, merge=True)
    return {"ok": True, "deactivated": True}


@account_router.post("/me/reactivate")
async def reactivate_me(user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    fs.collection(USERS_COL).document(uid).set({
        "deactivated": False,
        "deactivated_at": None,
        "updated_at": _iso(_now()),
    }, merge=True)
    return {"ok": True, "deactivated": False}


@account_router.post("/me/delete")
async def start_soft_delete(user: dict = Depends(require_firebase_user)):
    """Begin the 7-day soft-deletion window. Stores a random restore token
    and emails the user a one-click restore link."""
    uid = user["uid"]
    token = secrets.token_urlsafe(24)
    now = _now()
    # Read user doc to pull email + username for the confirmation mail
    user_snap = fs.collection(USERS_COL).document(uid).get()
    user_doc = user_snap.to_dict() if user_snap.exists else {}
    username = user_doc.get("username") or "voce"
    email = user_doc.get("email") or user.get("email")

    fs.collection(USERS_COL).document(uid).set({
        "pending_deletion_at": _iso(now),
        "deletion_grace_expires_at": _iso(now + timedelta(days=DELETION_GRACE_DAYS)),
        "restore_token": token,
        "deactivated": True,
        "deactivated_at": _iso(now),
        "updated_at": _iso(now),
    }, merge=True)
    restore_url = f"{FRONTEND_URL.rstrip('/')}/pages/restore.html?t={token}"
    logger.info("Soft-delete started uid=%s expires=%s", uid, _iso(now + timedelta(days=DELETION_GRACE_DAYS)))

    # Fire-and-forget confirmation email — no need to await, but we do await
    # so any 4xx from Resend surfaces in logs. Failure is non-fatal.
    email_id = None
    if email:
        try:
            from mailer import send_email, account_deleted_template
            subject, html = account_deleted_template(username, restore_url, grace_days=DELETION_GRACE_DAYS)
            email_id = await send_email(email, subject, html)
        except Exception as e:  # noqa: BLE001
            logger.warning("account-deleted email failed: %s", e)

    return {
        "ok": True,
        "pending_deletion": True,
        "restore_url": restore_url,
        "grace_days": DELETION_GRACE_DAYS,
        "email_sent": bool(email_id),
    }


@account_router.post("/me/delete/cancel")
async def cancel_soft_delete(user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    fs.collection(USERS_COL).document(uid).set({
        "pending_deletion_at": None,
        "deletion_grace_expires_at": None,
        "restore_token": None,
        "deactivated": False,
        "deactivated_at": None,
        "updated_at": _iso(_now()),
    }, merge=True)
    return {"ok": True, "pending_deletion": False}


@account_router.get("/account/restore/{token}")
async def restore_by_token_get(token: str):
    return await _restore(token)


@account_router.post("/account/restore/{token}")
async def restore_by_token_post(token: str):
    return await _restore(token)


async def _restore(token: str):
    if not token or len(token) < 8:
        raise HTTPException(status_code=400, detail="invalid_token")
    q = fs.collection(USERS_COL).where(
        filter=firestore.FieldFilter("restore_token", "==", token)
    ).limit(1)
    for snap in q.stream():
        fs.collection(USERS_COL).document(snap.id).set({
            "pending_deletion_at": None,
            "deletion_grace_expires_at": None,
            "restore_token": None,
            "deactivated": False,
            "deactivated_at": None,
            "updated_at": _iso(_now()),
        }, merge=True)
        return {"ok": True, "restored": True, "username": (snap.to_dict() or {}).get("username")}
    raise HTTPException(status_code=404, detail="token_not_found_or_expired")


def hard_delete_expired_accounts() -> int:
    """Background helper — called from a cron / startup task. Hard-deletes any
    user whose grace window has expired. Preserves their posts/comments but
    scrubs identifying fields."""
    now = _now()
    q = fs.collection(USERS_COL).where(
        filter=firestore.FieldFilter("pending_deletion_at", "!=", None)
    ).limit(200)
    n = 0
    for snap in q.stream():
        d = snap.to_dict() or {}
        expires = d.get("deletion_grace_expires_at")
        if not expires:
            continue
        try:
            expires_dt = datetime.fromisoformat(expires)
        except Exception:
            continue
        if expires_dt.tzinfo is None:
            expires_dt = expires_dt.replace(tzinfo=timezone.utc)
        if now < expires_dt:
            continue
        # Scrub identifying fields; keep the record so foreign keys don't break.
        # Free the username reservation so someone else can claim it.
        prev_username = d.get("username")
        fs.collection(USERS_COL).document(snap.id).set({
            "username": None,
            "name": "[CONTA DELETADA]",
            "userbio": "",
            "image": None,
            "cover": None,
            "email": None,
            "deleted": True,
            "deleted_at": _iso(now),
            "pending_deletion_at": None,
            "deletion_grace_expires_at": None,
            "restore_token": None,
            "deactivated": True,
        }, merge=True)
        if prev_username:
            try:
                fs.collection(USERNAMES_COL).document(prev_username.lower()).delete()
            except Exception:
                pass
        n += 1
    if n:
        logger.info("Hard-deleted %d expired accounts", n)
    return n


__all__ = ["account_router", "hard_delete_expired_accounts"]
