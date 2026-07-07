"""
User uploads — profile photos.

Stores uploaded avatars on disk under USER_UPLOADS_DIR and updates
`Users/{uid}.image` with a URL that is served back by this same backend
via `GET /api/users/photo/{filename}`.

Kept intentionally small: we normalize to JPEG (max 512x512, quality 85)
so files stay under ~100 KB and any browser can render them.
"""
from __future__ import annotations
import io
import logging
import os
from pathlib import Path
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image

from auth_firebase import require_firebase_user, fs, USERS_COL

logger = logging.getLogger(__name__)

UPLOAD_DIR = Path(os.environ.get("USER_UPLOADS_DIR", "/app/backend/.user_uploads"))
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

MAX_UPLOAD_BYTES = 8 * 1024 * 1024   # 8 MB raw upload limit
AVATAR_MAX_DIM = 512
AVATAR_QUALITY = 85

uploads_router = APIRouter()


def _process_image(raw: bytes) -> bytes:
    """Decode, EXIF-rotate, square-crop-fit, resize, re-encode as JPEG."""
    img = Image.open(io.BytesIO(raw))
    img.load()
    # Honour EXIF orientation
    try:
        from PIL import ImageOps
        img = ImageOps.exif_transpose(img)
    except Exception:
        pass
    if img.mode != "RGB":
        img = img.convert("RGB")
    # Downscale to max dimension while keeping aspect ratio
    w, h = img.size
    scale = min(AVATAR_MAX_DIM / w, AVATAR_MAX_DIM / h, 1.0)
    if scale < 1.0:
        img = img.resize((int(w * scale), int(h * scale)), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=AVATAR_QUALITY, optimize=True, progressive=True)
    return out.getvalue()


@uploads_router.post("/users/me/photo")
async def upload_my_photo(
    file: UploadFile = File(...),
    user: dict = Depends(require_firebase_user),
):
    ctype = (file.content_type or "").lower()
    if not ctype.startswith("image/"):
        raise HTTPException(status_code=415, detail="not_an_image")

    raw = await file.read()
    if len(raw) == 0:
        raise HTTPException(status_code=400, detail="empty_file")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="file_too_large")

    try:
        processed = _process_image(raw)
    except Exception as e:
        logger.warning("Photo processing failed: %s", e)
        raise HTTPException(status_code=400, detail="invalid_image")

    uid = user["uid"]
    filename = f"{uid}.jpg"
    dest = UPLOAD_DIR / filename
    dest.write_bytes(processed)

    # Cache buster in URL so old cached avatars refresh
    version = int(datetime.now(timezone.utc).timestamp())
    url = f"/api/users/photo/{filename}?v={version}"

    fs.collection(USERS_COL).document(uid).set({
        "image": url,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }, merge=True)

    return {"ok": True, "image": url}


@uploads_router.delete("/users/me/photo")
async def delete_my_photo(user: dict = Depends(require_firebase_user)):
    uid = user["uid"]
    dest = UPLOAD_DIR / f"{uid}.jpg"
    if dest.exists():
        try:
            dest.unlink()
        except OSError:
            pass
    fs.collection(USERS_COL).document(uid).set({
        "image": "",
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }, merge=True)
    return {"ok": True}


