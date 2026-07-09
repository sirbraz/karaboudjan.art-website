"""
Firebase Auth + user profile endpoints for Karaboudjan.art.

Uses the pre-existing Firestore collection **Users** (capital U) that is also
consumed by the mobile app. Field names match the app's schema:

    Users/{uid} = {
        uid:       str,
        username:  str,
        name:      str,     # display name shown next to @handle
        email:     str,
        image:     str,     # profile photo URL (Firebase Storage)
        cover:     str,     # (optional) banner image URL
        userbio:   str,
        verified:  str,     # "true" -> curated / official badge; anything else -> no badge
    }

For atomic username uniqueness we still keep a tiny `usernames/{username_lower}`
reservation collection, since Firestore transactions can only touch known
document IDs.

Endpoints (mounted under /api by parent router):
  GET  /auth/username-available?u=<username>
  POST /auth/init-profile
  POST /auth/claim-username
  GET  /users/me
  PATCH /users/me
  GET  /users/{username}
  GET  /users/search?q=&limit=
"""
from __future__ import annotations

import os
import re
import logging
from datetime import datetime, timezone
from typing import Optional

import firebase_admin
from firebase_admin import credentials, firestore, auth as fb_auth
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel, Field, field_validator
from google.cloud.firestore_v1.transaction import Transaction

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Firebase Admin init (singleton)
# ---------------------------------------------------------------------------
_FB_CREDS_PATH = os.environ.get(
    "FIREBASE_ADMIN_CREDENTIALS",
    "/app/backend/secrets/firebase-admin.json",
)
if not firebase_admin._apps:
    try:
        firebase_admin.initialize_app(credentials.Certificate(_FB_CREDS_PATH))
        logger.info("Firebase Admin initialised with %s", _FB_CREDS_PATH)
    except Exception as e:  # pragma: no cover
        logger.exception("Firebase Admin init failed: %s", e)
        raise

fs = firestore.client()

USERS_COL = "Users"          # NB: capital U (existing collection)
USERNAMES_COL = "usernames"  # doc_id = username_lower; { uid, created_at }

# ---------------------------------------------------------------------------
# Username validation
# ---------------------------------------------------------------------------
USERNAME_RE = re.compile(r"^[A-Za-z0-9._]{3,20}$")
USERNAME_RESERVED = {
    "admin", "administrator", "root", "system", "karaboudjan", "support",
    "help", "login", "signup", "register", "logout", "settings", "profile",
    "user", "users", "api", "www", "mail", "email", "search", "about",
    "library", "projects", "contact", "home", "feed", "verify", "reset",
    "auth", "moderator", "mod", "null", "undefined", "anonymous",
}


def normalize_username(u: str) -> str:
    return (u or "").strip().lower()


def is_valid_username(u: str) -> tuple[bool, str]:
    if not u:
        return False, "empty"
    u = u.strip()
    if len(u) < 3:
        return False, "too_short"
    if len(u) > 20:
        return False, "too_long"
    if not USERNAME_RE.match(u):
        return False, "invalid_chars"
    if u.startswith(".") or u.startswith("_") or u.endswith(".") or u.endswith("_"):
        return False, "bad_boundary"
    if ".." in u or "__" in u or "._" in u or "_." in u:
        return False, "consecutive_punct"
    if normalize_username(u) in USERNAME_RESERVED:
        return False, "reserved"
    return True, "ok"


def _is_verified(raw) -> bool:
    """Firestore stores `verified` as a string ("true" / "" / "false"). Only
    the exact string "true" counts as an authenticated / curated account."""
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, str):
        return raw.strip().lower() == "true"
    return False


# ---------------------------------------------------------------------------
# Pydantic models
# ---------------------------------------------------------------------------
class ClaimUsernameIn(BaseModel):
    username: str = Field(min_length=3, max_length=20)


class InitProfileIn(BaseModel):
    username: str = Field(min_length=3, max_length=20)
    name: Optional[str] = Field(default=None, max_length=60)


