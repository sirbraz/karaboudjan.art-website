"""
Badges / Conquistas — Karaboudjan.art.

Simple, lazy badge system:
- Static catalog of badges (see BADGES below).
- Each badge has a rule that inspects Firestore counters (favorite_count,
  publications count, followers, saves, reading lists, etc.) to decide if a
  user unlocks it. Computation is on-demand (cheap, only when the user opens
  their badge tab).
- Users pick ONE badge to display next to their name — stored on
  Users/{uid}.displayed_badge. `_serialize_user` picks it up automatically.

Endpoints (all under /api):
    GET    /badges/catalog                — full catalog (id, name, icon, rule text)
    GET    /badges/me                     — my unlocked badges + displayed badge
    POST   /badges/display                — { badge_id | null } set/clear displayed
    GET    /users/{username}/badges       — public unlocked badges for username
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone, timedelta
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from firebase_admin import firestore
from pydantic import BaseModel, Field

from auth_firebase import (
    require_firebase_user, fs, USERS_COL, USERNAMES_COL,
    normalize_username, is_valid_username, _is_verified,
)

logger = logging.getLogger(__name__)

POSTS_COL = "curator_posts"
FAV_COL = "post_favorites"
COL_COL = "favorite_collections"
LISTS_COL = "reading_lists"
FOLLOWS_COL = "follows"

badges_router = APIRouter()


# ---------------------------------------------------------------------------
# Static catalog. `icon` is a short label (kept as text — the frontend maps
# icon strings to inline SVGs to keep the Karaboudjan aesthetic).
# ---------------------------------------------------------------------------
BADGES = [
    # Verified / Curator are automatic and non-selectable — surfaced separately
    {"id": "verified", "name": "Verificado", "icon": "verified", "kind": "auto",
     "desc": "Perfil verificado pela curadoria."},
    {"id": "curator",  "name": "Curador oficial", "icon": "curator", "kind": "auto",
     "desc": "Curador oficial Karaboudjan.art."},

    # Creator milestones
    {"id": "first_post",   "name": "Estreante", "icon": "pen",
     "desc": "Publicou o primeiro artigo.", "kind": "posts", "threshold": 1},
    {"id": "creator_5",    "name": "Escritor(a)", "icon": "quill",
     "desc": "Publicou 5 artigos.", "kind": "posts", "threshold": 5},
    {"id": "creator_25",   "name": "Voz da casa", "icon": "book-open",
     "desc": "Publicou 25 artigos.", "kind": "posts", "threshold": 25, "rare": True},

    # Saver milestones (posts the user has saved)
    {"id": "saver_10",     "name": "Colecionador(a)", "icon": "bookmark",
     "desc": "Salvou 10 publicações.", "kind": "saves", "threshold": 10},
    {"id": "saver_50",     "name": "Bibliomaníaco(a)", "icon": "library",
     "desc": "Salvou 50 publicações.", "kind": "saves", "threshold": 50, "rare": True},

    # Collection creator milestones
    {"id": "collector_1",  "name": "Primeira coleção", "icon": "folder-plus",
     "desc": "Criou a primeira coleção.", "kind": "collections", "threshold": 1},
    {"id": "collector_5",  "name": "Organizador(a)", "icon": "folder-heart",
     "desc": "Criou 5 coleções.", "kind": "collections", "threshold": 5},

    # Follower milestones (readers of the profile)
    {"id": "follower_10",  "name": "Comunidade", "icon": "users",
     "desc": "10 pessoas te seguem.", "kind": "followers", "threshold": 10},
    {"id": "follower_100", "name": "Influente", "icon": "megaphone",
     "desc": "100 pessoas te seguem.", "kind": "followers", "threshold": 100, "rare": True},

    # Reading list milestones
    {"id": "book_lover",   "name": "Amante de livros", "icon": "heart-book",
     "desc": "Marcou 20 livros como 'Já li'.", "kind": "read_books", "threshold": 20, "rare": True},

    # Secret / streak badges (kind='secret' — no external counter; unlocked
    # by internal logic in award_new_badges).
    {"id": "streak_hunter", "name": "Colecionador de Conquistas", "icon": "trophy",
     "desc": "Desbloqueou 3 conquistas em 7 dias. Um caçador de conquistas!",
     "kind": "secret", "rare": True},
]

# How many badges the user must unlock within the window to earn the streak badge.
STREAK_THRESHOLD = 3
STREAK_WINDOW_DAYS = 7

BADGE_BY_ID = {b["id"]: b for b in BADGES}


# ---------------------------------------------------------------------------
# Metric fetchers — every one is 1 Firestore query at most.
# ---------------------------------------------------------------------------
def _count_posts(uid: str) -> int:
    q = fs.collection(POSTS_COL).where(
        filter=firestore.FieldFilter("author_uid", "==", uid)
    ).where(
        filter=firestore.FieldFilter("kind", "==", "publication")
    ).limit(500)
    return sum(1 for _ in q.stream())


def _count_saves(uid: str) -> int:
    q = fs.collection(FAV_COL).where(
        filter=firestore.FieldFilter("uid", "==", uid)
    ).limit(500)
    return sum(1 for _ in q.stream())


def _count_collections(uid: str) -> int:
    q = fs.collection(COL_COL).where(
        filter=firestore.FieldFilter("uid", "==", uid)
    ).limit(200)
    return sum(1 for _ in q.stream())


def _count_followers(uid: str) -> int:
    """Prefer denormalised counter if present."""
    usnap = fs.collection(USERS_COL).document(uid).get()
    if usnap.exists:
        val = (usnap.to_dict() or {}).get("follower_count")
        if isinstance(val, int):
            return val
    q = fs.collection(FOLLOWS_COL).where(
        filter=firestore.FieldFilter("target_uid", "==", uid)
    ).limit(500)
    return sum(1 for _ in q.stream())


def _count_read_books(uid: str) -> int:
    q = fs.collection(LISTS_COL).where(
        filter=firestore.FieldFilter("uid", "==", uid)
    ).where(
        filter=firestore.FieldFilter("list", "==", "read")
    ).limit(500)
    return sum(1 for _ in q.stream())


def invalidate_badge_counts_cache(uid: str) -> None:
    """Wipe the `/badges/me` counts cache for `uid`. Callers should invoke
    this after any write that changes one of the tracked counts (new post,
    save, collection, follow, or read-book mark). Best-effort — a failure
    only means the cache lives another 5 min, not that the write breaks.
    """
    try:
        fs.collection(USERS_COL).document(uid).set(
            {"_badge_counts_cache": firestore.DELETE_FIELD},
            merge=True,
        )
    except Exception as e:
        logger.warning("badge cache invalidate failed for %s: %s", uid, e)


METRIC_FETCHERS = {
    "posts":       _count_posts,
    "saves":       _count_saves,
    "collections": _count_collections,
    "followers":   _count_followers,
    "read_books":  _count_read_books,
}


def _compute_unlocked(uid: str, user_doc: dict) -> list[str]:
    """Return list of unlocked badge ids for uid. `user_doc` is used for the
    'auto' badges (verified / curator).

    IMPORTANT: Firestore stores `verified` and `curator` (raw). The `is_*`
    variants are only present when a doc is serialised via _serialize_user.
    Here we read the raw fields via `_is_verified` (which accepts bool | "true"
    | "false" gracefully).
    """
    unlocked: list[str] = []
    if _is_verified(user_doc.get("verified")):
        unlocked.append("verified")
    if _is_verified(user_doc.get("curator")):
        unlocked.append("curator")

    # Group thresholded badges by kind so we do 1 count() per metric
    kinds_needed = {b["kind"] for b in BADGES if b.get("kind") in METRIC_FETCHERS}
    counts: dict[str, int] = {}
    for kind in kinds_needed:
        try:
            counts[kind] = METRIC_FETCHERS[kind](uid)
        except Exception as e:
            logger.warning("badge count failed for kind=%s uid=%s: %s", kind, uid, e)
            counts[kind] = 0

    for b in BADGES:
        kind = b.get("kind")
        if kind in METRIC_FETCHERS:
            if counts.get(kind, 0) >= int(b.get("threshold") or 0):
                unlocked.append(b["id"])
    return unlocked


def award_new_badges(uid: str) -> list[str]:
    """Compute currently unlocked badges and compare with the previously
    persisted `badges_unlocked` snapshot on the user doc. For every newly
    unlocked badge, fire a `create_badge_unlocked_notification` (in-app + push).

    Also tracks a rolling window of unlock timestamps and awards the secret
    `streak_hunter` badge if the user unlocks STREAK_THRESHOLD badges within
    STREAK_WINDOW_DAYS.

    Returns the list of newly-awarded badge ids. Safe to call opportunistically
    from any handler (posts create, favorites add, follows create, etc.) — it
    is idempotent thanks to the deterministic notification id.

    Also invalidates the `_badge_counts_cache` on the user doc, so the next
    /badges/me call recomputes counts from the source-of-truth queries. This
    is the wiring recommended in the roadmap: cache invalidation is triggered
    directly at every write site that already fires `award_new_badges`
    (posts publish, favorite add, collection create, follow, mark-as-read).
    Best-effort — invalidation failure never breaks the caller.
    """
    invalidate_badge_counts_cache(uid)
    try:
        u_snap = fs.collection(USERS_COL).document(uid).get()
        if not u_snap.exists:
            return []
        user_doc = u_snap.to_dict() or {}
        unlocked = _compute_unlocked(uid, user_doc)
        previous = set(user_doc.get("badges_unlocked") or [])

        # Merge streak_hunter if it was already awarded historically (secret badges
        # don't come from _compute_unlocked; they must be re-emitted from prev).
        for secret_id in ("streak_hunter",):
            if secret_id in previous and secret_id not in unlocked:
                unlocked.append(secret_id)

        newly = [b for b in unlocked if b not in previous]

        # Update rolling window of unlock timestamps (only genuine badge unlocks
        # count — exclude the streak badge itself to prevent self-triggering).
        now_iso = datetime.now(timezone.utc).isoformat()
        window_start = datetime.now(timezone.utc) - timedelta(days=STREAK_WINDOW_DAYS)
        raw_history = list(user_doc.get("badge_unlock_history") or [])
        # Keep only entries within the window.
        pruned_history = []
        for entry in raw_history:
            try:
                ts_str = entry.get("ts")
                if not ts_str:
                    continue
                ts = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
                if ts >= window_start:
                    pruned_history.append(entry)
            except Exception:
                continue

        # Add newly-unlocked non-secret badges to the history.
        for bid in newly:
            b = BADGE_BY_ID.get(bid)
            if b and b.get("kind") != "secret":
                pruned_history.append({"badge_id": bid, "ts": now_iso})

        # Streak trigger: threshold reached AND streak_hunter not yet unlocked.
        if (
            len(pruned_history) >= STREAK_THRESHOLD
            and "streak_hunter" not in previous
            and "streak_hunter" not in unlocked
        ):
            unlocked.append("streak_hunter")
            newly.append("streak_hunter")

        # Persist the merged state (unlocked list + rolling window).
        update: dict = {"badge_unlock_history": pruned_history}
        if set(unlocked) != previous:
            update["badges_unlocked"] = unlocked
        fs.collection(USERS_COL).document(uid).set(update, merge=True)

        if newly:
            # Import here to avoid circular imports
            from notifications import create_badge_unlocked_notification
            for bid in newly:
                b = BADGE_BY_ID.get(bid)
                if b:
                    create_badge_unlocked_notification(uid, bid, b.get("name") or bid)
        return newly
    except Exception as e:
        logger.warning("award_new_badges(%s) failed: %s", uid, e)
        return []


class DisplayIn(BaseModel):
    # Empty string / null clears the selection. Non-empty must be a valid id.
    # `mode` controls behavior:
    #   - "toggle" (default): add if not present, remove if present.
    #     Enforces max 2 displayed at a time — FIFO drop of the oldest.
    #   - "clear": clears all displayed badges (badge_id ignored).
    #   - "set": replaces the whole displayed list (badge_id ignored; use `badge_ids`).
    badge_id: Optional[str] = Field(default=None, max_length=64)
    badge_ids: Optional[List[str]] = Field(default=None, max_length=2)
    mode: Optional[str] = Field(default="toggle", pattern="^(toggle|clear|set)$")


MAX_DISPLAYED_BADGES = 2


@badges_router.get("/badges/catalog")
async def catalog():
    """Public — full badge catalog. Static, cacheable client-side."""
    return {"results": BADGES}


@badges_router.get("/badges/me")
async def my_badges(user: dict = Depends(require_firebase_user)):
    """Auth — returns unlocked badge ids + currently displayed selection
    + progress counts so the UI can show 'X / Y' next to locked badges.

    Perf: os 5 counts (posts, saves, collections, followers, read books)
    são cacheados no doc do próprio user por 5 min. A Home invoca este
    endpoint em toda navegação — sem cache, um usuário com 500 posts
    gerava 500 reads a cada chamada. Cache reduz para ~1 read.
    """
    uid = user["uid"]
    u_snap = fs.collection(USERS_COL).document(uid).get()
    if not u_snap.exists:
        raise HTTPException(status_code=404, detail="user_not_found")
    user_doc = u_snap.to_dict() or {}
    unlocked = _compute_unlocked(uid, user_doc)

    # Try the cached counts first (TTL 5 min).
    import time
    cache = user_doc.get("_badge_counts_cache") or {}
    cache_ts = cache.get("ts") or 0
    fresh = (time.time() - cache_ts) < 300
    if fresh and isinstance(cache.get("data"), dict):
        counts = dict(cache["data"])
    else:
        counts = {}
        for kind in {b["kind"] for b in BADGES if b.get("kind") in METRIC_FETCHERS}:
            try:
                counts[kind] = METRIC_FETCHERS[kind](uid)
            except Exception:
                counts[kind] = 0
        # Write back best-effort — a failure here only means the next call
        # re-computes, not that the response fails.
        try:
            fs.collection(USERS_COL).document(uid).set(
                {"_badge_counts_cache": {"data": counts, "ts": time.time()}},
                merge=True,
            )
        except Exception as e:
            logger.warning("failed to cache badge counts for %s: %s", uid, e)

    # Verified/curator flags are cheap boolean reads — no caching needed.
    counts["verified"]   = 1 if _is_verified(user_doc.get("verified")) else 0
    counts["curator"]    = 1 if _is_verified(user_doc.get("curator")) else 0

    # Persist snapshot so other users can see the count in _serialize_user.
    try:
        fs.collection(USERS_COL).document(uid).set(
            {"badges_unlocked": unlocked}, merge=True,
        )
    except Exception as e:
        logger.warning("failed to persist badges_unlocked for %s: %s", uid, e)

    displayed_list = _get_displayed_list(user_doc)
    return {
        "unlocked": unlocked,
        # New multi-badge field (up to 2). Ordered oldest → newest for the UI.
        "displayed_badges": displayed_list,
        # BC mirror — kept so older clients keep working. First badge only.
        "displayed": displayed_list[0] if displayed_list else None,
        "counts": counts,
    }


def _get_displayed_list(user_doc: dict) -> List[str]:
    """Return the caller's displayed badges as a list of ≤2. Handles the
    legacy singular `displayed_badge` field transparently."""
    lst = user_doc.get("displayed_badges")
    if isinstance(lst, list) and lst:
        # Dedupe + cap while preserving order
        seen: set = set()
        out: List[str] = []
        for b in lst:
            if isinstance(b, str) and b and b not in seen:
                seen.add(b)
                out.append(b)
            if len(out) >= MAX_DISPLAYED_BADGES:
                break
        return out
    legacy = user_doc.get("displayed_badge")
    return [legacy] if isinstance(legacy, str) and legacy else []


def _persist_displayed_list(uid: str, displayed: List[str]) -> None:
    """Write back both the canonical list AND the legacy singular field so
    old readers (e.g. cached serializers, third-party) don't regress."""
    payload = {
        "displayed_badges": displayed,
        # Legacy mirror — always the first badge in the list, or None.
        "displayed_badge": displayed[0] if displayed else None,
    }
    fs.collection(USERS_COL).document(uid).set(payload, merge=True)


