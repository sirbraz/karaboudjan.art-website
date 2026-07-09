from fastapi import FastAPI, APIRouter, HTTPException, Query, Request
from fastapi.responses import Response
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
import os
import logging
import asyncio
import json
import hashlib
import io
import mimetypes
import time
from collections import deque
from pathlib import Path
from urllib.parse import urlparse
from typing import List, Optional

import httpx
from PIL import Image
from pydantic import BaseModel, Field, ConfigDict
import uuid
from datetime import datetime, timezone


ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# MongoDB connection
mongo_url = os.environ['MONGO_URL']
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ['DB_NAME']]

# Create the main app without a prefix
app = FastAPI()

# Create a router with the /api prefix
api_router = APIRouter(prefix="/api")


# Configure logging (moved up so helpers below can use `logger`)
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Image proxy — configuration & helpers
# ---------------------------------------------------------------------------
IMG_CACHE_DIR = Path(os.environ.get("IMG_CACHE_DIR", "/tmp/img_cache"))
IMG_CACHE_DIR.mkdir(parents=True, exist_ok=True)

IMG_MAX_BYTES = 10 * 1024 * 1024   # 10 MB
IMG_FETCH_TIMEOUT = 15.0

# Rate limit — sliding window per client IP. Generous enough for browsing a
# page with 30-50 covers back-to-back, but still protects against abuse.
IMG_RATE_LIMIT = int(os.environ.get("IMG_RATE_LIMIT", "300"))    # requests
IMG_RATE_WINDOW = int(os.environ.get("IMG_RATE_WINDOW", "60"))    # seconds

# Negative cache — how long to remember upstream errors. Short so transient
# hiccups don't make covers "stuck" broken for the user.
IMG_NEG_CACHE_TTL = int(os.environ.get("IMG_NEG_CACHE_TTL", "30"))  # seconds

# Only negative-cache these upstream statuses (permanent-looking). Everything
# else (429, 5xx, network errors) is transient — retry on next request.
_NEG_CACHE_STATUSES = {404, 410, 415, 451}

# Mongo persistence flush interval for stats
IMG_STATS_FLUSH_INTERVAL = int(os.environ.get("IMG_STATS_FLUSH_INTERVAL", "30"))

STATS_DOC_ID = "img_proxy"

# In-memory metrics (loaded from Mongo on startup, flushed periodically)
_img_stats = {"hits": 0, "misses": 0, "neg_hits": 0, "conditional_304": 0}
_ip_hits: dict[str, deque] = {}

# Negative cache: cache_key -> (expires_at_monotonic, status, detail)
_neg_cache: dict[str, tuple[float, int, str]] = {}

BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/122.0.0.0 Safari/537.36"
)


def _client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _check_rate_limit(ip: str) -> None:
    """Raise 429 if `ip` exceeded IMG_RATE_LIMIT requests within the window."""
    now = time.monotonic()
    q = _ip_hits.get(ip)
    if q is None:
        q = deque()
        _ip_hits[ip] = q
    # drop expired timestamps
    cutoff = now - IMG_RATE_WINDOW
    while q and q[0] < cutoff:
        q.popleft()
    if len(q) >= IMG_RATE_LIMIT:
        retry_after = int(max(1, IMG_RATE_WINDOW - (now - q[0])))
        raise HTTPException(
            status_code=429,
            detail="Too many requests",
            headers={"Retry-After": str(retry_after)},
        )
    q.append(now)
    # opportunistic janitor: keep memory bounded
    if len(_ip_hits) > 2048:
        stale = [k for k, dq in _ip_hits.items() if not dq or dq[-1] < cutoff]
        for k in stale:
            _ip_hits.pop(k, None)


def _cache_key(url: str, w: Optional[int], q: Optional[int]) -> str:
    raw = f"{url}|w={w or 0}|q={q or 0}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _cache_paths(key: str):
    return IMG_CACHE_DIR / f"{key}.bin", IMG_CACHE_DIR / f"{key}.meta"


