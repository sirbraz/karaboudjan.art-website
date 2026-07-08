"""
admin_audit.py — Admin action audit log.

Every destructive/moderative admin action (purge, archive, unarchive, curator
grant/revoke, etc.) should record an audit entry with:
  - admin_uid, admin_username (denormalised for readability)
  - action ("purge", "archive", "restore", "curator_grant", ...)
  - target_kind ("post", "user", "collection", ...) and target_id
  - Optional `meta` dict with extra context (post_title, author_username, etc.)
  - ts (ISO string) + created_at (SERVER_TIMESTAMP)

Endpoints:
  GET /api/admin/audit  — paginated audit log (admin/curator only).

Helper `record_audit(...)` is safe to import and call from any handler
(try/except wrapped internally, never blocks the primary operation).
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from firebase_admin import firestore

from auth_firebase import require_firebase_user, fs, USERS_COL, _is_verified

logger = logging.getLogger(__name__)

AUDIT_COL = "admin_audit"
admin_audit_router = APIRouter()


def _is_admin(uid: str) -> bool:
    snap = fs.collection(USERS_COL).document(uid).get()
    if not snap.exists:
        return False
    d = snap.to_dict() or {}
    # Karaboudjan.art stores the admin flag on `admin` (bool | "true").
    # Curators (`is_curator`) are also allowed to read audit — they need it
    # for their fiscalisation duties.
    return bool(_is_verified(d.get("admin"))) or bool(d.get("is_curator"))


def record_audit(
    admin_uid: str,
    action: str,
    target_kind: str,
    target_id: str,
    meta: Optional[dict] = None,
) -> None:
    """Persist a single audit entry. Never raises — audit failures must not
    break the primary handler. Deterministic id-less entry (auto-id) so the
    same action logged twice creates two entries (useful for streaks of purges).
    """
    try:
        admin_snap = fs.collection(USERS_COL).document(admin_uid).get()
        admin_data = admin_snap.to_dict() or {} if admin_snap.exists else {}
        doc: dict[str, Any] = {
            "admin_uid": admin_uid,
            "admin_username": admin_data.get("username") or "",
            "admin_name": admin_data.get("name") or "",
            "action": action,
            "target_kind": target_kind,
            "target_id": target_id,
            "meta": meta or {},
            "ts": datetime.now(timezone.utc).isoformat(),
            "created_at": firestore.SERVER_TIMESTAMP,
        }
        fs.collection(AUDIT_COL).add(doc)
    except Exception as e:
        logger.warning("audit record failed: %s (action=%s target=%s)", e, action, target_id)


@admin_audit_router.get("/admin/audit")
async def list_audit(
    limit: int = Query(50, ge=1, le=200),
    action: Optional[str] = Query(None, description="Filter by action name"),
    admin_username: Optional[str] = Query(None, description="Filter by admin"),
    user: dict = Depends(require_firebase_user),
):
    """Admin-only paginated audit log. Newest first."""
    if not _is_admin(user["uid"]):
        raise HTTPException(status_code=403, detail="not_admin")
    q = fs.collection(AUDIT_COL).order_by(
        "ts", direction=firestore.Query.DESCENDING
    ).limit(min(200, limit * 3))
    out: list[dict] = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        if action and d.get("action") != action:
            continue
        if admin_username and (d.get("admin_username") or "").lower() != admin_username.lower():
            continue
        out.append({
            "id": snap.id,
            "admin_uid": d.get("admin_uid"),
            "admin_username": d.get("admin_username"),
            "admin_name": d.get("admin_name"),
            "action": d.get("action"),
            "target_kind": d.get("target_kind"),
            "target_id": d.get("target_id"),
            "meta": d.get("meta") or {},
            "ts": d.get("ts"),
        })
        if len(out) >= limit:
            break
    return {"results": out, "count": len(out)}


__all__ = ["admin_audit_router", "record_audit"]