@badges_router.post("/badges/display")
async def set_displayed(body: DisplayIn, user: dict = Depends(require_firebase_user)):
    """Auth — pick up to 2 badges to display next to my name.

    Modes:
      • "toggle" (default): flip the given `badge_id` in the displayed list.
        Enforces a hard cap of MAX_DISPLAYED_BADGES (FIFO drop of the oldest
        when adding a 3rd).
      • "clear": empty the displayed list.
      • "set": replace with `badge_ids` (validated + deduped + capped).
    """
    uid = user["uid"]
    u_snap = fs.collection(USERS_COL).document(uid).get()
    user_doc = u_snap.to_dict() if u_snap.exists else {}
    unlocked = _compute_unlocked(uid, user_doc)
    unlocked_set = set(unlocked)

    current = _get_displayed_list(user_doc)
    mode = body.mode or "toggle"

    if mode == "clear":
        _persist_displayed_list(uid, [])
        return {"displayed_badges": [], "displayed": None}

    if mode == "set":
        ids = body.badge_ids or []
        # Validate: must be known + unlocked; dedupe + cap.
        seen: set = set()
        cleaned: List[str] = []
        for b in ids:
            if not isinstance(b, str) or not b:
                continue
            if b not in BADGE_BY_ID:
                raise HTTPException(status_code=400, detail="unknown_badge")
            if b not in unlocked_set:
                raise HTTPException(status_code=403, detail="badge_locked")
            if b in seen:
                continue
            seen.add(b)
            cleaned.append(b)
            if len(cleaned) >= MAX_DISPLAYED_BADGES:
                break
        _persist_displayed_list(uid, cleaned)
        return {"displayed_badges": cleaned, "displayed": cleaned[0] if cleaned else None}

    # toggle mode --------------------------------------------------------
    bid = (body.badge_id or "").strip()
    if not bid:
        # Empty toggle = clear (matches the pre-multi-badge behavior).
        _persist_displayed_list(uid, [])
        return {"displayed_badges": [], "displayed": None}
    if bid not in BADGE_BY_ID:
        raise HTTPException(status_code=400, detail="unknown_badge")
    if bid not in unlocked_set:
        raise HTTPException(status_code=403, detail="badge_locked")

    if bid in current:
        # Toggle OFF — remove.
        new_list = [b for b in current if b != bid]
    else:
        # Toggle ON — append. If at cap, drop the oldest (FIFO).
        new_list = list(current) + [bid]
        if len(new_list) > MAX_DISPLAYED_BADGES:
            new_list = new_list[-MAX_DISPLAYED_BADGES:]

    _persist_displayed_list(uid, new_list)
    return {"displayed_badges": new_list, "displayed": new_list[0] if new_list else None}


@badges_router.get("/users/{username}/badges")
async def public_user_badges(username: str):
    """Public — list of unlocked badges for a user + their displayed ones."""
    if not is_valid_username(username)[0]:
        raise HTTPException(status_code=400, detail="invalid_username")
    key = normalize_username(username)

    uid = None
    r_snap = fs.collection(USERNAMES_COL).document(key).get()
    if r_snap.exists:
        uid = r_snap.get("uid")
    if uid is None:
        q = fs.collection(USERS_COL).where(
            filter=firestore.FieldFilter("username", "==", key)
        ).limit(1)
        for snap in q.stream():
            uid = snap.id
            break
    if uid is None:
        raise HTTPException(status_code=404, detail="not_found")

    u_snap = fs.collection(USERS_COL).document(uid).get()
    if not u_snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    user_doc = u_snap.to_dict() or {}
    unlocked = _compute_unlocked(uid, user_doc)
    displayed_list = _get_displayed_list(user_doc)
    return {
        "unlocked": unlocked,
        "displayed_badges": displayed_list,
        # BC mirror
        "displayed": displayed_list[0] if displayed_list else None,
    }


__all__ = ["badges_router", "BADGES", "BADGE_BY_ID", "award_new_badges", "invalidate_badge_counts_cache"]
