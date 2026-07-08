"""Dynamic XML sitemap for search engines.

Exposes `GET /api/sitemap.xml` — a valid sitemaps.org XML document that
lists:

  * The homepage + evergreen static pages (about, gallery, curators,
    library, hall of fame, transparency, contact).
  * Every non-banned public curator (`/pages/profile.html?u=<user>`).
  * Every non-deleted / non-archived publication post (`/pages/post.html`).
  * Every non-private collection (`/pages/collection.html`).

Google, Bing, and DuckDuckGo consume this feed to discover pages. The
`Sitemap:` directive in `/robots.txt` (served statically from the
frontend root) points crawlers here.

## Design notes

- **Limits**: sitemap protocol caps a single XML at 50k URLs / 50 MB.
  We're nowhere near that yet. If we grow past ~10k entries we should
  split into `sitemap-users.xml` + `sitemap-posts.xml` + a sitemap index.
- **Caching**: response is memoised for 1h in-process. Cheap Firestore
  query cost, but avoids hammering the read budget from crawlers that
  poll aggressively.
- **Absolute URLs**: like the OG endpoints, we honour X-Forwarded-* so
  the URLs point to the public host, not the internal cluster.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from typing import Iterator, Optional

from fastapi import APIRouter, Request, Response

from auth_firebase import fs

logger = logging.getLogger(__name__)

sitemap_router = APIRouter()

USERS_COL = "Users"
POSTS_COL = "curator_posts"
COLLECTIONS_COL = "favorite_collections"

# Static evergreen pages — updated once a month unless the marketing
# copy changes. `changefreq` and `priority` are hints, not commands.
STATIC_PAGES: list[tuple[str, str, str]] = [
    # (path, changefreq, priority)
    ("/",                           "daily",   "1.0"),
    ("/pages/about.html",           "monthly", "0.6"),
    ("/pages/gallery.html",         "daily",   "0.9"),
    ("/pages/curators.html",        "daily",   "0.9"),
    ("/pages/library.html",         "weekly",  "0.7"),
    ("/pages/hall-of-fame.html",    "daily",   "0.8"),
    ("/pages/transparency.html",    "monthly", "0.4"),
    ("/pages/contact.html",         "monthly", "0.4"),
]

# In-process cache: {base_url: (xml_bytes, generated_at_epoch)}
_CACHE: dict[str, tuple[bytes, float]] = {}
_CACHE_TTL_SEC = 3600  # 1h
_MAX_URLS_PER_KIND = 5000  # safety cap


def _abs_base(request: Request) -> str:
    fwd_host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    fwd_proto = request.headers.get("x-forwarded-proto") or request.url.scheme or "https"
    return f"{fwd_proto}://{fwd_host}".rstrip("/")


def _iso(dt: Optional[datetime | str]) -> str:
    """Return `YYYY-MM-DD` for a Firestore timestamp / iso string / None."""
    if not dt:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if isinstance(dt, str):
        return dt[:10]
    try:
        return dt.strftime("%Y-%m-%d")
    except Exception:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _escape(s: str) -> str:
    """XML-safe escape. `<`, `>`, `&`, `'`, `"` — enough for URLs."""
    return (
        (s or "")
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def _iter_public_users() -> Iterator[dict]:
    """Yield every non-banned user doc that has a username. No `order_by` on
    Firestore side (composite index avoided) — post-filter in Python and
    accept the higher read cost for the sitemap use-case (cached 1h)."""
    try:
        q = fs.collection(USERS_COL).limit(_MAX_URLS_PER_KIND)
        for snap in q.stream():
            d = snap.to_dict() or {}
            if not d.get("username"):
                continue
            if d.get("banned"):
                continue
            if d.get("suspended_until"):
                continue
            yield d
    except Exception as e:
        logger.warning("sitemap users query failed: %s", e)


def _iter_public_posts() -> Iterator[dict]:
    """Publication posts that are live (not deleted, not archived). No
    Firestore-side ordering — avoids composite-index requirements."""
    try:
        q = fs.collection(POSTS_COL).limit(_MAX_URLS_PER_KIND)
        for snap in q.stream():
            d = snap.to_dict() or {}
            if d.get("kind") not in (None, "publication"):
                # We only surface publication-style posts (long-form).
                # `kind` is either absent (legacy) or the string "publication".
                continue
            if d.get("deleted_at") or d.get("archived"):
                continue
            d["_id"] = snap.id
            yield d
    except Exception as e:
        logger.warning("sitemap posts query failed: %s", e)


def _iter_public_collections() -> Iterator[dict]:
    """Non-private, non-empty collections."""
    try:
        q = fs.collection(COLLECTIONS_COL).limit(_MAX_URLS_PER_KIND)
        for snap in q.stream():
            d = snap.to_dict() or {}
            if d.get("is_private"):
                continue
            items = d.get("items") or []
            if not items:
                continue
            d["_id"] = snap.id
            yield d
    except Exception as e:
        logger.warning("sitemap collections query failed: %s", e)


def _build_xml(base: str) -> bytes:
    """Compose the full sitemap document as UTF-8 bytes."""
    now_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    parts: list[str] = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ]

    def _url(loc: str, lastmod: str, changefreq: str, priority: str) -> None:
        parts.append("  <url>")
        parts.append(f"    <loc>{_escape(loc)}</loc>")
        parts.append(f"    <lastmod>{lastmod}</lastmod>")
        parts.append(f"    <changefreq>{changefreq}</changefreq>")
        parts.append(f"    <priority>{priority}</priority>")
        parts.append("  </url>")

    # 1) Static evergreen pages.
    for path, freq, prio in STATIC_PAGES:
        _url(f"{base}{path}", now_date, freq, prio)

    # 2) Public curator profiles.
    for u in _iter_public_users():
        username = u.get("username")
        lastmod = _iso(u.get("last_login_at") or u.get("updated_at") or u.get("created_at"))
        # Ativo recentemente = higher priority; nunca logou = lower.
        prio = "0.8" if u.get("access_streak_current", 0) >= 3 else "0.6"
        _url(f"{base}/pages/profile.html?u={username}", lastmod, "weekly", prio)

    # 3) Publications.
    for p in _iter_public_posts():
        pid = p["_id"]
        lastmod = _iso(p.get("updated_at") or p.get("created_at"))
        # Official curation posts get the top slot.
        prio = "0.9" if p.get("is_official") else "0.7"
        _url(f"{base}/pages/post.html?id={pid}", lastmod, "monthly", prio)

    # 4) Public collections.
    for c in _iter_public_collections():
        cid = c["_id"]
        lastmod = _iso(c.get("updated_at") or c.get("created_at"))
        _url(f"{base}/pages/collection.html?id={cid}", lastmod, "weekly", "0.6")

    parts.append("</urlset>")
    parts.append("")
    return "\n".join(parts).encode("utf-8")


@sitemap_router.get("/sitemap.xml", include_in_schema=False)
async def sitemap_xml(request: Request):
    """XML sitemap consumed by Google/Bing/DuckDuckGo crawlers.

    Cached 1h in-process — regenerated on the next request after TTL
    expires. If the build fails we still return a 200 with just the
    static pages, so crawlers never see a broken sitemap."""
    base = _abs_base(request)
    now = time.time()
    hit = _CACHE.get(base)
    if hit and (now - hit[1]) < _CACHE_TTL_SEC:
        xml = hit[0]
    else:
        try:
            xml = _build_xml(base)
        except Exception as e:
            logger.exception("sitemap build failed: %s", e)
            # Minimal fallback: only static pages. Crawlers still see valid XML.
            parts = [
                '<?xml version="1.0" encoding="UTF-8"?>',
                '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
            ]
            for path, freq, prio in STATIC_PAGES:
                parts += [
                    "  <url>",
                    f"    <loc>{_escape(base + path)}</loc>",
                    f"    <changefreq>{freq}</changefreq>",
                    f"    <priority>{prio}</priority>",
                    "  </url>",
                ]
            parts += ["</urlset>", ""]
            xml = "\n".join(parts).encode("utf-8")
        _CACHE[base] = (xml, now)

    return Response(
        content=xml,
        media_type="application/xml; charset=utf-8",
        headers={"Cache-Control": "public, max-age=3600"},
    )


__all__ = ["sitemap_router"]
