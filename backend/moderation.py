"""
moderation.py — Denúncias (reports), Strikes and Suspensions.

## Data model

### `moderation_reports` (Firestore)
Fields:
  id            str
  reporter_uid  str
  reporter_username str (snapshot)
  target_kind   Literal["post", "comment", "user"]
  target_id     str
  target_owner_uid str     — snapshot of the target's author/owner for
                            faster strike issuance during resolve
  reason        Literal["spam", "harassment", "hate", "porn", "illegal",
                        "misinfo", "off_topic", "other"]
  details       str        — optional free text (≤ 500 chars)
  status        Literal["open", "resolved_dismissed", "resolved_strike",
                        "resolved_purged"]
  created_at    ISO datetime
  resolved_at   ISO datetime | None
  resolved_by   uid | None
  resolver_notes str | None

### `strikes` (Firestore)
Fields:
  id            str
  user_uid      str
  issued_by_uid str
  issued_by_username str
  reason        str        — free-text; mirrors the reason from the source report
  severity      Literal["warn", "susp7", "susp30", "perma"]
  created_at    ISO datetime
  source_report_id str | None  — links back to the report that triggered it
  expires_at    ISO datetime | None  — for temporary suspensions

### `users` (existing) — augmented
  strikes_count  int         — denormalised count of active strikes
  suspended_until ISO datetime | None
  banned          bool        — permanent suspension
  banned_at       ISO datetime | None

## Rules
- Any logged-in user can `POST /moderation/reports`, up to 5 open reports
  per hour to avoid spam.
- Cannot report your own post/comment/profile (400 own_target).
- Cannot report the same target twice while a prior report is still open
  (400 duplicate_report).
- Admin resolves via `POST /moderation/reports/{id}/resolve`:
    action="dismiss"  → mark resolved_dismissed, no strike
    action="strike"   → issue a strike on the target's author, mark
                        resolved_strike. severity defaults to "warn";
                        upgrades based on the target's existing strikes.
    action="purge"    → same as strike + delete the target post/comment
                        via admin flow (currently only implemented for
                        posts; comments and users return 501).
- Automatic strike escalation:
    strikes_count 0→1: warn
    strikes_count 1→2: susp7  (7 days)
    strikes_count 2→3: susp30 (30 days)
    strikes_count ≥ 3: perma  (indefinite ban)
- The `require_firebase_user` middleware refuses any call from a
  suspended/banned user with 403 `suspended` (except allow-list of
  read-only endpoints — enforced elsewhere if needed).
"""
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from firebase_admin import firestore
from pydantic import BaseModel, Field

from auth_firebase import fs, require_firebase_user, require_admin

logger = logging.getLogger("moderation")
mod_router = APIRouter(prefix="/api")

REPORTS_COL = "moderation_reports"
STRIKES_COL = "strikes"
USERS_COL   = "Users"   # matches auth_firebase.USERS_COL — capital U
POSTS_COL   = "curator_posts"

MAX_OPEN_REPORTS_PER_HOUR = 5


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------- Reports ----------
class ReportIn(BaseModel):
    target_kind: Literal["post", "comment", "user"]
    target_id:   str = Field(min_length=1, max_length=128)
    reason:      Literal["spam", "harassment", "hate", "porn", "illegal",
                         "misinfo", "off_topic", "other"]
    details:     Optional[str] = Field(default=None, max_length=500)