def _read_meta(meta_path: Path) -> dict:
    """Parse the .meta sidecar. Accepts both legacy plain-text (content-type only)
    and JSON format `{"content_type": ..., "etag": ..., "last_modified": ...}`.
    Never raises — returns {} on any error.
    """
    try:
        raw = meta_path.read_text(encoding="utf-8").strip()
    except Exception:
        return {}
    if not raw:
        return {}
    if raw.startswith("{"):
        try:
            m = json.loads(raw)
            if isinstance(m, dict):
                return m
        except Exception:
            return {}
    # legacy: bare content-type
    return {"content_type": raw}


def _write_meta(meta_path: Path, content_type: str,
                etag: Optional[str] = None,
                last_modified: Optional[str] = None) -> None:
    payload = {"content_type": content_type}
    if etag:
        payload["etag"] = etag
    if last_modified:
        payload["last_modified"] = last_modified
    try:
        meta_path.write_text(json.dumps(payload), encoding="utf-8")
    except Exception as e:
        logger.warning("Meta write failed: %s", e)


def _negative_cache_get(key: str) -> Optional[tuple[int, str]]:
    """Return (status, detail) if a fresh negative entry exists for this key."""
    if IMG_NEG_CACHE_TTL <= 0:
        return None
    entry = _neg_cache.get(key)
    if not entry:
        return None
    expires_at, status, detail = entry
    if time.monotonic() >= expires_at:
        _neg_cache.pop(key, None)
        return None
    return status, detail


def _negative_cache_set(key: str, status: int, detail: str) -> None:
    if IMG_NEG_CACHE_TTL <= 0:
        return
    # Only cache permanent-looking errors. Transient (5xx, 429, timeouts)
    # should be retried on the next request so brief upstream hiccups don't
    # freeze covers for the whole TTL window.
    if status not in _NEG_CACHE_STATUSES:
        return
    _neg_cache[key] = (time.monotonic() + IMG_NEG_CACHE_TTL, status, detail)
    # bound memory: drop expired opportunistically
    if len(_neg_cache) > 4096:
        now = time.monotonic()
        for k in list(_neg_cache.keys()):
            if _neg_cache[k][0] < now:
                _neg_cache.pop(k, None)


def _guess_content_type(url: str, upstream_ct: Optional[str]) -> Optional[str]:
    """Return a normalized image/* content type or None if not an image."""
    if upstream_ct:
        ct = upstream_ct.split(";")[0].strip().lower()
        if ct.startswith("image/"):
            return ct
        if ct and ct not in ("application/octet-stream", "binary/octet-stream"):
            return None
    ct, _ = mimetypes.guess_type(url)
    if ct and ct.startswith("image/"):
        return ct
    return None


def _resize_bytes(data: bytes, w: int, q: int, content_type: str) -> tuple[bytes, str]:
    """Resize image to max width `w`, re-encode with quality `q`.

    Preserves format when possible. SVG or animated GIF: skip resizing.
    Returns (new_bytes, new_content_type).
    """
    if content_type in ("image/svg+xml", "image/gif"):
        return data, content_type
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except Exception:
        return data, content_type

    original_fmt = (img.format or "").upper()

    # Only downscale
    if img.width > w:
        ratio = w / float(img.width)
        new_h = max(1, int(img.height * ratio))
        img = img.resize((w, new_h), Image.LANCZOS)

    out = io.BytesIO()
    fmt = original_fmt
    out_ct = content_type

    if fmt == "PNG" and img.mode in ("RGBA", "LA", "P"):
        img.save(out, format="PNG", optimize=True)
        out_ct = "image/png"
    elif fmt == "WEBP":
        img.save(out, format="WEBP", quality=q, method=4)
        out_ct = "image/webp"
    else:
        if img.mode != "RGB":
            img = img.convert("RGB")
        img.save(out, format="JPEG", quality=q, optimize=True, progressive=True)
        out_ct = "image/jpeg"
    return out.getvalue(), out_ct


# Define Models
class StatusCheck(BaseModel):
    model_config = ConfigDict(extra="ignore")  # Ignore MongoDB's _id field

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    client_name: str
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

class StatusCheckCreate(BaseModel):
    client_name: str

# Add your routes to the router instead of directly to app
@api_router.get("/")
async def root():
    return {"message": "Hello World"}

