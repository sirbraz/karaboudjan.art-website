"""
Dynamic Open-Graph share preview for user collections.

Exposes two endpoints:
    GET /api/collections/{col_id}/og.png     → 1200x630 PNG for social crawlers
    GET /api/collections/{col_id}/share      → HTML shim with OG meta tags,
                                               redirects real users to the
                                               actual collection page.

Curators copy the /share URL from the collection page ("Copiar link" button).
When pasted in WhatsApp / Twitter / Slack, the crawler fetches the /share URL
and reads the OG tags → renders a rich preview with the collection cover +
name + item count. Human visitors get a meta-refresh to /pages/collection.html.

Cover strategy for the PNG:
    - If collection.cover_image is set → use that single image (center-crop).
    - Otherwise render a 2x2 mosaic of the first up-to-4 item post covers.
    - If less than 4 posts have covers, fall back to a hue-hashed gradient
      tile with the item title so the mosaic still looks intentional.
"""
from __future__ import annotations
import hashlib
import io
import logging
import time
from pathlib import Path
from typing import Optional

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import HTMLResponse
from PIL import Image, ImageDraw, ImageFont
from google.cloud import firestore

from auth_firebase import fs, USERS_COL

logger = logging.getLogger(__name__)
collection_og_router = APIRouter()

COL_COL = "favorite_collections"
POSTS_COL = "curator_posts"

# Cache: key -> (png_bytes, timestamp)
_OG_CACHE: dict[str, tuple[bytes, float]] = {}
_OG_CACHE_TTL = 10 * 60  # 10 minutes

FONT_BOLD_PATH = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
FONT_REG_PATH  = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"

# Local storage roots (mirrors user_uploads.py defaults)
COLLECTION_COVER_DIR = Path("/app/backend/.collection_covers")
POST_COVER_DIR = Path("/app/backend/.post_covers")

BG_TOP = (36, 37, 42)
BG_BOT = (10, 30, 45)
FG = (251, 251, 251)
MUTED = (200, 200, 210)
ACCENT = (0, 136, 169)


def _font(path: str, size: int):
    try:
        return ImageFont.truetype(path, size=size)
    except Exception:
        return ImageFont.load_default()


