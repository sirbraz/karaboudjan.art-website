from fastapi import FastAPI, APIRouter, HTTPException, Query, Request
from fastapi.responses import Response
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
import os
import logging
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

# Rate limit — sliding window per client IP
IMG_RATE_LIMIT = int(os.environ.get("IMG_RATE_LIMIT", "60"))   # requests
IMG_RATE_WINDOW = int(os.environ.get("IMG_RATE_WINDOW", "60"))  # seconds

# In-memory metrics (reset on process restart)
_img_stats = {"hits": 0, "misses": 0}
_ip_hits: dict[str, deque] = {}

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
    - Returns strong HTTP caching headers.
    - Rate-limited per client IP (`IMG_RATE_LIMIT` req / `IMG_RATE_WINDOW` s).
    """
    _check_rate_limit(_client_ip(request))

    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(status_code=400, detail="Invalid url")

    key = _cache_key(url, w, q)
    bin_path, meta_path = _cache_paths(key)

    # Serve from disk cache if available
    if bin_path.exists() and meta_path.exists():
        try:
            content_type = meta_path.read_text(encoding="utf-8").strip() or "image/jpeg"
            data = bin_path.read_bytes()
            _img_stats["hits"] += 1
            return Response(
                content=data,
                media_type=content_type,
                headers={
                    "Cache-Control": "public, max-age=604800, immutable",
                    "X-Img-Proxy-Cache": "HIT",
                },
            )
        except Exception:
            pass  # corrupt cache entry -> refetch

    _img_stats["misses"] += 1

    headers = {
        "User-Agent": BROWSER_UA,
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,pt-BR;q=0.8,pt;q=0.7",
    }

    try:
        async with httpx.AsyncClient(timeout=IMG_FETCH_TIMEOUT, follow_redirects=True) as hc:
            resp = await hc.get(url, headers=headers)
    except httpx.HTTPError as e:
        raise HTTPException(status_code=502, detail=f"Upstream fetch failed: {e.__class__.__name__}")

    if resp.status_code >= 400:
        raise HTTPException(status_code=resp.status_code, detail="Upstream error")

    data = resp.content
    if len(data) > IMG_MAX_BYTES:
        raise HTTPException(status_code=413, detail="Image too large")

    content_type = _guess_content_type(url, resp.headers.get("content-type"))
    if not content_type:
        raise HTTPException(status_code=415, detail="Upstream is not an image")

    if w or q:
        try:
            data, content_type = _resize_bytes(data, w or 4096, q or 80, content_type)
        except Exception as e:
            logger.warning("Resize failed for %s: %s", url, e)

    # Persist to disk cache (best-effort)
    try:
        bin_path.write_bytes(data)
        meta_path.write_text(content_type, encoding="utf-8")
    except Exception as e:
        logger.warning("Cache write failed: %s", e)

    return Response(
        content=data,
        media_type=content_type,
        headers={
            "Cache-Control": "public, max-age=604800, immutable",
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

    return {
        "hits": _img_stats["hits"],
        "misses": _img_stats["misses"],
        "hit_ratio": round(hit_ratio, 4),
        "cached_files": cached_files,
        "cache_bytes": cache_bytes,
        "cache_dir": str(IMG_CACHE_DIR),
        "rate_limit": {
            "requests": IMG_RATE_LIMIT,
            "window_seconds": IMG_RATE_WINDOW,
            "tracked_ips": len(_ip_hits),
        },
    }


# Include the router in the main app
app.include_router(api_router)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=os.environ.get('CORS_ORIGINS', '*').split(','),
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("shutdown")
async def shutdown_db_client():
    client.close()
