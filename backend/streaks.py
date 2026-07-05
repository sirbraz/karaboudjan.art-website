"""
Curator publication streaks — ISO-week counter maintained on the user doc.

Fields written to `Users/{uid}`:
    posts_streak_weeks:        int   (current streak length in weeks)
    posts_streak_last_iso_week: str  ("YYYY-Www", e.g. "2026-W05")
    posts_streak_best:         int   (all-time best streak — bragging rights)
    posts_streak_updated_at:   ISO   (last mutation)

Called once per post creation from posts.py. Deliberately idempotent: publishing
twice in the same ISO week keeps the counter untouched. Missing a week (or
more) resets the streak to 1.
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone

from auth_firebase import fs, USERS_COL

logger = logging.getLogger(__name__)


def _iso_week_str(dt: datetime) -> str:
    y, w, _ = dt.isocalendar()
    return f"{y}-W{w:02d}"


def _prev_iso_week_str(current: str) -> str | None:
    """Return the ISO-week string immediately preceding `current` (or None on bad input)."""
    try:
        year_s, week_s = current.split("-W")
        year, week = int(year_s), int(week_s)
    except Exception:
        return None
    week -= 1
    if week < 1:
        # Move to last ISO week of previous year (either 52 or 53).
        year -= 1
        # Find last ISO week for that year by asking Dec 28 (always in last ISO week).
        try:
            last_week = datetime(year, 12, 28).isocalendar()[1]
        except Exception:
            last_week = 52
        week = last_week
    return f"{year}-W{week:02d}"


def bump_publication_streak(uid: str, when: datetime | None = None) -> dict:
    """Update the caller's streak counters. Returns the new snapshot.

    Rules:
      - Same ISO week as `posts_streak_last_iso_week`  → no-op
      - Immediately next ISO week                       → increment
      - Any other case (first-ever post, or gap > 1)   → reset to 1
    """
    when = when or datetime.now(timezone.utc)
    current = _iso_week_str(when)

    ref = fs.collection(USERS_COL).document(uid)
    snap = ref.get()
    if not snap.exists:
        return {}
    doc = snap.to_dict() or {}
    last = doc.get("posts_streak_last_iso_week")
    weeks = int(doc.get("posts_streak_weeks") or 0)
    best  = int(doc.get("posts_streak_best")  or 0)

    if last == current:
        # Already counted this week — leave counters untouched.
        return {
            "posts_streak_weeks": weeks,
            "posts_streak_best":  best,
            "posts_streak_last_iso_week": last,
        }

    if last and _prev_iso_week_str(current) == last:
        weeks = weeks + 1
    else:
        weeks = 1  # reset (first post OR gap of >= 1 week)

    best = max(best, weeks)
    payload = {
        "posts_streak_weeks": weeks,
        "posts_streak_last_iso_week": current,
        "posts_streak_best": best,
        "posts_streak_updated_at": when.isoformat(),
    }
    try:
        ref.set(payload, merge=True)
    except Exception as e:
        logger.warning("streak write failed for %s: %s", uid, e)
    return payload


__all__ = ["bump_publication_streak"]