def _hue_from_seed(seed: str) -> tuple[int, int, int]:
    h = int(hashlib.md5(seed.encode()).hexdigest()[:6], 16)
    r = (h >> 16) & 0xFF
    g = (h >> 8) & 0xFF
    b = h & 0xFF
    # Bias toward brand palette by mixing with brand accent
    return ((r + 0x00) // 2, (g + 0x88) // 2, (b + 0xA9) // 2)


def _load_local_cover(url: str) -> Optional[bytes]:
    """When cover_image is a local /api/... path we can read the file
    directly without going over the network."""
    if not url:
        return None
    if url.startswith("/api/collections/covers/"):
        p = COLLECTION_COVER_DIR / url.rsplit("/", 1)[-1]
    elif url.startswith("/api/posts/covers/"):
        p = POST_COVER_DIR / url.rsplit("/", 1)[-1]
    else:
        return None
    try:
        return p.read_bytes() if p.exists() else None
    except Exception:
        return None


def _fetch_image(url: str) -> Optional[Image.Image]:
    if not url:
        return None
    try:
        raw = _load_local_cover(url)
        if raw is None:
            # External URL — fetch with a short timeout so a broken image
            # doesn't stall the whole OG render.
            with httpx.Client(timeout=6.0, follow_redirects=True,
                              headers={"User-Agent": "KaraboudjanOG/1.0"}) as c:
                r = c.get(url)
                if r.status_code != 200:
                    return None
                raw = r.content
        img = Image.open(io.BytesIO(raw))
        img.load()
        if img.mode != "RGB":
            img = img.convert("RGB")
        return img
    except Exception as e:
        logger.warning("OG image fetch failed for %s: %s", url, e)
        return None


def _center_crop_to(img: Image.Image, w: int, h: int) -> Image.Image:
    """Center-crop then resize to fit exactly (w,h) preserving aspect ratio."""
    iw, ih = img.size
    src_ratio = iw / max(1, ih)
    dst_ratio = w / h
    if src_ratio > dst_ratio:
        # image is wider — crop horizontally
        new_w = int(ih * dst_ratio)
        left = (iw - new_w) // 2
        img = img.crop((left, 0, left + new_w, ih))
    else:
        new_h = int(iw / dst_ratio)
        top = (ih - new_h) // 2
        img = img.crop((0, top, iw, top + new_h))
    return img.resize((w, h), Image.LANCZOS)


def _build_cover_panel(collection: dict, item_docs: list[dict], size: int) -> Image.Image:
    """Return an RGB image of shape (size, size) that represents the
    collection cover. Custom cover wins; otherwise 2x2 mosaic."""
    custom = collection.get("cover_image")
    if custom:
        img = _fetch_image(custom)
        if img is not None:
            return _center_crop_to(img, size, size)

    # Mosaic fallback — up to 4 tiles
    covers = []
    for pd in item_docs[:4]:
        c = pd.get("cover_image")
        img = _fetch_image(c) if c else None
        covers.append((img, pd))

    # If NO tiles at all → hue-hash gradient with collection name
    if not any(img for img, _ in covers):
        panel = Image.new("RGB", (size, size), _hue_from_seed(collection.get("name") or "coleção"))
        pd = ImageDraw.Draw(panel)
        # Diagonal darken toward bottom-right
        overlay = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)
        od.polygon(
            [(0, size), (size, 0), (size, size)],
            fill=(0, 0, 0, 90),
        )
        panel.paste(overlay, (0, 0), overlay)
        return panel

    panel = Image.new("RGB", (size, size), (30, 30, 34))
    half = size // 2
    positions = [(0, 0), (half, 0), (0, half), (half, half)]

    # If we have fewer than 4 items, pad the mosaic with hue-hashed tiles
    # derived from the collection name so empty slots don't look broken.
    # A `_padding=True` marker on the dict switches to a subtle gradient
    # (no big initial letter) so the panel keeps focus on the real covers.
    while len(covers) < 4:
        covers.append((None, {
            "title": (collection.get("name") or "k") + f"·{len(covers)}",
            "_padding": True,
        }))

    for (img, pd), (x, y) in zip(covers, positions):
        if img is not None:
            tile = _center_crop_to(img, half, half)
            panel.paste(tile, (x, y))
        else:
            seed = (pd.get("title") or pd.get("author_username") or "k") if pd else "k"
            tile = Image.new("RGB", (half, half), _hue_from_seed(seed))
            # Soft diagonal darken for depth
            overlay = Image.new("RGBA", (half, half), (0, 0, 0, 0))
            od = ImageDraw.Draw(overlay)
            od.polygon([(0, half), (half, 0), (half, half)], fill=(0, 0, 0, 60))
            tile.paste(overlay, (0, 0), overlay)

            if not pd.get("_padding"):
                # Real item without a cover → show first letter as anchor
                td = ImageDraw.Draw(tile)
                initial = (pd.get("title") or pd.get("author_username") or "?").strip()[:1].upper()
                font = _font(FONT_BOLD_PATH, 80)
                bbox = td.textbbox((0, 0), initial, font=font)
                tw = bbox[2] - bbox[0]
                th = bbox[3] - bbox[1]
                td.text(((half - tw) // 2, (half - th) // 2 - 6), initial, font=font,
                        fill=(255, 255, 255, 200))
            panel.paste(tile, (x, y))
    return panel


def _fit_text(d: ImageDraw.ImageDraw, text: str, font_path: str, max_size: int,
              min_size: int, max_width: int) -> tuple[ImageFont.FreeTypeFont, str]:
    """Shrink font until text fits within max_width; if even min_size overflows,
    truncate with an ellipsis."""
    for size in range(max_size, min_size - 1, -4):
        font = _font(font_path, size)
        w = d.textlength(text, font=font)
        if w <= max_width:
            return font, text
    font = _font(font_path, min_size)
    # Truncate
    s = text
    while d.textlength(s + "…", font=font) > max_width and len(s) > 1:
        s = s[:-1]
    return font, (s + "…")


def _render_png(collection: dict, owner: dict, item_docs: list[dict]) -> bytes:
    W, H = 1200, 630
    img = Image.new("RGB", (W, H), BG_TOP)

    # Gradient background top→bottom
    overlay = Image.new("RGB", (W, H), BG_BOT)
    mask = Image.new("L", (W, H), 0)
    md = ImageDraw.Draw(mask)
    for y in range(H):
        md.line([(0, y), (W, y)], fill=int(y / H * 210))
    img.paste(overlay, (0, 0), mask)
    d = ImageDraw.Draw(img)

    # Accent glow bottom-left
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-260, H - 380, 500, H + 260), fill=(0, 136, 169, 55))
    img.paste(glow, (0, 0), glow)
    d = ImageDraw.Draw(img)

    # Cover panel (left side, 500x500 square)
    cover = _build_cover_panel(collection, item_docs, size=500)
    cover_x = 60
    cover_y = (H - 500) // 2
    # Rounded corners via mask
    cmask = Image.new("L", (500, 500), 0)
    ImageDraw.Draw(cmask).rounded_rectangle((0, 0, 500, 500), radius=28, fill=255)
    img.paste(cover, (cover_x, cover_y), cmask)

    # Right-side text column
    txt_x = cover_x + 500 + 56
    txt_w = W - txt_x - 60

    # Brand strip
    d.text((txt_x, 60), "KARABOUDJAN.ART", font=_font(FONT_BOLD_PATH, 22), fill=ACCENT)
    d.text((txt_x, 92), "COLEÇÃO", font=_font(FONT_BOLD_PATH, 16), fill=MUTED)

    # Collection name (wrap into up to 2 lines)
    name = collection.get("name") or "Coleção"
    name_font, name_line1 = _fit_text(d, name, FONT_BOLD_PATH, 70, 42, txt_w)
    d.text((txt_x, 140), name_line1, font=name_font, fill=FG)

    # Description (up to 2 short lines)
    desc = (collection.get("description") or "").strip()
    if desc:
        desc_font = _font(FONT_REG_PATH, 24)
        max_line = txt_w
        # Very light word-wrap: split on spaces greedy
        words = desc.split()
        line = ""
        y_desc = 240
        lines_used = 0
        for w in words:
            trial = (line + " " + w).strip()
            if d.textlength(trial, font=desc_font) <= max_line:
                line = trial
            else:
                if line:
                    d.text((txt_x, y_desc), line, font=desc_font, fill=MUTED)
                    y_desc += 34
                    lines_used += 1
                    if lines_used >= 2:
                        # Truncate remainder
                        rest = " ".join(words[words.index(w):])
                        while d.textlength(rest + "…", font=desc_font) > max_line and len(rest) > 1:
                            rest = rest[:-1]
                        d.text((txt_x, y_desc), rest + "…", font=desc_font, fill=MUTED)
                        line = ""
                        break
                line = w
        if line and lines_used < 2:
            d.text((txt_x, y_desc), line, font=desc_font, fill=MUTED)

    # Item count + owner (bottom of text col)
    item_count = int(collection.get("item_count") or len(item_docs))
    label = f"{item_count} {'item' if item_count == 1 else 'itens'}"
    d.text((txt_x, H - 180), label.upper(), font=_font(FONT_BOLD_PATH, 22), fill=FG)

    owner_name = (owner.get("name") or owner.get("username") or "Curador").strip()
    handle = owner.get("username") or ""
    d.text((txt_x, H - 132), f"por {owner_name}", font=_font(FONT_BOLD_PATH, 26), fill=FG)
    if handle:
        d.text((txt_x, H - 96), f"@{handle}", font=_font(FONT_REG_PATH, 22), fill=MUTED)

    # Footer URL
    d.text((txt_x, H - 44), "karaboudjan.art", font=_font(FONT_BOLD_PATH, 18), fill=MUTED)

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def _load_collection_and_items(col_id: str) -> tuple[Optional[dict], Optional[dict], list[dict]]:
    """Returns (collection_doc, owner_doc, first_4_item_post_docs).
    All docs are raw dicts (untransformed). Skips hidden posts."""
    from posts import _is_hidden_post

    snap = fs.collection(COL_COL).document(col_id).get()
    if not snap.exists:
        return None, None, []
    doc = snap.to_dict() or {}
    # Never generate an OG for a private collection (URL should not be
    # crawlable/shareable to begin with).
    if doc.get("is_private"):
        return None, None, []
    # Ensure the collection id ends up in the payload (used for links)
    doc["id"] = col_id

    # Load first 4 visible items
    items = doc.get("items") or []
    if not isinstance(items, list):
        items = []
    item_docs: list[dict] = []
    for it in items:
        if len(item_docs) >= 4:
            break
        pid = (it or {}).get("post_id")
        if not pid:
            continue
        ps = fs.collection(POSTS_COL).document(pid).get()
        if not ps.exists:
            continue
        pd = ps.to_dict() or {}
        if _is_hidden_post(pd):
            continue
        item_docs.append(pd)

    # Owner
    owner = None
    uid = doc.get("uid")
    if uid:
        us = fs.collection(USERS_COL).document(uid).get()
        if us.exists:
            owner = us.to_dict() or {}
            owner["uid"] = uid

    # item_count reflects the true count on the doc (may include hidden;
    # we prefer the stored counter if present).
    if "item_count" not in doc:
        doc["item_count"] = len(items)
    return doc, owner, item_docs


