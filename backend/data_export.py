"""
data_export.py — LGPD "direito à portabilidade" endpoints.

The user can request a full export of their own data. We assemble a .zip
containing:
   posts.json         — all publications + recommendations authored by them
   comments.json      — all comments authored by them
   favorites.json     — favorites list
   collections.json   — collections with items
   follows.json       — who they follow and who follows them
   profile.json       — their own user document (redacted)
   covers/            — cover images uploaded by them (raw jpeg files)

Endpoints:
  POST  /me/export            → kicks off the job; returns { job_id, status: "processing" }
  GET   /me/export/{job_id}   → returns job status + download_url when done
  GET   /exports/{token}.zip  → serves the archive (token-based, no auth needed)
"""
from __future__ import annotations
import io
import os
import json
import zipfile
import secrets
import logging
import shutil
import asyncio
from datetime import datetime, timezone, timedelta
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, BackgroundTasks
from fastapi.responses import FileResponse
from firebase_admin import firestore

from auth_firebase import require_firebase_user, fs, USERS_COL

logger = logging.getLogger(__name__)

export_router = APIRouter()

EXPORT_DIR = Path(os.environ.get("USER_UPLOADS_DIR", "/app/backend/.user_uploads")) / "exports"
EXPORT_DIR.mkdir(parents=True, exist_ok=True)
EXPORT_JOBS_COL = "export_jobs"
EXPORT_TTL_HOURS = 48
FRONTEND_URL = os.environ.get("FRONTEND_URL", "https://karaboudjan.art")

POSTS_COL = "curator_posts"
COMMENTS_COL = "comments"
FAVS_COL = "favorites"
COLLECTIONS_COL = "favorite_collections"
FOLLOWS_COL = "follows"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.isoformat()


@export_router.post("/me/export")
async def request_export(background_tasks: BackgroundTasks, user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    # Rate-limit — max 1 pending job per user
    existing = fs.collection(EXPORT_JOBS_COL).where(
        filter=firestore.FieldFilter("uid", "==", uid)
    ).where(
        filter=firestore.FieldFilter("status", "in", ["processing", "queued"])
    ).limit(1)
    for snap in existing.stream():
        d = snap.to_dict() or {}
        # Return the existing job_id so the client can rejoin instead of retrying blindly.
        raise HTTPException(
            status_code=409,
            detail={"code": "export_already_in_progress", "job_id": d.get("job_id")},
        )

    job_id = secrets.token_urlsafe(12)
    token = secrets.token_urlsafe(24)
    now = _now()
    fs.collection(EXPORT_JOBS_COL).document(job_id).set({
        "job_id": job_id,
        "uid": uid,
        "token": token,
        "status": "processing",
        "created_at": _iso(now),
        "expires_at": _iso(now + timedelta(hours=EXPORT_TTL_HOURS)),
    })
    background_tasks.add_task(_run_export_job, job_id, uid, token)
    return {"ok": True, "job_id": job_id, "status": "processing"}


@export_router.get("/me/export/{job_id}")
async def get_export_status(job_id: str, user: dict = Depends(require_firebase_user)):
    snap = fs.collection(EXPORT_JOBS_COL).document(job_id).get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="job_not_found")
    d = snap.to_dict() or {}
    if d.get("uid") != user["uid"]:
        raise HTTPException(status_code=403, detail="forbidden")
    out = {
        "job_id": job_id,
        "status": d.get("status"),
        "created_at": d.get("created_at"),
        "expires_at": d.get("expires_at"),
    }
    if d.get("status") == "done":
        out["download_url"] = f"{FRONTEND_URL.rstrip('/')}/api/exports/{d.get('token')}.zip"
        out["size_bytes"] = d.get("size_bytes")
    if d.get("status") == "failed":
        out["error"] = d.get("error")
    return out


@export_router.get("/exports/{token}.zip")
async def download_export(token: str):
    # Token-based unauthenticated download (short-lived, high entropy).
    if not token or len(token) < 8:
        raise HTTPException(status_code=400, detail="invalid_token")
    q = fs.collection(EXPORT_JOBS_COL).where(
        filter=firestore.FieldFilter("token", "==", token)
    ).limit(1)
    for snap in q.stream():
        d = snap.to_dict() or {}
        if d.get("status") != "done":
            raise HTTPException(status_code=404, detail="not_ready")
        try:
            expires_dt = datetime.fromisoformat(d.get("expires_at"))
            if expires_dt.tzinfo is None:
                expires_dt = expires_dt.replace(tzinfo=timezone.utc)
            if _now() > expires_dt:
                raise HTTPException(status_code=410, detail="expired")
        except HTTPException:
            raise
        except Exception:
            pass
        path = EXPORT_DIR / f"{token}.zip"
        if not path.exists():
            raise HTTPException(status_code=404, detail="file_missing")
        return FileResponse(path, media_type="application/zip", filename=f"karaboudjan-export-{token[:8]}.zip")
    raise HTTPException(status_code=404, detail="not_found")


# ---------------------------------------------------------------------------
# Background worker
# ---------------------------------------------------------------------------
def _dump(query) -> list[dict]:
    return [dict(snap.to_dict() or {}, id=snap.id) for snap in query.stream()]