def _snapshot_target_owner(target_kind: str, target_id: str) -> str:
    """Best-effort snapshot of the target's author/owner UID at report time.
    Falls back to "" if lookup fails — the resolver can look it up later.
    """
    try:
        if target_kind == "post":
            snap = fs.collection(POSTS_COL).document(target_id).get()
            if snap.exists:
                return (snap.to_dict() or {}).get("author_uid") or ""
        elif target_kind == "user":
            # Target IS the user — the "owner" is themselves.
            return target_id
        elif target_kind == "comment":
            # Comments are stored in a FLAT collection (`post_comments`),
            # not as sub-documents. `target_id` may be either the plain
            # comment id, or the "<post_id>:<comment_id>" form used by
            # the report modal / admin deep links.
            from comments import COMMENT_COL
            cid = target_id.split(":", 1)[1] if ":" in target_id else target_id
            snap = fs.collection(COMMENT_COL).document(cid).get()
            if snap.exists:
                return (snap.to_dict() or {}).get("author_uid") or ""
    except Exception as e:
        logger.warning("target owner lookup failed: %s", e)
    return ""


@mod_router.post("/moderation/reports")
async def create_report(body: ReportIn, user: dict = Depends(require_firebase_user)):
    owner_uid = _snapshot_target_owner(body.target_kind, body.target_id)
    if owner_uid and owner_uid == user["uid"]:
        raise HTTPException(status_code=400, detail="own_target")

    # Rate-limit + duplicate check via a SINGLE query on `reporter_uid`
    # only, then filter client-side. Avoids needing a composite index in
    # Firestore for this low-cardinality path.
    hour_ago = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    q = fs.collection(REPORTS_COL).where(
        filter=firestore.FieldFilter("reporter_uid", "==", user["uid"])
    ).limit(100)
    recent_count = 0
    for snap in q.stream():
        d = snap.to_dict() or {}
        # Duplicate: same reporter targeting the same doc while any prior
        # report is still open.
        if d.get("target_id") == body.target_id and d.get("status") == "open":
            raise HTTPException(status_code=400, detail="duplicate_report")
        # Rate limit: count everything from this reporter in the last hour.
        if (d.get("created_at") or "") >= hour_ago:
            recent_count += 1
    if recent_count >= MAX_OPEN_REPORTS_PER_HOUR:
        raise HTTPException(status_code=429, detail="rate_limited")

    reporter_profile = (fs.collection(USERS_COL).document(user["uid"]).get().to_dict() or {})
    rid = uuid.uuid4().hex
    doc = {
        "id": rid,
        "reporter_uid": user["uid"],
        "reporter_username": reporter_profile.get("username") or "",
        "target_kind": body.target_kind,
        "target_id": body.target_id,
        "target_owner_uid": owner_uid,
        "reason": body.reason,
        "details": (body.details or "").strip(),
        "status": "open",
        "created_at": _now_iso(),
        "resolved_at": None,
        "resolved_by": None,
        "resolver_notes": None,
    }
    fs.collection(REPORTS_COL).document(rid).set(doc)
    return {"ok": True, "id": rid}


@mod_router.get("/moderation/reports")
async def list_reports(
    status: str = "open",
    limit: int = 30,
    _: dict = Depends(require_admin),
):
    if status not in ("open", "resolved_dismissed", "resolved_strike", "resolved_purged", "all"):
        raise HTTPException(status_code=400, detail="invalid_status")
    # Fetch without a status filter and post-filter in memory so we don't
    # need per-status composite indexes. Volume here is small (moderation
    # queue is typically a few dozen items).
    q = fs.collection(REPORTS_COL).limit(500)
    items = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        if status != "all" and d.get("status") != status:
            continue
        items.append(d)
    # Newest first
    items.sort(key=lambda d: d.get("created_at") or "", reverse=True)
    return {"results": items[:limit]}


class ResolveIn(BaseModel):
    action: Literal["dismiss", "strike", "purge"]
    notes:  Optional[str] = Field(default=None, max_length=500)


def _severity_for_next_strike(current_count: int) -> str:
    """Escalation ladder. See module docstring."""
    if current_count == 0:
        return "warn"
    if current_count == 1:
        return "susp7"
    if current_count == 2:
        return "susp30"
    return "perma"