@collection_og_router.get("/collections/{col_id}/og.png")
async def collection_og_png(col_id: str, v: Optional[str] = Query(None)):
    """Dynamic OG image. `v` cache-busts (e.g. after cover change).
    Cached in-memory for 10 min per (col_id, v)."""
    cache_key = f"{col_id}:{v or ''}"
    now = time.time()
    hit = _OG_CACHE.get(cache_key)
    if hit and (now - hit[1]) < _OG_CACHE_TTL:
        png = hit[0]
    else:
        collection, owner, items = _load_collection_and_items(col_id)
        if not collection:
            raise HTTPException(status_code=404, detail="not_found")
        try:
            png = _render_png(collection, owner or {}, items)
        except Exception as e:
            logger.exception("collection og render failed: %s", e)
            raise HTTPException(status_code=500, detail="render_failed")
        _OG_CACHE[cache_key] = (png, now)
        if len(_OG_CACHE) > 200:
            oldest = min(_OG_CACHE.items(), key=lambda kv: kv[1][1])[0]
            _OG_CACHE.pop(oldest, None)

    return Response(
        content=png,
        media_type="image/png",
        headers={
            "Cache-Control": "public, max-age=600",
            "Content-Disposition": f'inline; filename="collection-{col_id}.png"',
        },
    )