@uploads_router.get("/users/photo/{filename}")
async def get_user_photo(filename: str):
    # basic sanitisation — only allow "<uid>.jpg"
    if "/" in filename or ".." in filename or not filename.endswith(".jpg"):
        raise HTTPException(status_code=400, detail="bad_filename")
    path = UPLOAD_DIR / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="not_found")
    return FileResponse(
        path,
        media_type="image/jpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )


# ---------------------------------------------------------------------------
# Post cover images — 1200×630-ish landscape covers for curator publications.
# ---------------------------------------------------------------------------
POST_COVER_DIR = Path(os.environ.get("POST_COVERS_DIR", "/app/backend/.post_covers"))
POST_COVER_DIR.mkdir(parents=True, exist_ok=True)
COVER_MAX_W = 1600
COVER_MAX_H = 900
COVER_QUALITY = 82


def _process_cover(raw: bytes) -> bytes:
    img = Image.open(io.BytesIO(raw))
    img.load()
    try:
        from PIL import ImageOps
        img = ImageOps.exif_transpose(img)
    except Exception:
        pass
    if img.mode != "RGB":
        img = img.convert("RGB")
    w, h = img.size
    scale = min(COVER_MAX_W / w, COVER_MAX_H / h, 1.0)
    if scale < 1.0:
        img = img.resize((int(w * scale), int(h * scale)), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=COVER_QUALITY, optimize=True, progressive=True)
    return out.getvalue()


@uploads_router.post("/posts/covers/upload")
async def upload_post_cover(
    file: UploadFile = File(...),
    user: dict = Depends(require_firebase_user),
):
    """Upload a cover image for a curator publication. Returns the URL, which
    the caller then sets on the post via PATCH /posts/{id}."""
    ctype = (file.content_type or "").lower()
    if not ctype.startswith("image/"):
        raise HTTPException(status_code=415, detail="not_an_image")
    raw = await file.read()
    if len(raw) == 0:
        raise HTTPException(status_code=400, detail="empty_file")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="file_too_large")
    try:
        processed = _process_cover(raw)
    except Exception as e:
        logger.warning("Cover processing failed: %s", e)
        raise HTTPException(status_code=400, detail="invalid_image")

    import uuid as _uuid
    filename = f"{user['uid']}-{_uuid.uuid4().hex[:10]}.jpg"
    dest = POST_COVER_DIR / filename
    dest.write_bytes(processed)
    url = f"/api/posts/covers/{filename}"
    return {"ok": True, "cover_image": url}


@uploads_router.get("/posts/covers/{filename}")
async def get_post_cover(filename: str):
    if "/" in filename or ".." in filename or not filename.endswith(".jpg"):
        raise HTTPException(status_code=400, detail="bad_filename")
    path = POST_COVER_DIR / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="not_found")
    return FileResponse(
        path,
        media_type="image/jpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )


# ---------------------------------------------------------------------------
# Collection cover images — square 800×800 covers for user collections.
# When no custom cover is set, the frontend renders a 2×2 mosaic of the
# first 4 item authors (fallback path).
# ---------------------------------------------------------------------------
COLLECTION_COVER_DIR = Path(os.environ.get("COLLECTION_COVERS_DIR", "/app/backend/.collection_covers"))
COLLECTION_COVER_DIR.mkdir(parents=True, exist_ok=True)
COL_COVER_MAX = 800
COL_COVER_QUALITY = 85


def _process_collection_cover(raw: bytes) -> bytes:
    img = Image.open(io.BytesIO(raw))
    img.load()
    try:
        from PIL import ImageOps
        img = ImageOps.exif_transpose(img)
    except Exception:
        pass
    if img.mode != "RGB":
        img = img.convert("RGB")
    # Center-crop to a square then downscale.
    w, h = img.size
    side = min(w, h)
    left = (w - side) // 2
    top = (h - side) // 2
    img = img.crop((left, top, left + side, top + side))
    if side > COL_COVER_MAX:
        img = img.resize((COL_COVER_MAX, COL_COVER_MAX), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=COL_COVER_QUALITY, optimize=True, progressive=True)
    return out.getvalue()


@uploads_router.post("/collections/covers/upload")
async def upload_collection_cover(
    file: UploadFile = File(...),
    user: dict = Depends(require_firebase_user),
):
    """Upload a custom cover image for a collection. Returns the URL, which
    the caller then sets on the collection via PATCH /collections/{id}."""
    ctype = (file.content_type or "").lower()
    if not ctype.startswith("image/"):
        raise HTTPException(status_code=415, detail="not_an_image")
    raw = await file.read()
    if len(raw) == 0:
        raise HTTPException(status_code=400, detail="empty_file")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="file_too_large")
    try:
        processed = _process_collection_cover(raw)
    except Exception as e:
        logger.warning("Collection cover processing failed: %s", e)
        raise HTTPException(status_code=400, detail="invalid_image")

    import uuid as _uuid
    filename = f"{user['uid']}-{_uuid.uuid4().hex[:10]}.jpg"
    dest = COLLECTION_COVER_DIR / filename
    dest.write_bytes(processed)
    url = f"/api/collections/covers/{filename}"
    return {"ok": True, "cover_image": url}


@uploads_router.get("/collections/covers/{filename}")
async def get_collection_cover(filename: str):
    if "/" in filename or ".." in filename or not filename.endswith(".jpg"):
        raise HTTPException(status_code=400, detail="bad_filename")
    path = COLLECTION_COVER_DIR / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="not_found")
    return FileResponse(
        path,
        media_type="image/jpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )


__all__ = ["uploads_router"]