class ProfileUpdateIn(BaseModel):
    name: Optional[str] = Field(default=None, max_length=60)
    userbio: Optional[str] = Field(default=None, max_length=280)
    image: Optional[str] = Field(default=None, max_length=2048)
    cover: Optional[str] = Field(default=None, max_length=2048)
    list_visibility: Optional[dict] = None   # {"read": bool, "reading": bool, "dropped": bool, "want": bool}
    followers_private: Optional[bool] = None

    @field_validator("list_visibility")
    @classmethod
    def _validate_visibility(cls, v):
        if v is None:
            return v
        allowed = {"read", "reading", "dropped", "want"}
        if not isinstance(v, dict) or not set(v.keys()).issubset(allowed):
            raise ValueError("list_visibility must be subset of read/reading/dropped/want")
        for k, val in v.items():
            if not isinstance(val, bool):
                raise ValueError(f"list_visibility.{k} must be bool")
        return v


# ---------------------------------------------------------------------------
# Auth dependency — verify Firebase ID token from Authorization: Bearer
# ---------------------------------------------------------------------------
_security = HTTPBearer(auto_error=False)


async def require_firebase_user(
    creds: Optional[HTTPAuthorizationCredentials] = Depends(_security),
) -> dict:
    if creds is None or creds.scheme.lower() != "bearer":
        raise HTTPException(status_code=401, detail="Missing bearer token")
    try:
        decoded = fb_auth.verify_id_token(creds.credentials)
    except fb_auth.RevokedIdTokenError:
        raise HTTPException(status_code=401, detail="Token revoked")
    except fb_auth.ExpiredIdTokenError:
        raise HTTPException(status_code=401, detail="Token expired")
    except fb_auth.InvalidIdTokenError as e:
        raise HTTPException(status_code=401, detail=f"Invalid token: {e}")
    except Exception as e:
        logger.warning("verify_id_token failed: %s", e)
        raise HTTPException(status_code=401, detail="Authentication failed")
    return decoded


async def require_verified_user(user: dict = Depends(require_firebase_user)) -> dict:
    if not user.get("email_verified"):
        raise HTTPException(status_code=403, detail="Email not verified")
    return user


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _default_visibility() -> dict:
    # Lists start PUBLIC by default. Users can opt-in to privacy per list
    # via Configurações. This matches the mental model most readers expect
    # (add a book to a shelf and it shows up on your profile immediately).
    return {"read": True, "reading": True, "dropped": True, "want": True}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _serialize_user(uid: str, doc: dict, include_email: bool = False) -> dict:
    return {
        "uid": uid,
        "username": doc.get("username"),
        "name": doc.get("name") or doc.get("username"),
        "userbio": doc.get("userbio", ""),
        "image": doc.get("image"),
        "cover": doc.get("cover"),
        "verified": _is_verified(doc.get("verified")),
        "is_admin": _is_verified(doc.get("admin")),           # optional field
        "is_curator": _is_verified(doc.get("curator")),       # optional field
        "curator_areas": doc.get("curator_areas") or [],       # e.g. ["books","films","series"]
        "list_visibility": doc.get("list_visibility") or _default_visibility(),
        "follower_count": doc.get("follower_count", 0),
        "following_count": doc.get("following_count", 0),
        "followers_private": bool(doc.get("followers_private") or False),
        "posts_streak_weeks": int(doc.get("posts_streak_weeks") or 0),
        "posts_streak_best":  int(doc.get("posts_streak_best")  or 0),
        "access_streak_current": int(doc.get("access_streak_current") or 0),
        "access_streak_longest": int(doc.get("access_streak_longest") or 0),
        "author_vote_score": int(doc.get("author_vote_score") or 0),
        "favorite_score_total": int(doc.get("favorite_score_total") or 0),
        "displayed_badge": doc.get("displayed_badge") or None,
        "displayed_badges": [b for b in (doc.get("displayed_badges") or []) if isinstance(b, str) and b][:2] or (
            [doc["displayed_badge"]] if doc.get("displayed_badge") else []
        ),
        "created_at": doc.get("created_at"),
        **({"email": doc.get("email")} if include_email else {}),
    }


# ---------------------------------------------------------------------------
# Router
# ---------------------------------------------------------------------------
auth_router = APIRouter()


def _username_taken_by_other(key: str, uid: str) -> bool:
    """Fast pre-check: is `key` already used by another user? Looks at both the
    reservation table AND the Users collection (in case existing docs were
    created outside this codepath — mobile app etc.)."""
    reservation = fs.collection(USERNAMES_COL).document(key).get()
    if reservation.exists and reservation.get("uid") != uid:
        return True
    q = (
        fs.collection(USERS_COL)
        .where(filter=firestore.FieldFilter("username", "==", key))
        .limit(1)
    )
    for snap in q.stream():
        if snap.id != uid:
            return True
    return False