def _apply_strike_to_user(user_uid: str, severity: str, reason: str,
                          issued_by_uid: str, issued_by_username: str,
                          source_report_id: Optional[str]) -> dict:
    """Create a strike doc, update the target user's counters and set
    suspension/ban fields as needed. Returns the strike doc.
    """
    now = datetime.now(timezone.utc)
    expires_at = None
    if severity == "susp7":
        expires_at = (now + timedelta(days=7)).isoformat()
    if severity == "susp30":
        expires_at = (now + timedelta(days=30)).isoformat()
    # perma: no expiration — banned flag set instead

    sid = uuid.uuid4().hex
    strike_doc = {
        "id": sid,
        "user_uid": user_uid,
        "issued_by_uid": issued_by_uid,
        "issued_by_username": issued_by_username,
        "reason": reason,
        "severity": severity,
        "created_at": now.isoformat(),
        "source_report_id": source_report_id,
        "expires_at": expires_at,
    }
    fs.collection(STRIKES_COL).document(sid).set(strike_doc)

    user_updates = {"strikes_count": firestore.Increment(1)}
    if severity in ("susp7", "susp30"):
        user_updates["suspended_until"] = expires_at
    if severity == "perma":
        user_updates["banned"] = True
        user_updates["banned_at"] = now.isoformat()
    fs.collection(USERS_COL).document(user_uid).set(user_updates, merge=True)
    return strike_doc


