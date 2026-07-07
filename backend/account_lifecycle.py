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

from fastapi import APIRouter, Depends, HTTPException, Request, BackgroundTasks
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
    # Special export url only usable from the deletion cycle — token gates it.
    export_url = f"{FRONTEND_URL.rstrip('/')}/pages/export-during-deletion.html?t={token}"
    logger.info("Soft-delete started uid=%s expires=%s", uid, _iso(now + timedelta(days=DELETION_GRACE_DAYS)))

    # Fire-and-forget confirmation email — no need to await, but we do await
    # so any 4xx from Resend surfaces in logs. Failure is non-fatal.
    email_id = None
    if email:
        try:
            from mailer import send_email, account_deleted_template
            subject, html = account_deleted_template(username, restore_url, export_url, grace_days=DELETION_GRACE_DAYS)
            email_id = await send_email(email, subject, html)
        except Exception as e:  # noqa: BLE001
            logger.warning("account-deleted email failed: %s", e)

    return {
        "ok": True,
        "pending_deletion": True,
        "restore_url": restore_url,
        "export_url": export_url,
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


@account_router.post("/account/export-during-deletion/{token}")
async def export_during_deletion(token: str, background_tasks: BackgroundTasks):
    """Special LGPD export flow accessible ONLY through the deletion cycle
    email link. Anonymous: only the raw restore_token validates identity.
    Generates a data export tied to that user with a 24h TTL.
    """
    if not token or len(token) < 8:
        raise HTTPException(status_code=400, detail="invalid_token")
    q = fs.collection(USERS_COL).where(
        filter=firestore.FieldFilter("restore_token", "==", token)
    ).limit(1)
    matched_uid = None
    matched_username = None
    matched_email = None
    for snap in q.stream():
        d = snap.to_dict() or {}
        # Token is only valid while pending_deletion_at is set and grace not expired
        if not d.get("pending_deletion_at"):
            raise HTTPException(status_code=404, detail="not_pending_deletion")
        # Also make sure the 7-day grace hasn't already expired
        exp = d.get("deletion_grace_expires_at")
        if exp:
            try:
                exp_dt = datetime.fromisoformat(exp)
                if exp_dt.tzinfo is None:
                    exp_dt = exp_dt.replace(tzinfo=timezone.utc)
                if _now() > exp_dt:
                    raise HTTPException(status_code=410, detail="grace_expired")
            except HTTPException:
                raise
            except Exception:
                pass
        matched_uid = snap.id
        matched_username = d.get("username")
        matched_email = d.get("email")
        break
    if not matched_uid:
        raise HTTPException(status_code=404, detail="token_not_found")

    # Kick off the export job using the shared data_export machinery.
    from data_export import _run_export_job, EXPORT_JOBS_COL, EXPORT_TTL_HOURS
    job_id = secrets.token_urlsafe(12)
    dl_token = secrets.token_urlsafe(24)
    now = _now()
    # NB: deletion export TTL is 24h (per spec), not the default 48h.
    fs.collection(EXPORT_JOBS_COL).document(job_id).set({
        "job_id": job_id,
        "uid": matched_uid,
        "token": dl_token,
        "status": "processing",
        "created_at": _iso(now),
        "expires_at": _iso(now + timedelta(hours=24)),
        "source": "deletion_cycle",
    })
    background_tasks.add_task(_run_export_job, job_id, matched_uid, dl_token)
    return {
        "ok": True,
        "job_id": job_id,
        "status": "processing",
        "username": matched_username,
        "email": matched_email,
    }


@account_router.get("/account/export-during-deletion/{token}/status/{job_id}")
async def export_during_deletion_status(token: str, job_id: str):
    """Anonymous status polling via restore-token + job_id."""
    # Validate token still ties to a pending-deletion user (defense in depth)
    q = fs.collection(USERS_COL).where(
        filter=firestore.FieldFilter("restore_token", "==", token)
    ).limit(1)
    valid = False
    for _snap in q.stream():
        valid = True
        break
    if not valid:
        raise HTTPException(status_code=404, detail="token_not_found")
    from data_export import EXPORT_JOBS_COL
    snap = fs.collection(EXPORT_JOBS_COL).document(job_id).get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="job_not_found")
    d = snap.to_dict() or {}
    out = {"job_id": job_id, "status": d.get("status"), "created_at": d.get("created_at")}
    if d.get("status") == "done":
        out["download_url"] = f"{FRONTEND_URL.rstrip('/')}/api/exports/{d.get('token')}.zip"
        out["size_bytes"] = d.get("size_bytes")
    if d.get("status") == "failed":
        out["error"] = d.get("error")
    return out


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