@api_router.post("/status", response_model=StatusCheck)
async def create_status_check(input: StatusCheckCreate):
    status_dict = input.model_dump()
    status_obj = StatusCheck(**status_dict)

    # Convert to dict and serialize datetime to ISO string for MongoDB
    doc = status_obj.model_dump()
    doc['timestamp'] = doc['timestamp'].isoformat()

    _ = await db.status_checks.insert_one(doc)
    return status_obj

@api_router.get("/status", response_model=List[StatusCheck])
async def get_status_checks():
    # Exclude MongoDB's _id field from the query results
    status_checks = await db.status_checks.find({}, {"_id": 0}).to_list(1000)

    # Convert ISO string timestamps back to datetime objects
    for check in status_checks:
        if isinstance(check['timestamp'], str):
            check['timestamp'] = datetime.fromisoformat(check['timestamp'])

    return status_checks


@api_router.get("/img")
async def img_proxy(
    request: Request,
    url: str = Query(..., description="Absolute http(s) URL of the external image"),
    w: Optional[int] = Query(None, ge=16, le=4096, description="Max width in px"),
    q: Optional[int] = Query(None, ge=1, le=100, description="JPEG/WebP quality"),
):
    """Proxy an external image through this backend to bypass hotlink protection.

    - Fetches server-side with a browser User-Agent (no Referer from browser).
    - Optional on-the-fly resize (`w`) and quality (`q`).
    - Caches processed bytes on disk under IMG_CACHE_DIR.
    - Emits `ETag` and honours client `If-None-Match` → 304 with no body.
    - Negative-cache upstream errors for `IMG_NEG_CACHE_TTL` seconds.
    - Rate-limited per client IP (`IMG_RATE_LIMIT` req / `IMG_RATE_WINDOW` s).
    """
    _check_rate_limit(_client_ip(request))

    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(status_code=400, detail="Invalid url")

    key = _cache_key(url, w, q)
    bin_path, meta_path = _cache_paths(key)
    etag = f'"{key[:16]}"'

    # 1) Client conditional request → 304
    if request.headers.get("if-none-match") == etag and bin_path.exists():
        _img_stats["conditional_304"] += 1
        return Response(
            status_code=304,
            headers={
                "ETag": etag,
                "Cache-Control": "public, max-age=604800, immutable",
                "X-Img-Proxy-Cache": "REVALIDATED",
            },
        )

    # 2) Negative cache: don't hammer upstream if it recently errored
    neg = _negative_cache_get(key)
    if neg is not None:
        _img_stats["neg_hits"] += 1
        status, detail = neg
        raise HTTPException(
            status_code=status,
            detail=detail,
            headers={"X-Img-Proxy-Cache": "NEG-HIT"},
        )

    # 3) Serve from disk cache if available
    if bin_path.exists() and meta_path.exists():
        try:
            meta = _read_meta(meta_path)
            content_type = meta.get("content_type") or "image/jpeg"
            data = bin_path.read_bytes()
            _img_stats["hits"] += 1
            return Response(
                content=data,
                media_type=content_type,
                headers={
                    "Cache-Control": "public, max-age=604800, immutable",
                    "ETag": etag,
                    "X-Img-Proxy-Cache": "HIT",
                },
            )
        except Exception:
            pass  # corrupt cache entry -> refetch

    _img_stats["misses"] += 1

    # 4) Upstream fetch — with conditional headers if we have prior ETag/LM
    prior_meta = _read_meta(meta_path) if meta_path.exists() else {}
    headers = {
        "User-Agent": BROWSER_UA,
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,pt-BR;q=0.8,pt;q=0.7",
    }
    if prior_meta.get("etag"):
        headers["If-None-Match"] = prior_meta["etag"]
    if prior_meta.get("last_modified"):
        headers["If-Modified-Since"] = prior_meta["last_modified"]

    try:
        async with httpx.AsyncClient(timeout=IMG_FETCH_TIMEOUT, follow_redirects=True) as hc:
            resp = await hc.get(url, headers=headers)
    except httpx.HTTPError as e:
        detail = f"Upstream fetch failed: {e.__class__.__name__}"
        _negative_cache_set(key, 502, detail)
        raise HTTPException(status_code=502, detail=detail)

    # 5) Upstream said "not modified" — serve our cached bytes if we have them
    if resp.status_code == 304 and bin_path.exists():
        meta = _read_meta(meta_path)
        content_type = meta.get("content_type") or "image/jpeg"
        data = bin_path.read_bytes()
        return Response(
            content=data,
            media_type=content_type,
            headers={
                "Cache-Control": "public, max-age=604800, immutable",
                "ETag": etag,
                "X-Img-Proxy-Cache": "UPSTREAM-304",
            },
        )

    if resp.status_code >= 400:
        _negative_cache_set(key, resp.status_code, "Upstream error")
        raise HTTPException(status_code=resp.status_code, detail="Upstream error")

    data = resp.content
    if len(data) > IMG_MAX_BYTES:
        raise HTTPException(status_code=413, detail="Image too large")

    content_type = _guess_content_type(url, resp.headers.get("content-type"))
    if not content_type:
        _negative_cache_set(key, 415, "Upstream is not an image")
        raise HTTPException(status_code=415, detail="Upstream is not an image")

    if w or q:
        try:
            data, content_type = _resize_bytes(data, w or 4096, q or 80, content_type)
        except Exception as e:
            logger.warning("Resize failed for %s: %s", url, e)

    # Persist to disk cache with ETag/Last-Modified metadata
    try:
        bin_path.write_bytes(data)
        _write_meta(
            meta_path,
            content_type,
            etag=resp.headers.get("etag"),
            last_modified=resp.headers.get("last-modified"),
        )
    except Exception as e:
        logger.warning("Cache write failed: %s", e)

    return Response(
        content=data,
        media_type=content_type,
        headers={
            "Cache-Control": "public, max-age=604800, immutable",
            "ETag": etag,
            "X-Img-Proxy-Cache": "MISS",
        },
    )