@auth_router.get("/auth/username-available")
async def username_available(u: str = Query(..., min_length=1, max_length=32)):
    ok, reason = is_valid_username(u)
    if not ok:
        return {"available": False, "reason": reason, "normalized": normalize_username(u)}
    key = normalize_username(u)
    if _username_taken_by_other(key, uid="__none__"):
        return {"available": False, "reason": "taken", "normalized": key}
    return {"available": True, "reason": "ok", "normalized": key}


def _claim_username_txn(username_lower: str, uid: str, email: str,
                        name_hint: Optional[str]):
    @firestore.transactional
    def _tx(transaction: Transaction):
        uname_ref = fs.collection(USERNAMES_COL).document(username_lower)
        user_ref = fs.collection(USERS_COL).document(uid)

        uname_snap = uname_ref.get(transaction=transaction)
        if uname_snap.exists and uname_snap.get("uid") != uid:
            raise HTTPException(status_code=409, detail="username_taken")

        user_snap = user_ref.get(transaction=transaction)
        existing = user_snap.to_dict() if user_snap.exists else {}

        # If the user doc already has a DIFFERENT username, refuse — usernames
        # are meant to be permanent (per user's spec).
        current_username = (existing.get("username") or "").strip()
        if current_username and current_username.lower() != username_lower:
            raise HTTPException(status_code=409, detail="user_already_has_username")

        payload = dict(existing)  # preserve everything already there
        payload["uid"] = uid
        payload["username"] = username_lower       # canonical storage: lowercase
        payload["email"] = email or existing.get("email", "")
        if name_hint and not existing.get("name"):
            payload["name"] = name_hint
        if "userbio" not in payload:
            payload["userbio"] = existing.get("userbio", "")
        if "image" not in payload:
            payload["image"] = existing.get("image", "")
        if "verified" not in payload:
            payload["verified"] = existing.get("verified", "false")
        if "list_visibility" not in payload or not isinstance(payload.get("list_visibility"), dict):
            payload["list_visibility"] = _default_visibility()
        if not existing.get("created_at"):
            payload["created_at"] = _now_iso()
        payload["updated_at"] = _now_iso()

        transaction.set(uname_ref, {"uid": uid, "created_at": _now_iso()})
        transaction.set(user_ref, payload)   # full write; we merged above
        return payload

    return _tx(fs.transaction())


@auth_router.post("/auth/claim-username")
async def claim_username(body: ClaimUsernameIn, user: dict = Depends(require_firebase_user)):
    ok, reason = is_valid_username(body.username)
    if not ok:
        raise HTTPException(status_code=400, detail=f"invalid_username:{reason}")
    key = normalize_username(body.username)
    payload = _claim_username_txn(key, user["uid"], user.get("email", ""), None)
    return {"ok": True, "username": key, "profile": _serialize_user(user["uid"], payload)}


@auth_router.post("/auth/init-profile")
async def init_profile(body: InitProfileIn, user: dict = Depends(require_firebase_user)):
    """Called by the client immediately after createUserWithEmailAndPassword.
    Idempotent."""
    ok, reason = is_valid_username(body.username)
    if not ok:
        raise HTTPException(status_code=400, detail=f"invalid_username:{reason}")
    key = normalize_username(body.username)
    payload = _claim_username_txn(key, user["uid"], user.get("email", ""), body.name)
    return {"ok": True, "username": key, "profile": _serialize_user(user["uid"], payload)}


