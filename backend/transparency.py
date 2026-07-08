"""
Transparency endpoint — public monthly aggregate of moderation actions.

Two data sources:
  - `mod_actions` (legacy — reports, bans, resolutions).
  - `admin_audit` (post-level moderation trail: purge / archive / restore / edit).

Endpoints:
  GET /api/transparency/monthly?months=12
  GET /api/moderation/report?months=12   — dedicated public breakdown for the
        /pages/moderation-report.html page. NO titles/authors/uids leak.
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Query
from firebase_admin import firestore  # noqa: F401 — kept for future use

from auth_firebase import fs

logger = logging.getLogger(__name__)
transparency_router = APIRouter()
MOD_ACTIONS_COL = "mod_actions"
ADMIN_AUDIT_COL = "admin_audit"


def _iso_month(dt_str: str) -> str:
    try:
        return dt_str[:7]  # YYYY-MM
    except Exception:
        return "unknown"


@transparency_router.get("/transparency/monthly")
async def transparency_monthly(months: int = Query(12, ge=1, le=36)):
    """Returns anonymised counts per month for the last `months` months."""
    now = datetime.now(timezone.utc)
    # Build the list of month buckets in reverse chronological order
    buckets: list[dict] = []
    for i in range(months):
        yr = now.year
        mo = now.month - i
        while mo <= 0:
            mo += 12
            yr -= 1
        buckets.append({
            "month": f"{yr:04d}-{mo:02d}",
            "posts_removed": 0,
            "comments_removed": 0,
            "bans_temporary": 0,
            "bans_permanent": 0,
            "reports_resolved": 0,
            "warnings_issued": 0,
        })
    idx = {b["month"]: b for b in buckets}

    # Stream mod_actions and bucket
    total_resolution_ms = 0
    resolved_count = 0
    try:
        q = fs.collection(MOD_ACTIONS_COL).limit(5000).stream()
        for snap in q:
            d = snap.to_dict() or {}
            created = d.get("created_at") or ""
            ym = _iso_month(created)
            if ym not in idx:
                continue
            b = idx[ym]
            kind = d.get("kind")
            if kind == "post_removed":
                b["posts_removed"] += 1
            elif kind == "comment_removed":
                b["comments_removed"] += 1
            elif kind == "ban_temp":
                b["bans_temporary"] += 1
            elif kind == "ban_perm":
                b["bans_permanent"] += 1
            elif kind == "report_resolved":
                b["reports_resolved"] += 1
                if d.get("resolution_ms"):
                    total_resolution_ms += int(d["resolution_ms"])
                    resolved_count += 1
            elif kind == "warning_issued":
                b["warnings_issued"] += 1
    except Exception as e:
        logger.warning("transparency aggregate failed: %s", e)

    avg_hours = round((total_resolution_ms / resolved_count) / 3_600_000, 1) if resolved_count else None
    return {
        "months": buckets,
        "avg_report_resolution_hours": avg_hours,
        "generated_at": now.isoformat(),
    }


__all__ = ["transparency_router"]


# ---------------------------------------------------------------------------
# Public moderation report — sourced strictly from admin_audit.
# Nothing beyond aggregated counts is exposed. No titles, no author uids.
# ---------------------------------------------------------------------------
_ACTION_TO_BUCKET = {
    "purge":          "posts_purged",
    "purge_expired":  "posts_purged_expired",
    "archive":        "posts_archived",
    "unarchive":      "posts_unarchived",
    "restore":        "posts_restored",
    "edit":           "posts_edited_by_admin",
}


@transparency_router.get("/moderation/report")
async def moderation_report(months: int = Query(12, ge=1, le=36)):
    """Anonymised monthly counts of admin/curator actions performed on posts.

    Fully public — no titles, no author names, no admin identity. Only counts
    per action per month. Powers /pages/moderation-report.html.
    """
    now = datetime.now(timezone.utc)
    buckets: list[dict] = []
    for i in range(months):
        yr = now.year
        mo = now.month - i
        while mo <= 0:
            mo += 12
            yr -= 1
        b = {"month": f"{yr:04d}-{mo:02d}"}
        for key in _ACTION_TO_BUCKET.values():
            b[key] = 0
        b["actions_other"] = 0
        buckets.append(b)
    idx = {b["month"]: b for b in buckets}

    # purge_expired is a batch action — count `meta.count` if present.
    try:
        q = fs.collection(ADMIN_AUDIT_COL).limit(5000).stream()
        for snap in q:
            d = snap.to_dict() or {}
            ts = d.get("ts") or ""
            ym = ts[:7] if ts else "unknown"
            if ym not in idx:
                continue
            b = idx[ym]
            action = d.get("action") or ""
            key = _ACTION_TO_BUCKET.get(action)
            if key == "posts_purged_expired":
                # Batch — use meta.count if provided, else 1.
                meta = d.get("meta") or {}
                b[key] += int(meta.get("count") or 1)
            elif key:
                b[key] += 1
            else:
                b["actions_other"] += 1
    except Exception as e:
        logger.warning("moderation_report aggregate failed: %s", e)

    # Overall totals (across ALL months in the window) for the hero cards.
    totals = {k: 0 for k in list(_ACTION_TO_BUCKET.values()) + ["actions_other"]}
    for b in buckets:
        for k in totals:
            totals[k] += b.get(k, 0)

    return {
        "months": buckets,
        "totals": totals,
        "generated_at": now.isoformat(),
        "notes": (
            "Contagem anonimizada. Nenhum título, autor ou moderador aparece "
            "aqui. Coletado da coleção `admin_audit` da plataforma."
        ),
    }