@api_router.get("/img/stats")
async def img_stats():
    """Return HIT/MISS counters + on-disk cache summary."""
    total = _img_stats["hits"] + _img_stats["misses"]
    hit_ratio = (_img_stats["hits"] / total) if total else 0.0

    cache_bytes = 0
    cached_files = 0
    try:
        for p in IMG_CACHE_DIR.glob("*.bin"):
            try:
                cache_bytes += p.stat().st_size
                cached_files += 1
            except OSError:
                continue
    except Exception:
        pass

    # count fresh negative-cache entries
    now = time.monotonic()
    fresh_neg = sum(1 for _, entry in _neg_cache.items() if entry[0] > now)

    return {
        "hits": _img_stats["hits"],
        "misses": _img_stats["misses"],
        "hit_ratio": round(hit_ratio, 4),
        "conditional_304": _img_stats["conditional_304"],
        "neg_hits": _img_stats["neg_hits"],
        "cached_files": cached_files,
        "cache_bytes": cache_bytes,
        "cache_dir": str(IMG_CACHE_DIR),
        "negative_cache": {
            "ttl_seconds": IMG_NEG_CACHE_TTL,
            "entries": fresh_neg,
        },
        "rate_limit": {
            "requests": IMG_RATE_LIMIT,
            "window_seconds": IMG_RATE_WINDOW,
            "tracked_ips": len(_ip_hits),
        },
    }


