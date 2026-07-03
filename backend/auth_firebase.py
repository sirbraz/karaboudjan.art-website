"""
Firebase Auth + user profile endpoints for Karaboudjan.art.

Endpoints (all mounted under /api by the parent router):
  GET  /auth/username-available?u=<username>   -> {available: bool, normalized: str}
  POST /auth/claim-username                    -> reserves username for the caller's uid
  POST /auth/init-profile                      -> creates users/{uid} doc after signup (idempotent)
  GET  /users/me                               -> logged-in profile
  PATCH /users/me                              -> update display_name, bio, list_visibility
  GET  /users/{username}                       -> public profile (respects list_visibility)
  GET  /users/search?q=<partial>&limit=<n>     -> username search (prefix match)

Auth model:
  Firebase ID token in `Authorization: Bearer <token>`.
  Verified server-side via firebase_admin.auth.verify_id_token().
  Client must also have verified their email (except for the /init-profile call
  which allows unverified users so we can seed the doc immediately after signup).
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
        _cred = credentials.Certificate(_FB_CREDS_PATH)
        firebase_admin.initialize_app(_cred)
        logger.info("Firebase Admin initialised with %s", _FB_CREDS_PATH)
    except Exception as e:  # pragma: no cover
        logger.exception("Firebase Admin init failed: %s", e)
        raise

fs = firestore.client()

USERS_COL = "users"
USERNAMES_COL = "usernames"       # doc_id = username_lower; { uid, created_at }
FOLLOWERS_COL = "followers"       # (future) doc_id = "{follower_uid}_{followee_uid}"
READING_LISTS_COL = "reading_lists"  # (future)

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


# ---------------------------------------------------------------------------
# Pydantic models
# ---------------------------------------------------------------------------
class ClaimUsernameIn(BaseModel):
    username: str = Field(min_length=3, max_length=20)


class InitProfileIn(BaseModel):
    username: str = Field(min_length=3, max_length=20)
    display_name: Optional[str] = Field(default=None, max_length=60)


class ProfileUpdateIn(BaseModel):
    display_name: Optional[str] = Field(default=None, max_length=60)
    bio: Optional[str] = Field(default=None, max_length=280)
    list_visibility: Optional[dict] = None   # {"read": bool, "reading": bool, "dropped": bool, "want": bool}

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


async def require_verified_user(
    user: dict = Depends(require_firebase_user),
) -> dict:
    if not user.get("email_verified"):
        raise HTTPException(status_code=403, detail="Email not verified")
    return user


# ---------------------------------------------------------------------------
# Firestore helpers
# ---------------------------------------------------------------------------
def _default_visibility() -> dict:
    return {"read": False, "reading": False, "dropped": False, "want": False}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _serialize_user(uid: str, doc: dict, include_email: bool = False) -> dict:
    return {
        "uid": uid,
        "username": doc.get("username"),
        "display_name": doc.get("display_name") or doc.get("username"),
        "bio": doc.get("bio", ""),
        "photo_url": doc.get("photo_url"),
        "list_visibility": doc.get("list_visibility", _default_visibility()),
        "follower_count": doc.get("follower_count", 0),
        "following_count": doc.get("following_count", 0),
        "created_at": doc.get("created_at"),
        **({"email": doc.get("email"), "email_verified": doc.get("email_verified", False)}
           if include_email else {}),
    }


# ---------------------------------------------------------------------------
# Router
# ---------------------------------------------------------------------------
auth_router = APIRouter()


@auth_router.get("/auth/username-available")
async def username_available(u: str = Query(..., min_length=1, max_length=32)):
    ok, reason = is_valid_username(u)
    if not ok:
        return {"available": False, "reason": reason, "normalized": normalize_username(u)}
    key = normalize_username(u)
    snap = fs.collection(USERNAMES_COL).document(key).get()
    return {
        "available": not snap.exists,
        "reason": "ok" if not snap.exists else "taken",
        "normalized": key,
    }


def _claim_username_txn(username_lower: str, uid: str, email: str, display_name: Optional[str]):
    @firestore.transactional
    def _tx(transaction: Transaction):
        uname_ref = fs.collection(USERNAMES_COL).document(username_lower)
        user_ref = fs.collection(USERS_COL).document(uid)

        uname_snap = uname_ref.get(transaction=transaction)
        if uname_snap.exists and uname_snap.get("uid") != uid:
            raise HTTPException(status_code=409, detail="username_taken")

        user_snap = user_ref.get(transaction=transaction)
        if user_snap.exists and user_snap.get("username") and user_snap.get("username_lower") != username_lower:
            # user already has a username → cannot claim a different one this way
            raise HTTPException(status_code=409, detail="user_already_has_username")

        payload = {
            "username": username_lower,        # keep display as lowercase-normalized
            "username_lower": username_lower,
            "email": email,
            "display_name": display_name or username_lower,
            "list_visibility": user_snap.get("list_visibility") if user_snap.exists and user_snap.get("list_visibility") else _default_visibility(),
            "follower_count": user_snap.get("follower_count") if user_snap.exists and user_snap.get("follower_count") else 0,
            "following_count": user_snap.get("following_count") if user_snap.exists and user_snap.get("following_count") else 0,
            "updated_at": _now_iso(),
        }
        if not user_snap.exists:
            payload["created_at"] = _now_iso()

        transaction.set(uname_ref, {"uid": uid, "created_at": _now_iso()})
        transaction.set(user_ref, payload, merge=True)
        return payload

    return _tx(fs.transaction())


@auth_router.post("/auth/claim-username")
async def claim_username(body: ClaimUsernameIn, user: dict = Depends(require_firebase_user)):
    ok, reason = is_valid_username(body.username)
    if not ok:
        raise HTTPException(status_code=400, detail=f"invalid_username:{reason}")
    key = normalize_username(body.username)
    payload = _claim_username_txn(key, user["uid"], user.get("email", ""), None)
    return {"ok": True, "username": key, "profile": payload}


@auth_router.post("/auth/init-profile")
async def init_profile(body: InitProfileIn, user: dict = Depends(require_firebase_user)):
    """Called by the client immediately after createUserWithEmailAndPassword.
    Idempotent: safe to call multiple times."""
    ok, reason = is_valid_username(body.username)
    if not ok:
        raise HTTPException(status_code=400, detail=f"invalid_username:{reason}")
    key = normalize_username(body.username)
    payload = _claim_username_txn(key, user["uid"], user.get("email", ""), body.display_name)
    return {"ok": True, "username": key, "profile": payload}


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
    doc = snap.to_dict()
    return {
        **_serialize_user(uid, doc, include_email=True),
        "email_verified": user.get("email_verified", False),
        "needs_setup": False,
    }


@auth_router.patch("/users/me")
async def update_me(
    body: ProfileUpdateIn,
    user: dict = Depends(require_verified_user),
):
    uid = user["uid"]
    updates: dict = {"updated_at": _now_iso()}
    if body.display_name is not None:
        updates["display_name"] = body.display_name.strip() or None
    if body.bio is not None:
        updates["bio"] = body.bio.strip()
    if body.list_visibility is not None:
        # merge with existing visibility instead of overwriting keys not sent
        current_snap = fs.collection(USERS_COL).document(uid).get()
        current_vis = (
            current_snap.get("list_visibility") if current_snap.exists and current_snap.get("list_visibility")
            else _default_visibility()
        )
        current_vis.update(body.list_visibility)
        updates["list_visibility"] = current_vis
    fs.collection(USERS_COL).document(uid).set(updates, merge=True)
    snap = fs.collection(USERS_COL).document(uid).get()
    return _serialize_user(uid, snap.to_dict(), include_email=True)


@auth_router.get("/users/search")
async def search_users(
    q: str = Query(..., min_length=1, max_length=32),
    limit: int = Query(10, ge=1, le=25),
):
    """Prefix search on username_lower. Uses Firestore range query on `username_lower`
    field. Fast and free-tier friendly for small prefixes."""
    key = normalize_username(q)
    if not key:
        return {"results": []}
    end = key + "\uf8ff"
    query_ = (
        fs.collection(USERS_COL)
        .where("username_lower", ">=", key)
        .where("username_lower", "<=", end)
        .limit(limit)
    )
    out = []
    for snap in query_.stream():
        d = snap.to_dict()
        out.append({
            "uid": snap.id,
            "username": d.get("username"),
            "display_name": d.get("display_name") or d.get("username"),
            "photo_url": d.get("photo_url"),
        })
    return {"results": out}


@auth_router.get("/users/{username}")
async def get_user_profile(username: str):
    key = normalize_username(username)
    if not is_valid_username(username)[0]:
        raise HTTPException(status_code=400, detail="invalid_username")
    uname_snap = fs.collection(USERNAMES_COL).document(key).get()
    if not uname_snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    uid = uname_snap.get("uid")
    user_snap = fs.collection(USERS_COL).document(uid).get()
    if not user_snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    return _serialize_user(uid, user_snap.to_dict(), include_email=False)


__all__ = ["auth_router", "require_firebase_user", "require_verified_user", "fs"]