def _run_export_job(job_id: str, uid: str, token: str):
    """Runs synchronously in FastAPI's background executor. Streams user data
    into a zip file on disk, then emails the user a download link."""
    logger.info("Starting export job %s for uid=%s", job_id, uid)
    try:
        # Gather data
        user_snap = fs.collection(USERS_COL).document(uid).get()
        user_doc = user_snap.to_dict() or {}

        posts = _dump(fs.collection(POSTS_COL).where(
            filter=firestore.FieldFilter("author_uid", "==", uid)
        ).limit(2000))
        comments = _dump(fs.collection(COMMENTS_COL).where(
            filter=firestore.FieldFilter("author_uid", "==", uid)
        ).limit(5000))
        favorites = _dump(fs.collection(FAVS_COL).where(
            filter=firestore.FieldFilter("user_uid", "==", uid)
        ).limit(5000))
        collections_ = _dump(fs.collection(COLLECTIONS_COL).where(
            filter=firestore.FieldFilter("owner_uid", "==", uid)
        ).limit(500))
        following = _dump(fs.collection(FOLLOWS_COL).where(
            filter=firestore.FieldFilter("follower_uid", "==", uid)
        ).limit(2000))
        followers = _dump(fs.collection(FOLLOWS_COL).where(
            filter=firestore.FieldFilter("followee_uid", "==", uid)
        ).limit(2000))

        # Build zip in memory then flush to disk
        out_path = EXPORT_DIR / f"{token}.zip"
        with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
            def add_json(name, data):
                zf.writestr(name, json.dumps(data, ensure_ascii=False, indent=2, default=str))
            profile_public = {k: v for k, v in user_doc.items() if k not in {"restore_token"}}
            add_json("profile.json", profile_public)
            add_json("posts.json", posts)
            add_json("comments.json", comments)
            add_json("favorites.json", favorites)
            add_json("collections.json", collections_)
            add_json("follows.json", {"following": following, "followers": followers})

            # Include cover images uploaded by this user (files match "{uid}-...jpg")
            covers_dir = Path(os.environ.get("USER_UPLOADS_DIR", "/app/backend/.user_uploads")) / "covers"
            if covers_dir.exists():
                for f in covers_dir.glob(f"{uid}-*"):
                    try:
                        zf.write(f, arcname=f"covers/{f.name}")
                    except Exception as e:  # noqa: BLE001
                        logger.warning("skip cover %s: %s", f, e)

            # Human-readable README
            zf.writestr("README.txt",
                f"Karaboudjan.art — exportação de dados\n"
                f"UID: {uid}\n"
                f"Gerado em: {_iso(_now())}\n\n"
                f"Este arquivo contém uma cópia completa do conteúdo que você\n"
                f"criou e das suas interações na plataforma. Formatos:\n"
                f"  - *.json: dados estruturados (podem ser abertos em qualquer editor)\n"
                f"  - covers/: capas de artigos enviadas por você (JPEG)\n\n"
                f"Link válido por 48 horas.\n"
            )

        size = out_path.stat().st_size
        fs.collection(EXPORT_JOBS_COL).document(job_id).set({
            "status": "done",
            "size_bytes": size,
            "finished_at": _iso(_now()),
        }, merge=True)

        # Email the download link
        email = user_doc.get("email")
        username = user_doc.get("username") or "voce"
        if email:
            try:
                from mailer import send_email, data_export_ready_template
                download_url = f"{FRONTEND_URL.rstrip('/')}/api/exports/{token}.zip"
                subject, html = data_export_ready_template(username, download_url, EXPORT_TTL_HOURS)
                # send_email is async — run via new loop for background task
                loop = asyncio.new_event_loop()
                try:
                    loop.run_until_complete(send_email(email, subject, html))
                finally:
                    loop.close()
            except Exception as e:  # noqa: BLE001
                logger.warning("export email failed: %s", e)

        logger.info("Export job %s done (%d bytes)", job_id, size)
    except Exception as e:  # noqa: BLE001
        logger.exception("Export job %s failed: %s", job_id, e)
        try:
            fs.collection(EXPORT_JOBS_COL).document(job_id).set({
                "status": "failed",
                "error": str(e)[:200],
                "finished_at": _iso(_now()),
            }, merge=True)
        except Exception:
            pass


def cleanup_expired_exports() -> int:
    """Background helper called by cron/startup to purge old zips + jobs."""
    now = _now()
    n = 0
    q = fs.collection(EXPORT_JOBS_COL).limit(500)
    for snap in q.stream():
        d = snap.to_dict() or {}
        exp = d.get("expires_at")
        try:
            exp_dt = datetime.fromisoformat(exp)
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=timezone.utc)
        except Exception:
            continue
        if now < exp_dt:
            continue
        token = d.get("token") or ""
        path = EXPORT_DIR / f"{token}.zip"
        if path.exists():
            try:
                path.unlink()
            except Exception as e:  # noqa: BLE001
                logger.warning("failed to remove export zip: %s", e)
        fs.collection(EXPORT_JOBS_COL).document(snap.id).delete()
        n += 1
    return n


__all__ = ["export_router", "cleanup_expired_exports"]