# --- Firebase Auth + user profile router -----------------------------------
from auth_firebase import auth_router as _auth_router  # noqa: E402
from reading_lists import lists_router as _lists_router  # noqa: E402
from follows import follows_router as _follows_router  # noqa: E402
from user_uploads import uploads_router as _uploads_router  # noqa: E402
from wall import wall_router as _wall_router  # noqa: E402
from posts import posts_router as _posts_router  # noqa: E402
from notifications import notif_router as _notif_router  # noqa: E402
from favorites import favorites_router as _favorites_router  # noqa: E402
from webpush_module import push_router as _push_router  # noqa: E402
from comments import comments_router as _comments_router  # noqa: E402
from favorite_collections import collections_router as _collections_router  # noqa: E402
from curators import curators_router as _curators_router  # noqa: E402
from curator_og import curator_og_router as _curator_og_router  # noqa: E402
from collection_og import collection_og_router as _collection_og_router  # noqa: E402
from blocks import blocks_router as _blocks_router  # noqa: E402
from account_lifecycle import account_router as _account_router  # noqa: E402
from transparency import transparency_router as _transparency_router  # noqa: E402
from data_export import export_router as _export_router  # noqa: E402
from votes import votes_router as _votes_router  # noqa: E402
from badges import badges_router as _badges_router  # noqa: E402
from admin_audit import admin_audit_router as _admin_audit_router  # noqa: E402
from category_votes import category_votes_router as _category_votes_router  # noqa: E402
from search_index_admin import search_admin_router as _search_admin_router  # noqa: E402
from moderation import mod_router as _mod_router  # noqa: E402
from access_streak import streak_router as _streak_router  # noqa: E402
from sitemap import sitemap_router as _sitemap_router  # noqa: E402
from community_stats import community_router as _community_router  # noqa: E402
from content_stats import content_stats_router as _content_stats_router  # noqa: E402
from openlibrary import ol_router as _ol_router  # noqa: E402
api_router.include_router(_auth_router)
api_router.include_router(_lists_router)
api_router.include_router(_follows_router)
api_router.include_router(_uploads_router)
api_router.include_router(_wall_router)
api_router.include_router(_posts_router)
api_router.include_router(_notif_router)
api_router.include_router(_favorites_router)
api_router.include_router(_push_router)
api_router.include_router(_comments_router)
api_router.include_router(_collections_router)
api_router.include_router(_curators_router)
api_router.include_router(_curator_og_router)
api_router.include_router(_collection_og_router)
api_router.include_router(_blocks_router)
api_router.include_router(_account_router)
api_router.include_router(_transparency_router)
api_router.include_router(_export_router)
api_router.include_router(_votes_router)
api_router.include_router(_badges_router)
api_router.include_router(_admin_audit_router)
api_router.include_router(_category_votes_router)
# search_admin_router already declares its own /api prefix — mount at root.
app.include_router(_search_admin_router)
# Moderation module — reports, strikes, suspensions. Router already has
# its own /api prefix.
app.include_router(_mod_router)
# Access streak — Reddit/Duolingo-style login streak. Own /api prefix.
app.include_router(_streak_router)
# Dynamic SEO sitemap — mounts under /api/sitemap.xml.
api_router.include_router(_sitemap_router)
# Public community stats — mounts under /api/community/stats.
api_router.include_router(_community_router)
# Content stats (ratings + reading counts) — has own /api prefix.
app.include_router(_content_stats_router)

# Include the main API router BEFORE the Open Library router — the OL router
# has a catch-all `/api/books/{ol_id}` that would otherwise swallow specific
# endpoints like `/api/books/snapshots` (mounted under api_router via
# reading_lists.py).
app.include_router(api_router)

# Open Library book search proxy — has own /api prefix.
app.include_router(_ol_router)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=os.environ.get('CORS_ORIGINS', '*').split(','),
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Stats persistence — load on startup, flush periodically + on shutdown.
# ---------------------------------------------------------------------------
_stats_flush_task: Optional[asyncio.Task] = None


async def _load_stats_from_mongo():
    try:
        doc = await db.img_proxy_stats.find_one({"_id": STATS_DOC_ID})
        if doc:
            for k in ("hits", "misses", "neg_hits", "conditional_304"):
                v = doc.get(k)
                if isinstance(v, int) and v >= 0:
                    _img_stats[k] = v
            logger.info("Loaded img proxy stats from Mongo: %s", _img_stats)
    except Exception as e:
        logger.warning("Could not load img proxy stats from Mongo: %s", e)


