"""
access_streak.py — Reddit/Duolingo-style login streak.

Storage on the user's document in `users`:
- access_streak_current  int
- access_streak_longest  int
- access_streak_last_day str  ISO date (YYYY-MM-DD, UTC)
- access_streak_next_freeze_at str  ISO datetime — when a freeze becomes
                                  available again (<= now means READY).

Rules
- One tick per calendar day (UTC). Idempotent.
- Consecutive day: current += 1.
- Gap of 2 days AND freeze is available: auto-consume freeze, current
  += 1, schedule next freeze at now + 5 days.
- Otherwise the streak resets to 1.
- `access_streak_longest` tracks the best all-time run (badge fuel).
- Freeze cadence: unused freeze stays "ready" indefinitely.
"""
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from auth_firebase import fs, require_firebase_user, require_active_user

logger = logging.getLogger("access_streak")
streak_router = APIRouter(prefix="/api")

USERS_COL = "Users"   # matches auth_firebase.USERS_COL — capital U
FREEZE_INTERVAL_DAYS = 5


def _today_utc() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def _yesterday_utc(today: str) -> str:
    d = datetime.fromisoformat(today).date() - timedelta(days=1)
    return d.isoformat()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _freeze_available(profile: dict, now: datetime) -> bool:
    next_at = profile.get("access_streak_next_freeze_at")
    if not next_at:
        return True
    try:
        return datetime.fromisoformat(next_at.replace("Z", "+00:00")) <= now
    except ValueError:
        return True


def _vacation_active(profile: dict, now: datetime) -> bool:
    """Modo Férias — pausa a streak sem consumir freeze.

    Ativado quando:
      - `vacation_active` == True (pausa manual, sem data limite), OU
      - `vacation_until` é uma data ISO no futuro.
    """
    if profile.get("vacation_active"):
        # Se houver data-limite e ela já passou, o modo desativa automaticamente.
        until = profile.get("vacation_until")
        if until:
            try:
                until_dt = datetime.fromisoformat(until.replace("Z", "+00:00"))
                return until_dt > now
            except ValueError:
                return True
        return True
    return False


def _snapshot_state(profile: dict) -> dict:
    now = datetime.now(timezone.utc)
    return {
        "current":  int(profile.get("access_streak_current") or 0),
        "longest":  int(profile.get("access_streak_longest") or 0),
        "last_day": profile.get("access_streak_last_day") or None,
        "freeze_available": _freeze_available(profile, now),
        "next_freeze_at":   profile.get("access_streak_next_freeze_at") or None,
        "vacation_active":  _vacation_active(profile, now),
        "vacation_until":   profile.get("vacation_until") or None,
    }


@streak_router.post("/users/me/ping-streak")
async def ping_streak(user: dict = Depends(require_active_user)):
    ref = fs.collection(USERS_COL).document(user["uid"])
    snap = ref.get()
    profile = snap.to_dict() or {} if snap.exists else {}

    today = _today_utc()
    now = datetime.now(timezone.utc)
    last_day = profile.get("access_streak_last_day")
    current = int(profile.get("access_streak_current") or 0)
    longest = int(profile.get("access_streak_longest") or 0)

    # Modo Férias — não incrementa, não reseta, não consome freeze.
    if _vacation_active(profile, now):
        return {"ok": True, "unchanged": True, "on_vacation": True, **_snapshot_state(profile)}

    saved_by_freeze = False
    if last_day == today:
        return {"ok": True, "unchanged": True, **_snapshot_state(profile)}

    if not last_day:
        current = 1
    elif last_day == _yesterday_utc(today):
        current += 1
    else:
        gap = (datetime.fromisoformat(today).date()
               - datetime.fromisoformat(last_day).date()).days
        if gap == 2 and _freeze_available(profile, now):
            saved_by_freeze = True
            current += 1
        else:
            current = 1

    longest = max(longest, current)
    updates = {
        "access_streak_current":  current,
        "access_streak_longest":  longest,
        "access_streak_last_day": today,
    }
    if saved_by_freeze:
        updates["access_streak_last_freeze_at"] = _now_iso()
        updates["access_streak_next_freeze_at"] = (
            now + timedelta(days=FREEZE_INTERVAL_DAYS)
        ).isoformat()
    ref.set(updates, merge=True)

    try:
        _maybe_award_streak_badge(user["uid"], longest)
    except Exception as e:
        logger.warning("streak badge award skipped: %s", e)

    profile.update(updates)
    return {
        "ok": True,
        "unchanged": False,
        "saved_by_freeze": saved_by_freeze,
        **_snapshot_state(profile),
    }


@streak_router.get("/users/me/streak")
async def get_streak(user: dict = Depends(require_firebase_user)):
    snap = fs.collection(USERS_COL).document(user["uid"]).get()
    profile = snap.to_dict() or {} if snap.exists else {}
    return _snapshot_state(profile)


class VacationIn(BaseModel):
    active: bool
    until: Optional[str] = Field(default=None, description="ISO date/datetime UTC quando o modo desliga automaticamente. null = pausa manual sem prazo.")


@streak_router.patch("/users/me/vacation")
async def set_vacation(body: VacationIn, user: dict = Depends(require_firebase_user)):
    """Liga/desliga o Modo Férias. Enquanto ativo, a streak fica congelada:
    - não incrementa
    - não zera
    - não consome freeze
    Pode ter uma data-limite opcional; após ela, o modo desativa sozinho no
    próximo ping.
    """
    ref = fs.collection(USERS_COL).document(user["uid"])
    until_iso: Optional[str] = None
    if body.active and body.until:
        s = body.until.strip()
        # Aceita "YYYY-MM-DD" ou ISO datetime completa.
        try:
            if len(s) == 10 and s[4] == "-" and s[7] == "-":
                dt = datetime.fromisoformat(s + "T23:59:59+00:00")
            else:
                dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
            until_iso = dt.astimezone(timezone.utc).isoformat()
        except ValueError:
            until_iso = None
    updates = {
        "vacation_active": bool(body.active),
        "vacation_until":  until_iso if body.active else None,
        "vacation_updated_at": _now_iso(),
    }
    ref.set(updates, merge=True)
    snap = ref.get()
    return {"ok": True, **_snapshot_state(snap.to_dict() or {})}


@streak_router.get("/users/me/vacation")
async def get_vacation(user: dict = Depends(require_firebase_user)):
    snap = fs.collection(USERS_COL).document(user["uid"]).get()
    profile = snap.to_dict() or {} if snap.exists else {}
    now = datetime.now(timezone.utc)
    return {
        "vacation_active": _vacation_active(profile, now),
        "vacation_until":  profile.get("vacation_until") or None,
    }


STREAK_BADGE_MILESTONES = [
    (7,   "access_streak_7",   "Semana firme"),
    (30,  "access_streak_30",  "Mês devoto"),
    (100, "access_streak_100", "Centenário"),
    (365, "access_streak_365", "Ano inteiro"),
]


def _maybe_award_streak_badge(uid: str, longest: int) -> None:
    """Idempotent per-milestone badge unlock. Uses a deterministic doc id
    so re-runs are no-ops."""
    for threshold, badge_id, badge_name in STREAK_BADGE_MILESTONES:
        if longest < threshold:
            continue
        doc_id = f"{uid}_{badge_id}"
        fs.collection("badges").document(doc_id).set({
            "user_uid": uid,
            "badge_id": badge_id,
            "badge_name": badge_name,
            "unlocked_at": _now_iso(),
        }, merge=True)


__all__ = ["streak_router"]