@auth_router.get("/users/me")
async def get_me(user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    snap = fs.collection(USERS_COL).document(uid).get()
    if not snap.exists:
        return {
            "uid": uid,
            "email": user.get("email"),
            "email_verified": user.get("email_verified", False),
            "username": None,
            "needs_setup": True,
        }
    return {
        **_serialize_user(uid, snap.to_dict(), include_email=True),
        "email_verified": user.get("email_verified", False),
        "needs_setup": False,
    }


@auth_router.patch("/users/me")
async def update_me(body: ProfileUpdateIn, user: dict = Depends(require_firebase_user)):
    """Update the caller's profile. Does NOT require email verification —
    users need to be able to configure their profile / privacy toggles even
    before they click the verification link (which can be delayed).
    Sensitive changes (email/password) go through Firebase's own re-auth."""
    uid = user["uid"]
    updates: dict = {"updated_at": _now_iso()}
    if body.name is not None:
        updates["name"] = body.name.strip() or ""
    if body.userbio is not None:
        updates["userbio"] = body.userbio.strip()
    if body.image is not None:
        updates["image"] = body.image.strip()
    if body.cover is not None:
        updates["cover"] = body.cover.strip()
    if body.followers_private is not None:
        updates["followers_private"] = bool(body.followers_private)
    if body.list_visibility is not None:
        current = fs.collection(USERS_COL).document(uid).get()
        current_doc = current.to_dict() if current.exists else {}
        current_vis = current_doc.get("list_visibility")
        if not isinstance(current_vis, dict):
            current_vis = _default_visibility()
        current_vis.update(body.list_visibility)
        updates["list_visibility"] = current_vis
    fs.collection(USERS_COL).document(uid).set(updates, merge=True)
    snap = fs.collection(USERS_COL).document(uid).get()
    return _serialize_user(uid, snap.to_dict(), include_email=True)


@auth_router.get("/users/search")
async def search_users(
    request: Request,
    q: str = Query(..., min_length=1, max_length=32),
    limit: int = Query(10, ge=1, le=25),
):
    """Prefix search on username. Existing Users have usernames stored in mixed
    case; we do a case-insensitive prefix match by ranging on username.
    Filters out any user who's in a block relationship with the caller."""
    key = normalize_username(q)
    if not key:
        return {"results": []}
    end = key + "\uf8ff"
    query_ = (
        fs.collection(USERS_COL)
        .where(filter=firestore.FieldFilter("username", ">=", key))
        .where(filter=firestore.FieldFilter("username", "<=", end))
        .limit(limit * 2 + 5)  # over-fetch to compensate for filtered rows
    )
    viewer = _viewer_from_request(request)
    hidden: set = set()
    if viewer:
        try:
            from blocks import list_blocked_uids, list_blocking_me_uids
            hidden = list_blocked_uids(viewer) | list_blocking_me_uids(viewer)
        except Exception:
            hidden = set()

    out = []
    for snap in query_.stream():
        if snap.id in hidden:
            continue
        d = snap.to_dict()
        out.append({
            "uid": snap.id,
            "username": d.get("username"),
            "name": d.get("name") or d.get("username"),
            "image": d.get("image"),
            "verified": _is_verified(d.get("verified")),
        })
        if len(out) >= limit:
            break
    return {"results": out}
async def require_admin(user: dict = Depends(require_firebase_user)) -> dict:
    snap = fs.collection(USERS_COL).document(user["uid"]).get()
    if not snap.exists or not _is_verified(snap.to_dict().get("admin")):
        raise HTTPException(status_code=403, detail="admin_only")
    return user


async def require_active_user(user: dict = Depends(require_firebase_user)) -> dict:
    """Blocks banned or currently-suspended users from mutating actions.
    Read endpoints keep using `require_firebase_user` so a suspended user
    can still see WHY they're blocked (profile + strikes).
    """
    snap = fs.collection(USERS_COL).document(user["uid"]).get()
    if not snap.exists:
        return user
    profile = snap.to_dict() or {}
    if profile.get("banned"):
        # Bans são permanentes por padrão; devolvemos um motivo curto quando
        # existe no doc pra o frontend mostrar um aviso útil em vez de "banned".
        raise HTTPException(
            status_code=403,
            detail={
                "reason": "banned",
                "message": profile.get("ban_reason") or "Sua conta foi permanentemente banida por violação das nossas diretrizes.",
            },
        )
    suspended_until = profile.get("suspended_until")
    if suspended_until:
        try:
            from datetime import datetime as _dt, timezone as _tz
            until = _dt.fromisoformat(suspended_until.replace("Z", "+00:00"))
            now = _dt.now(_tz.utc)
            if until > now:
                remaining = until - now
                # Human-friendly remaining time — days when ≥1, else hours.
                days = remaining.days
                hours = remaining.seconds // 3600
                mins = (remaining.seconds % 3600) // 60
                if days > 0:
                    remain_label = f"{days} dia{'s' if days != 1 else ''}" + (f" e {hours}h" if hours else "")
                elif hours > 0:
                    remain_label = f"{hours}h{mins:02d}min"
                else:
                    remain_label = f"{mins} minuto{'s' if mins != 1 else ''}"
                reason = profile.get("suspension_reason") or "Violação das diretrizes de conduta."
                raise HTTPException(
                    status_code=403,
                    detail={
                        "reason": "suspended",
                        "message": f"Sua conta está suspensa por {remain_label} restantes. Motivo: {reason}",
                        "suspended_until": suspended_until,
                        "remaining_label": remain_label,
                        "suspension_reason": reason,
                    },
                )
        except HTTPException:
            raise
        except Exception:
            # If the stored value is malformed, fail OPEN — don't lock a
            # user out of the platform because of a formatting bug.
            pass
    # Email verification gate: comment, save, publish, and streak mark all
    # require a verified email. Read endpoints stay open so users can still
    # browse while they verify.
    if not user.get("email_verified"):
        raise HTTPException(
            status_code=403,
            detail={
                "reason": "email_not_verified",
                "message": "Verifique seu email para continuar. Enviamos um link de confirmação para "
                          + (user.get("email") or "seu email") + ".",
                "email": user.get("email"),
            },
        )
    return user


class CuratorPatchIn(BaseModel):
    curator: bool
    areas: Optional[list[str]] = None


@auth_router.get("/admin/users")
async def admin_list_users(
    q: Optional[str] = Query(None, min_length=0, max_length=32),
    limit: int = Query(50, ge=1, le=500),
    _: dict = Depends(require_admin),
):
    """List (or search) all Users for the admin panel."""
    if q:
        key = normalize_username(q)
        end = key + "\uf8ff"
        query_ = (
            fs.collection(USERS_COL)
            .where(filter=firestore.FieldFilter("username", ">=", key))
            .where(filter=firestore.FieldFilter("username", "<=", end))
            .limit(limit)
        )
    else:
        query_ = fs.collection(USERS_COL).limit(limit)
    out = []
    for snap in query_.stream():
        d = snap.to_dict()
        out.append({
            "uid": snap.id,
            "username": d.get("username"),
            "name": d.get("name") or d.get("username"),
            "email": d.get("email"),
            "image": d.get("image"),
            "verified": _is_verified(d.get("verified")),
            "is_admin": _is_verified(d.get("admin")),
            "is_curator": _is_verified(d.get("curator")),
            "curator_areas": d.get("curator_areas") or [],
        })
    return {"results": out}


@auth_router.patch("/admin/users/{uid}/curator")
async def admin_set_curator(uid: str, body: CuratorPatchIn, _: dict = Depends(require_admin)):
    """Toggle curator flag + set allowed areas for a user."""
    allowed_areas = {"books", "people"}
    snap = fs.collection(USERS_COL).document(uid).get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="user_not_found")
    areas = [a for a in (body.areas or []) if a in allowed_areas]
    fs.collection(USERS_COL).document(uid).set({
        "curator": "true" if body.curator else "false",
        "curator_areas": areas if body.curator else [],
        "updated_at": _now_iso(),
    }, merge=True)
    return {"ok": True, "uid": uid, "curator": body.curator, "areas": areas}