async def _flush_stats_to_mongo():
    try:
        await db.img_proxy_stats.update_one(
            {"_id": STATS_DOC_ID},
            {
                "$set": {
                    **{k: _img_stats[k] for k in ("hits", "misses", "neg_hits", "conditional_304")},
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            },
            upsert=True,
        )
    except Exception as e:
        logger.warning("Could not flush img proxy stats to Mongo: %s", e)


async def _stats_flush_loop():
    while True:
        try:
            await asyncio.sleep(IMG_STATS_FLUSH_INTERVAL)
            await _flush_stats_to_mongo()
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.warning("Stats flush loop error: %s", e)


# ---------------------------------------------------------------------------
# Popular-cache warmer — rebuilds `system/popular_cache` in the background so
# the first reader after a cold start / TTL expiry never pays the 500-doc
# scan. Runs every 15 minutes (half the TTL) so the cache is essentially
# always warm during operating hours.
# ---------------------------------------------------------------------------
POPULAR_WARMER_INTERVAL = 15 * 60  # 15 min
STREAK_REMINDER_CHECK_INTERVAL = 60 * 60  # hourly check; sends only on Sunday 20-22h America/Sao_Paulo
_popular_warmer_task: Optional[asyncio.Task] = None
_streak_reminder_task: Optional[asyncio.Task] = None
_streak_in_app_reminder_task: Optional[asyncio.Task] = None
_auto_freeze_task: Optional[asyncio.Task] = None
_rate_limits_janitor_task: Optional[asyncio.Task] = None
_notifications_janitor_task: Optional[asyncio.Task] = None
_reports_janitor_task: Optional[asyncio.Task] = None
_streak_reminder_last_sent_iso_week: Optional[str] = None
_streak_in_app_last_sent_iso_week: Optional[str] = None


async def _streak_at_risk_reminder():
    """Once per week (Sunday between 20:00-22:00 America/Sao_Paulo which is
    23:00-01:00 UTC), send a web push to curators whose current streak is
    >= 2 and who have NOT published this ISO week yet — the classic
    loss-aversion nudge."""
    global _streak_reminder_last_sent_iso_week
    try:
        await asyncio.sleep(60)  # let app finish bootstrapping
    except asyncio.CancelledError:
        return
    while True:
        try:
            from datetime import datetime, timezone
            now = datetime.now(timezone.utc)
            # 23:00-01:59 UTC ~= 20:00-22:59 America/Sao_Paulo (UTC-3, no DST)
            hour_ok = now.hour in (23, 0, 1)
            # weekday(): Mon=0..Sun=6. In BRT the target is Sunday; UTC 23h on
            # Sunday is still Sunday, but 00-01h UTC on Monday is Sunday BRT.
            weekday_ok = (now.weekday() == 6 and now.hour == 23) or \
                         (now.weekday() == 0 and now.hour in (0, 1))
            iso_year, iso_week, _ = now.isocalendar()
            current_iso_week = f"{iso_year}-W{iso_week:02d}"
            if hour_ok and weekday_ok and _streak_reminder_last_sent_iso_week != current_iso_week:
                await asyncio.to_thread(_send_streak_reminders, current_iso_week)
                _streak_reminder_last_sent_iso_week = current_iso_week
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.warning("streak reminder error: %s", e)
        try:
            await asyncio.sleep(STREAK_REMINDER_CHECK_INTERVAL)
        except asyncio.CancelledError:
            break


def _send_streak_reminders(current_iso_week: str) -> None:
    from auth_firebase import fs, USERS_COL
    try:
        from webpush_module import send_push_to_user
    except Exception:
        logger.warning("webpush unavailable — streak reminders skipped")
        return
    sent = 0
    for snap in fs.collection(USERS_COL).limit(2000).stream():
        d = snap.to_dict() or {}
        weeks = int(d.get("posts_streak_weeks") or 0)
        last = d.get("posts_streak_last_iso_week") or ""
        if weeks < 2 or last == current_iso_week:
            continue
        try:
            send_push_to_user(
                snap.id,
                f"🔥 Sua sequência de {weeks} semanas termina hoje!",
                "Publique uma nova recomendação antes das 23:59 para manter o streak.",
                "/pages/office.html",
            )
            sent += 1
        except Exception as e:
            logger.warning("streak push to %s failed: %s", snap.id, e)
    logger.info("streak-at-risk reminders sent: %d", sent)


async def _streak_at_risk_in_app_reminder():
    """In-app notification fired ~12h before push (Sunday 12:00 UTC ≈ 09:00 BRT).
    Loss-aversion nudge that lives in the notification bell even when the
    user hasn't granted web-push permission. Idempotent per ISO week."""
    global _streak_in_app_last_sent_iso_week
    try:
        await asyncio.sleep(90)  # let app boot
    except asyncio.CancelledError:
        return
    while True:
        try:
            from datetime import datetime, timezone
            now = datetime.now(timezone.utc)
            # Fire on Sunday 12-13 UTC (Sun 09-10h BRT — ~12h before the push window at UTC 23-01)
            fire_ok = (now.weekday() == 6) and now.hour in (12, 13)
            iso_year, iso_week, _ = now.isocalendar()
            current_iso_week = f"{iso_year}-W{iso_week:02d}"
            if fire_ok and _streak_in_app_last_sent_iso_week != current_iso_week:
                await asyncio.to_thread(_send_streak_in_app_reminders, current_iso_week)
                _streak_in_app_last_sent_iso_week = current_iso_week
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.warning("streak in-app reminder error: %s", e)
        try:
            await asyncio.sleep(STREAK_REMINDER_CHECK_INTERVAL)
        except asyncio.CancelledError:
            break


def _send_streak_in_app_reminders(current_iso_week: str) -> None:
    from auth_firebase import fs, USERS_COL
    try:
        from notifications import create_streak_at_risk_notification
    except Exception as e:
        logger.warning("streak in-app reminder — notifications import failed: %s", e)
        return
    sent = 0
    for snap in fs.collection(USERS_COL).limit(2000).stream():
        d = snap.to_dict() or {}
        weeks = int(d.get("posts_streak_weeks") or 0)
        last = d.get("posts_streak_last_iso_week") or ""
        if weeks < 2 or last == current_iso_week:
            continue
        if create_streak_at_risk_notification(snap.id, weeks, current_iso_week):
            sent += 1
    logger.info("streak-at-risk in-app reminders queued: %d", sent)


async def _popular_cache_warmer():
    # Small delay so app finishes bootstrapping Firestore/env before the
    # first build. Subsequent iterations wait POPULAR_WARMER_INTERVAL.
    initial_sleep = 5
    while True:
        try:
            await asyncio.sleep(initial_sleep)
            initial_sleep = POPULAR_WARMER_INTERVAL
            from favorite_collections import _build_popular_results, _now
            from auth_firebase import fs
            results = await asyncio.to_thread(_build_popular_results, 50, None)
            fs.collection("system").document("popular_cache").set(
                {"results": results, "updated_at": _now(), "invalidated_at": None},
                merge=False,
            )
            logger.info("popular_cache warmed (%d results)", len(results))
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.warning("popular warmer error: %s", e)


async def _auto_freeze_streaks():
    """Every hour, for users whose last access was 2 days ago and who have
    a freeze available, consume the freeze automatically so their streak
    survives even if they don't come back today.

    Roll-forward semantics: sets `access_streak_last_day = yesterday`
    without bumping `current`, so when the user next opens the site the
    normal ping (gap=1) increments the streak — feels like the freeze
    "protected" the missed day silently.

    Skipped for users in `vacation_active` mode.
    """
    initial_sleep = 60
    interval = 60 * 60  # 1h
    while True:
        try:
            await asyncio.sleep(initial_sleep)
            initial_sleep = interval
            from auth_firebase import fs
            from access_streak import USERS_COL, FREEZE_INTERVAL_DAYS, _vacation_active, _freeze_available
            from datetime import datetime, timedelta, timezone
            now = datetime.now(timezone.utc)
            today = now.date()
            yesterday_iso = (today - timedelta(days=1)).isoformat()
            two_days_ago_iso = (today - timedelta(days=2)).isoformat()

            def _scan_and_apply() -> int:
                applied = 0
                # Firestore query on `access_streak_last_day == two_days_ago`
                # limits the scan to just the eligible cohort.
                q = fs.collection(USERS_COL).where(
                    "access_streak_last_day", "==", two_days_ago_iso
                ).limit(1000)
                for snap in q.stream():
                    d = snap.to_dict() or {}
                    if _vacation_active(d, now):
                        continue
                    if int(d.get("access_streak_current") or 0) <= 0:
                        continue
                    if not _freeze_available(d, now):
                        continue
                    fs.collection(USERS_COL).document(snap.id).set({
                        "access_streak_last_day": yesterday_iso,
                        "access_streak_last_freeze_at": now.isoformat(),
                        "access_streak_next_freeze_at": (now + timedelta(days=FREEZE_INTERVAL_DAYS)).isoformat(),
                        "access_streak_auto_freeze_at": now.isoformat(),
                    }, merge=True)
                    applied += 1
                return applied

            applied = await asyncio.to_thread(_scan_and_apply)
            if applied:
                logger.info("auto-freeze applied to %d streak(s)", applied)
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.warning("auto-freeze error: %s", e)


async def _rate_limits_janitor():
    """Periodically prune expired rate_limits buckets (best-effort).

    Runs hourly. Without cleanup the collection would grow unbounded — with
    it, only actively-used buckets and 1h of past history are retained.
    """
    while True:
        try:
            await asyncio.sleep(3600)  # every 1h
            from rate_limiter import cleanup_expired
            deleted = await asyncio.to_thread(cleanup_expired, 500)
            if deleted:
                logger.info("rate_limits janitor pruned %d expired buckets", deleted)
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.warning("rate_limits janitor error: %s", e)


async def _notifications_janitor():
    """Daily hard-delete of notifications older than 7 days.

    The 7-day cutoff was enforced at read time (docs simply hidden from the
    panel), so Firestore was accumulating notifications forever. This
    janitor keeps storage bounded. Safe — the panel already treats old
    notifications as gone.
    """
    while True:
        try:
            await asyncio.sleep(86400)  # every 24h
            from notifications import prune_expired_notifications
            deleted = await asyncio.to_thread(prune_expired_notifications, 2000)
            if deleted:
                logger.info("notifications janitor pruned %d expired docs", deleted)
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.warning("notifications janitor error: %s", e)


async def _reports_janitor():
    """Daily hard-delete of moderation_reports older than 15 days.

    Purges resolved AND open records past the 15-day retention window.
    Strike history remains (separate collection). Storage / privacy /
    LGPD compliance win: users can be sure their old denúncias don't
    linger indefinitely.
    """
    while True:
        try:
            await asyncio.sleep(86400)  # every 24h
            from moderation import prune_expired_reports
            deleted = await asyncio.to_thread(prune_expired_reports, 2000)
            if deleted:
                logger.info("reports janitor pruned %d expired reports", deleted)
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.warning("reports janitor error: %s", e)


@app.on_event("startup")
async def _on_startup():
    await _load_stats_from_mongo()
    global _stats_flush_task, _popular_warmer_task, _streak_reminder_task, _streak_in_app_reminder_task, _auto_freeze_task, _rate_limits_janitor_task, _notifications_janitor_task, _reports_janitor_task
    _stats_flush_task = asyncio.create_task(_stats_flush_loop())
    _popular_warmer_task = asyncio.create_task(_popular_cache_warmer())
    _streak_reminder_task = asyncio.create_task(_streak_at_risk_reminder())
    _streak_in_app_reminder_task = asyncio.create_task(_streak_at_risk_in_app_reminder())
    _auto_freeze_task = asyncio.create_task(_auto_freeze_streaks())
    _rate_limits_janitor_task = asyncio.create_task(_rate_limits_janitor())
    _notifications_janitor_task = asyncio.create_task(_notifications_janitor())
    _reports_janitor_task = asyncio.create_task(_reports_janitor())


@app.on_event("shutdown")
async def shutdown_db_client():
    global _stats_flush_task, _popular_warmer_task, _streak_reminder_task, _streak_in_app_reminder_task, _auto_freeze_task, _rate_limits_janitor_task, _notifications_janitor_task, _reports_janitor_task
    for t in (_stats_flush_task, _popular_warmer_task, _streak_reminder_task, _streak_in_app_reminder_task, _auto_freeze_task, _rate_limits_janitor_task, _notifications_janitor_task, _reports_janitor_task):
        if t is not None:
            t.cancel()
            try:
                await t
            except Exception:
                pass
    # final flush so we don't lose the last batch of counters
    await _flush_stats_to_mongo()
    client.close()