def _escape_html(s: str) -> str:
    return (s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


@collection_og_router.get("/collections/{col_id}/share", response_class=HTMLResponse)
async def collection_share_html(col_id: str, request: Request):
    """Lightweight HTML page with OG meta tags. Social-media crawlers read
    the tags to render a rich preview; human browsers get a meta-refresh
    to the real collection page."""
    collection, owner, items = _load_collection_and_items(col_id)
    if not collection:
        # Redirect to home for private/not-found — crawlers get a 404
        raise HTTPException(status_code=404, detail="not_found")

    name = collection.get("name") or "Coleção"
    desc = (collection.get("description") or "").strip()
    owner_name = (owner or {}).get("name") or (owner or {}).get("username") or "Curador"
    item_count = int(collection.get("item_count") or len(items))
    item_label = f"{item_count} {'item' if item_count == 1 else 'itens'}"
    fallback_desc = f"Coleção de {owner_name} · {item_label} no Karaboudjan.art"
    og_desc = desc or fallback_desc

    # Resolve the absolute base URL from the request so image URLs are
    # absolute (required by most social crawlers). Prefer X-Forwarded-*
    # so we get the ingress-facing origin, not the internal cluster hostname.
    fwd_host = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
    fwd_proto = request.headers.get("x-forwarded-proto") or ""
    if fwd_host and fwd_proto:
        base = f"{fwd_proto}://{fwd_host}"
    else:
        try:
            base = str(request.base_url).rstrip("/") if request else ""
        except Exception:
            base = ""
    if not base:
        base = "https://karaboudjan.art"
    # base_url ends with "/" so we already stripped; base is scheme+host

    cover_version = (collection.get("cover_image") or "")[-16:] or str(item_count)
    og_image = f"{base}/api/collections/{col_id}/og.png?v={_escape_html(cover_version)}"
    target = f"{base}/pages/collection.html?id={_escape_html(col_id)}"

    title_full = f"{name} — Karaboudjan.art"

    html = f"""<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>{_escape_html(title_full)}</title>
<meta name="description" content="{_escape_html(og_desc)}" />

<!-- Open Graph -->
<meta property="og:type" content="website" />
<meta property="og:site_name" content="Karaboudjan.art" />
<meta property="og:title" content="{_escape_html(name)}" />
<meta property="og:description" content="{_escape_html(og_desc)}" />
<meta property="og:image" content="{og_image}" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:url" content="{target}" />

<!-- Twitter -->
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="{_escape_html(name)}" />
<meta name="twitter:description" content="{_escape_html(og_desc)}" />
<meta name="twitter:image" content="{og_image}" />

<!-- Redirect real users to the actual collection page -->
<meta http-equiv="refresh" content="0;url={target}" />
<link rel="canonical" href="{target}" />
<style>
  body {{ font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: #f7f9fa; color: #24252a; margin: 0; padding: 40px 20px; text-align: center; }}
  a {{ color: #0088A9; }}
  h1 {{ font-family: "Libre Baskerville", Georgia, serif; }}
</style>
</head>
<body>
  <h1>{_escape_html(name)}</h1>
  <p>{_escape_html(og_desc)}</p>
  <p>Redirecionando… <a href="{target}">Clique aqui</a> se não for redirecionado.</p>
</body>
</html>"""
    return HTMLResponse(
        content=html,
        headers={"Cache-Control": "public, max-age=300"},
    )


__all__ = ["collection_og_router"]