@auth_router.get("/users/{username}")
async def get_user_profile(username: str, request: Request):
    if not is_valid_username(username)[0]:
        raise HTTPException(status_code=400, detail="invalid_username")
    key = normalize_username(username)

    # 1) Check reservation table (fast path)
    uid: Optional[str] = None
    reservation = fs.collection(USERNAMES_COL).document(key).get()
    if reservation.exists:
        uid = reservation.get("uid")

    # 2) Fallback: find by username field (for accounts created by the mobile
    #    app which never went through our reservation flow)
    if uid is None:
        q = (
            fs.collection(USERS_COL)
            .where(filter=firestore.FieldFilter("username", "==", key))
            .limit(1)
        )
        for snap in q.stream():
            uid = snap.id
            break

    if uid is None:
        raise HTTPException(status_code=404, detail="not_found")

    user_snap = fs.collection(USERS_COL).document(uid).get()
    if not user_snap.exists:
        raise HTTPException(status_code=404, detail="not_found")

    # Block semantics:
    #   - If the VIEWER is blocked by the target user → profile is invisible (404)
    #   - If the TARGET is blocked by the viewer → viewer still sees the profile
    #     shell (so they can unblock), but the frontend hides posts/comments.
    # This matches Instagram/Twitter behavior and what the user explicitly asked for.
    viewer = _viewer_from_request(request)
    if viewer and viewer != uid:
        try:
            from blocks import has_blocked
            # Is target blocking viewer? → 404 (viewer is the blocked one)
            if has_blocked(uid, viewer):
                raise HTTPException(status_code=404, detail="not_found")
        except HTTPException:
            raise
        except Exception:
            pass

    # Heal follower/following counter drift by recomputing from the follows
    # collection. Cheap for typical accounts (<500 follows). If drift found,
    # write it back so the next read is even cheaper. Rate-limited by a
    # 60-second per-process TTL cache so popular profiles don't rescan on
    # every anon page-view.
    user_data = user_snap.to_dict() or {}
    _try_heal_follow_counts(uid, user_data)

    # Block-aware counter adjustment. If viewer and target have a block
    # relation (either direction), any mutual follow shouldn't contribute
    # to the visible counters — matches user spec "nem contabilizam".
    is_blocked_by_me = False
    if viewer and viewer != uid:
        try:
            from blocks import has_blocked
            i_blocked_them = has_blocked(viewer, uid)
            they_blocked_me = has_blocked(uid, viewer)
            is_blocked_by_me = i_blocked_them
            if i_blocked_them or they_blocked_me:
                from follows import FOLLOWS_COL, _follow_id
                # Subtract the two possible follow docs if they exist.
                fid_v_t = _follow_id(viewer, uid)
                fid_t_v = _follow_id(uid, viewer)
                if fs.collection(FOLLOWS_COL).document(fid_v_t).get().exists:
                    user_data["follower_count"] = max(0, int(user_data.get("follower_count") or 0) - 1)
                if fs.collection(FOLLOWS_COL).document(fid_t_v).get().exists:
                    user_data["following_count"] = max(0, int(user_data.get("following_count") or 0) - 1)
        except Exception:
            pass

    serialized = _serialize_user(uid, user_data, include_email=False)
    serialized["is_blocked_by_me"] = is_blocked_by_me
    return serialized