@mod_router.post("/moderation/reports/{report_id}/resolve")
async def resolve_report(report_id: str, body: ResolveIn, admin: dict = Depends(require_admin)):
    ref = fs.collection(REPORTS_COL).document(report_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    report = snap.to_dict() or {}
    if report.get("status") != "open":
        raise HTTPException(status_code=400, detail="not_open")

    admin_profile = (fs.collection(USERS_COL).document(admin["uid"]).get().to_dict() or {})
    updates = {
        "resolved_at": _now_iso(),
        "resolved_by": admin["uid"],
        "resolver_notes": (body.notes or "").strip() or None,
    }
    strike_info = None

    if body.action == "dismiss":
        updates["status"] = "resolved_dismissed"
    else:
        # Both "strike" and "purge" issue a strike on the target owner.
        owner_uid = report.get("target_owner_uid") or _snapshot_target_owner(
            report.get("target_kind", ""), report.get("target_id", ""),
        )
        if not owner_uid:
            raise HTTPException(status_code=400, detail="owner_unknown")
        owner_snap = fs.collection(USERS_COL).document(owner_uid).get()
        current = int((owner_snap.to_dict() or {}).get("strikes_count") or 0) if owner_snap.exists else 0
        severity = _severity_for_next_strike(current)
        strike_info = _apply_strike_to_user(
            user_uid=owner_uid,
            severity=severity,
            reason=report.get("reason") or "unspecified",
            issued_by_uid=admin["uid"],
            issued_by_username=admin_profile.get("username") or "",
            source_report_id=report_id,
        )
        if body.action == "purge" and report.get("target_kind") == "post":
            # Best-effort purge of the target post. Comments/users not
            # supported through this endpoint yet — 501 for clarity.
            try:
                fs.collection(POSTS_COL).document(report["target_id"]).delete()
            except Exception as e:
                logger.warning("purge failed: %s", e)
        elif body.action == "purge":
            raise HTTPException(status_code=501, detail="purge_not_supported_for_target_kind")

        updates["status"] = "resolved_purged" if body.action == "purge" else "resolved_strike"

    ref.set(updates, merge=True)
    return {"ok": True, "action": body.action, "strike": strike_info}


# ---------- Strikes read ----------
@mod_router.get("/users/me/strikes")
async def my_strikes(user: dict = Depends(require_firebase_user)):
    """Every user can view their own strike history + current suspension state."""
    q = fs.collection(STRIKES_COL).where(
        filter=firestore.FieldFilter("user_uid", "==", user["uid"])
    ).limit(50)
    items = [snap.to_dict() for snap in q.stream()]
    items.sort(key=lambda d: d.get("created_at") or "", reverse=True)
    profile = (fs.collection(USERS_COL).document(user["uid"]).get().to_dict() or {})
    now = datetime.now(timezone.utc).isoformat()
    suspended_until = profile.get("suspended_until")
    active_suspension = bool(suspended_until and suspended_until > now)
    return {
        "strikes": items,
        "strikes_count": int(profile.get("strikes_count") or 0),
        "suspended_until": suspended_until if active_suspension else None,
        "banned": bool(profile.get("banned")),
    }


@mod_router.get("/moderation/users/{user_uid}/strikes")
async def user_strikes_admin(user_uid: str, _: dict = Depends(require_admin)):
    """Admin-only view of any user's strike history."""
    q = fs.collection(STRIKES_COL).where(
        filter=firestore.FieldFilter("user_uid", "==", user_uid)
    ).limit(50)
    items = [snap.to_dict() for snap in q.stream()]
    items.sort(key=lambda d: d.get("created_at") or "", reverse=True)
    profile = (fs.collection(USERS_COL).document(user_uid).get().to_dict() or {})
    return {
        "strikes": items,
        "strikes_count": int(profile.get("strikes_count") or 0),
        "suspended_until": profile.get("suspended_until"),
        "banned": bool(profile.get("banned")),
    }


class ManualStrikeIn(BaseModel):
    user_uid: str
    reason:   str = Field(min_length=3, max_length=500)
    severity: Literal["warn", "susp7", "susp30", "perma"] = "warn"


@mod_router.post("/moderation/strikes")
async def issue_strike(body: ManualStrikeIn, admin: dict = Depends(require_admin)):
    """Admin-issued strike, no source report."""
    admin_profile = (fs.collection(USERS_COL).document(admin["uid"]).get().to_dict() or {})
    strike = _apply_strike_to_user(
        user_uid=body.user_uid,
        severity=body.severity,
        reason=body.reason,
        issued_by_uid=admin["uid"],
        issued_by_username=admin_profile.get("username") or "",
        source_report_id=None,
    )
    return {"ok": True, "strike": strike}


class LiftIn(BaseModel):
    user_uid: str
    action:   Literal["clear_suspension", "unban"] = "clear_suspension"


@mod_router.post("/moderation/lift")
async def lift_suspension(body: LiftIn, _: dict = Depends(require_admin)):
    """Manually clear a temporary suspension or lift a permanent ban."""
    updates = {}
    if body.action == "clear_suspension":
        updates["suspended_until"] = None
    elif body.action == "unban":
        updates["banned"] = False
        updates["banned_at"] = None
        updates["suspended_until"] = None
    fs.collection(USERS_COL).document(body.user_uid).set(updates, merge=True)
    return {"ok": True, "action": body.action}


# ---------- Warnings (Home banners for 3-strike system) ----------
# Mensagens explicam onde o usuário está NA escala e o que vem depois. A
# ideia é o banner sozinho ser um mini-manual da política de moderação.
STRIKE_POLICY_TEXT = (
    "Nosso sistema é 3-strikes:  "
    "1º strike = aviso  ·  "
    "2º strike = suspensão de 7 dias  ·  "
    "3º strike = suspensão de 30 dias  ·  "
    "4º strike (denúncia validada) = banimento com 7 dias corridos para recurso; "
    "após esse prazo a conta é apagada em definitivo."
)
SEVERITY_COPY = {
    "warn":   {"title": "1º strike — você recebeu um aviso da moderação",
               "message": ("Nossa moderação analisou uma denúncia sobre um conteúdo seu e considerou procedente. "
                           "Este é o 1º de 3 strikes — não há restrições na sua conta ainda. "
                           "O próximo strike gera uma suspensão de 7 dias.\n\n" + STRIKE_POLICY_TEXT)},
    "susp7":  {"title": "2º strike — sua conta está suspensa por 7 dias",
               "message": ("Você pode ler o site normalmente, mas ações de escrita (publicar, comentar, seguir, salvar) "
                           "estão bloqueadas até a data indicada. O 3º strike gera uma suspensão de 30 dias.\n\n"
                           + STRIKE_POLICY_TEXT)},
    "susp30": {"title": "3º strike — sua conta está suspensa por 30 dias",
               "message": ("Ações de escrita estão bloqueadas até a data indicada. O próximo strike bane sua conta "
                           "permanentemente, com uma janela de 7 dias corridos para recurso antes da exclusão definitiva.\n\n"
                           + STRIKE_POLICY_TEXT)},
    "perma":  {"title": "4º strike — sua conta foi banida",
               "message": ("Você acumulou 4 strikes procedentes. Sua conta foi banida e será apagada em definitivo em 7 dias corridos. "
                           "Se acredita que houve engano, envie um recurso para moderacao@karaboudjan.art dentro desse prazo. "
                           "Sem manifestação até lá, todos os seus dados serão removidos.\n\n" + STRIKE_POLICY_TEXT)},
}


@mod_router.get("/me/warnings")
async def my_warnings(user: dict = Depends(require_firebase_user)):
    """Retorna avisos ativos da moderação para o usuário logado — cada strike
    não-lido vira 1 banner na Home. `POST /me/warnings/{id}/ack` marca o
    strike como visto para que não reapareça no próximo login.
    """
    q = fs.collection(STRIKES_COL).where(
        filter=firestore.FieldFilter("user_uid", "==", user["uid"])
    ).limit(50)
    items = []
    for snap in q.stream():
        d = snap.to_dict() or {}
        if d.get("acked_by_user_at"):
            continue
        sev = d.get("severity") or "warn"
        copy = SEVERITY_COPY.get(sev, SEVERITY_COPY["warn"])
        items.append({
            "id":       d.get("id") or snap.id,
            "severity": sev,
            "created_at": d.get("created_at"),
            "expires_at": d.get("expires_at"),
            "title":    copy["title"],
            "message":  copy["message"],
        })
    items.sort(key=lambda x: x.get("created_at") or "", reverse=True)
    return {"warnings": items}


@mod_router.post("/me/warnings/{strike_id}/ack")
async def ack_warning(strike_id: str, user: dict = Depends(require_firebase_user)):
    """Marca o strike como lido pelo usuário. Idempotente. Não desfaz o
    strike — só some com o banner."""
    ref = fs.collection(STRIKES_COL).document(strike_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    d = snap.to_dict() or {}
    if d.get("user_uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="not_your_strike")
    ref.set({"acked_by_user_at": _now_iso()}, merge=True)
    return {"ok": True}


REPORT_RETENTION_DAYS = 15


def prune_expired_reports(max_docs: int = 2000) -> int:
    """Hard-delete moderation_reports older than REPORT_RETENTION_DAYS.

    Runs from `_reports_janitor` in `server.py`. Purges records regardless of
    status — after 15 days, resolved records add no operational value and
    open reports that old are stale by definition. Strike records are kept
    (they live in a separate collection and are the actual disciplinary
    trail).
    """
    cutoff = (datetime.now(timezone.utc) - timedelta(days=REPORT_RETENTION_DAYS)).isoformat()
    deleted = 0
    # Firestore doesn't natively range-delete; batch-fetch newest N and
    # filter client-side. max_docs caps per-run cost.
    q = fs.collection(REPORTS_COL).limit(max_docs)
    batch = fs.batch()
    ops = 0
    for snap in q.stream():
        d = snap.to_dict() or {}
        created = d.get("created_at") or ""
        if created and created < cutoff:
            batch.delete(snap.reference)
            ops += 1
            deleted += 1
            if ops % 400 == 0:
                batch.commit()
                batch = fs.batch()
    if ops % 400 != 0:
        try:
            batch.commit()
        except Exception as e:
            logger.warning("reports janitor final commit failed: %s", e)
    return deleted


__all__ = ["mod_router", "prune_expired_reports", "REPORT_RETENTION_DAYS"]