_HEAL_CACHE: dict[str, float] = {}
_HEAL_TTL_SECONDS = 60


def _try_heal_follow_counts(uid: str, user_data: dict):
    import time
    now_ts = time.time()
    last = _HEAL_CACHE.get(uid, 0)
    if now_ts - last < _HEAL_TTL_SECONDS:
        return
    _HEAL_CACHE[uid] = now_ts
    try:
        from follows import FOLLOWS_COL
        real_followers = sum(1 for _ in fs.collection(FOLLOWS_COL).where(
            filter=firestore.FieldFilter("followee_uid", "==", uid)
        ).stream())
        real_following = sum(1 for _ in fs.collection(FOLLOWS_COL).where(
            filter=firestore.FieldFilter("follower_uid", "==", uid)
        ).stream())
        stored_flw = int(user_data.get("follower_count") or 0)
        stored_fwg = int(user_data.get("following_count") or 0)
        if stored_flw != real_followers or stored_fwg != real_following:
            fs.collection(USERS_COL).document(uid).set({
                "follower_count": real_followers,
                "following_count": real_following,
            }, merge=True)
            user_data["follower_count"] = real_followers
            user_data["following_count"] = real_following
    except Exception:
        pass  # Non-fatal; keep stored counters


def _viewer_from_request(request: Request) -> Optional[str]:
    """Best-effort: pull the caller's uid from the Bearer token if present.
    Returns None on any failure (anonymous)."""
    auth_hdr = request.headers.get("authorization") or request.headers.get("Authorization") or ""
    if not auth_hdr.lower().startswith("bearer "):
        return None
    token = auth_hdr.split(" ", 1)[1]
    try:
        from firebase_admin import auth as fb_auth
        decoded = fb_auth.verify_id_token(token)
        return decoded.get("uid")
    except Exception:
        return None



__all__ = ["auth_router", "require_firebase_user", "require_verified_user", "require_admin", "fs"]
