"""
Dynamic Open-Graph image for the curator streak page.

  GET /api/curators/{username}/streak-og.png?weeks=12

Renders a 1200x630 PNG summarising the curator's current streak, best streak,
favourite total, and a weekly-publication bar chart. Cached in-memory for
10 minutes per (uid, weeks) to survive social-media crawlers hitting the URL
repeatedly.
"""
from __future__ import annotations
import io
import logging
import time
from datetime import datetime, timezone, timedelta
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Response
from PIL import Image, ImageDraw, ImageFont
from google.cloud import firestore

from auth_firebase import fs, USERS_COL, USERNAMES_COL, is_valid_username, normalize_username
from curators import _iso_week_key, _iso_week_start_date, _prev_iso_week_key
from favorite_collections import _parse_iso

logger = logging.getLogger(__name__)
curator_og_router = APIRouter()

POSTS_COL = "curator_posts"

# Cache: key = f"{uid}:{weeks}" -> (png_bytes, timestamp)
_OG_CACHE: dict[str, tuple[bytes, float]] = {}
_OG_CACHE_TTL = 10 * 60  # 10 minutes

# Fonts (bundled with the container)
FONT_BOLD_PATH = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
FONT_REG_PATH  = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"

# Brand colours
BG_TOP    = (36, 37, 42)     # off-dark
BG_BOT    = (66, 20, 22)     # deep brand red
FG        = (251, 251, 251)  # off-white
MUTED     = (200, 200, 210)
ACCENT    = (249, 115, 22)   # orange (streak flame)
ACCENT_DK = (139, 35, 37)    # brand red
MISS      = (140, 140, 150)


def _font(path: str, size: int):
    try:
        return ImageFont.truetype(path, size=size)
    except Exception:
        return ImageFont.load_default()


def _resolve_uid(username: str) -> Optional[str]:
    if not is_valid_username(username)[0]:
        return None
    key = normalize_username(username)
    r = fs.collection(USERNAMES_COL).document(key).get()
    if r.exists:
        return r.get("uid")
    q = (
        fs.collection(USERS_COL)
        .where(filter=firestore.FieldFilter("username", "==", key))
        .limit(1)
    )
    for snap in q.stream():
        return snap.id
    return None


def _build_window(weeks: int) -> list[str]:
    now = datetime.now(timezone.utc)
    key = _iso_week_key(now)
    window: list[str] = []
    for _ in range(weeks):
        window.append(key)
        p = _prev_iso_week_key(key)
        if p is None:
            break
        key = p
    window.reverse()
    return window


def _count_posts_per_week(uid: str, window: list[str]) -> dict[str, int]:
    counts = {k: 0 for k in window}
    if not window:
        return counts
    oldest_start = _iso_week_start_date(window[0])
    q = (
        fs.collection(POSTS_COL)
        .where(filter=firestore.FieldFilter("author_uid", "==", uid))
        .limit(500)
    )
    for snap in q.stream():
        pd = snap.to_dict() or {}
        dt = _parse_iso(pd.get("created_at") or "")
        if not dt or (oldest_start and dt < oldest_start):
            continue
        k = _iso_week_key(dt)
        if k in counts:
            counts[k] += 1
    return counts


def _render_png(user_doc: dict, weeks_window: list[str], counts: dict[str, int]) -> bytes:
    W, H = 1200, 630
    img = Image.new("RGB", (W, H), BG_TOP)
    d = ImageDraw.Draw(img)

    # Diagonal gradient background (simple two-tone via alpha blend)
    overlay = Image.new("RGB", (W, H), BG_BOT)
    mask = Image.new("L", (W, H), 0)
    md = ImageDraw.Draw(mask)
    for y in range(H):
        # linear alpha from 0 (top) to 220 (bottom)
        md.line([(0, y), (W, y)], fill=int(y / H * 220))
    img.paste(overlay, (0, 0), mask)
    d = ImageDraw.Draw(img)

    # Soft top-left accent glow
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-200, -200, 600, 500), fill=(249, 115, 22, 55))
    img.paste(glow, (0, 0), glow)
    d = ImageDraw.Draw(img)

    # Brand strip (top)
    brand_font = _font(FONT_BOLD_PATH, 26)
    d.text((60, 44), "KARABOUDJAN.ART", font=brand_font, fill=FG)
    d.text((60, 78), "Curador em destaque", font=_font(FONT_REG_PATH, 18), fill=MUTED)

    # Name + handle
    name = user_doc.get("name") or user_doc.get("username") or "Curador"
    handle = user_doc.get("username") or ""
    name_font = _font(FONT_BOLD_PATH, 60)
    handle_font = _font(FONT_REG_PATH, 26)
    d.text((60, 140), name[:32], font=name_font, fill=FG)
    if handle:
        d.text((60, 214), f"@{handle}", font=handle_font, fill=MUTED)

    # Stats row (big streak numbers)
    current = int(user_doc.get("posts_streak_weeks") or 0)
    best = int(user_doc.get("posts_streak_best") or 0)
    fav_total = int(user_doc.get("favorite_score_total") or 0)

    stats_y = 268
    stat_font_num = _font(FONT_BOLD_PATH, 84)
    stat_font_lbl = _font(FONT_REG_PATH, 20)
    stat_font_ico = _font(FONT_BOLD_PATH, 36)

    def draw_stat(x, icon, num, label, color=ACCENT):
        d.text((x, stats_y - 6), icon, font=stat_font_ico, fill=color)
        d.text((x + 54, stats_y - 14), str(num), font=stat_font_num, fill=FG)
        d.text((x + 54, stats_y + 76), label, font=stat_font_lbl, fill=MUTED)

    draw_stat(60, "*", current, "SEMANAS ATUAIS", ACCENT)
    draw_stat(440, "^", best, "MELHOR SEQUÊNCIA", (250, 204, 21))
    draw_stat(820, "+", fav_total, "FAVORITOS TOTAIS", (239, 68, 68))

    # Chart panel background
    panel_x, panel_y = 60, 420
    panel_w, panel_h = W - 120, 160
    panel = Image.new("RGBA", (panel_w, panel_h), (255, 255, 255, 18))
    img.paste(panel, (panel_x, panel_y), panel)
    d = ImageDraw.Draw(img)

    # Chart bars
    n = len(weeks_window)
    if n > 0:
        max_c = max(1, max(counts[k] for k in weeks_window))
        gap = 8
        bar_area_w = panel_w - 40  # padding 20 each side
        bar_w = max(6, (bar_area_w - gap * (n - 1)) // n)
        base_y = panel_y + panel_h - 24
        top_y = panel_y + 24
        max_bar_h = base_y - top_y
        x0 = panel_x + 20
        for i, k in enumerate(weeks_window):
            c = counts.get(k, 0)
            if c > 0:
                h = max(8, int(c / max_c * max_bar_h))
                color = ACCENT_DK if i == n - 1 else ACCENT
            else:
                h = 6
                color = MISS
            x = x0 + i * (bar_w + gap)
            d.rounded_rectangle(
                [x, base_y - h, x + bar_w, base_y],
                radius=4, fill=color,
            )

    # Chart label
    d.text(
        (panel_x + 12, panel_y - 32),
        f"HISTÓRICO SEMANAL · ÚLTIMAS {n} SEMANAS",
        font=_font(FONT_BOLD_PATH, 18), fill=MUTED,
    )

    # Bottom URL
    d.text(
        (60, H - 44),
        "karaboudjan.art",
        font=_font(FONT_BOLD_PATH, 20), fill=FG,
    )
    d.text(
        (W - 380, H - 44),
        "Compartilhe seu streak.",
        font=_font(FONT_REG_PATH, 18), fill=MUTED,
    )

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


@curator_og_router.get("/curators/{username}/streak-og.png")
async def curator_streak_og(
    username: str,
    weeks: int = Query(12, ge=4, le=24),
):
    uid = _resolve_uid(username)
    if not uid:
        raise HTTPException(status_code=404, detail="not_found")
    snap = fs.collection(USERS_COL).document(uid).get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")

    cache_key = f"{uid}:{weeks}"
    now = time.time()
    hit = _OG_CACHE.get(cache_key)
    if hit and (now - hit[1]) < _OG_CACHE_TTL:
        png = hit[0]
    else:
        window = _build_window(weeks)
        counts = _count_posts_per_week(uid, window)
        try:
            png = _render_png(snap.to_dict() or {}, window, counts)
        except Exception as e:
            logger.exception("streak-og render failed: %s", e)
            raise HTTPException(status_code=500, detail="render_failed")
        _OG_CACHE[cache_key] = (png, now)
        # Simple LRU-ish prune
        if len(_OG_CACHE) > 200:
            oldest = min(_OG_CACHE.items(), key=lambda kv: kv[1][1])[0]
            _OG_CACHE.pop(oldest, None)

    return Response(
        content=png,
        media_type="image/png",
        headers={
            "Cache-Control": "public, max-age=600",
            "Content-Disposition": f'inline; filename="{username}-streak.png"',
        },
    )


__all__ = ["curator_og_router"]


# ---------------------------------------------------------------------------
# Access-streak OG image — "Compartilhar minha ofensiva"
# ---------------------------------------------------------------------------
_STREAK_OG_CACHE: dict[str, tuple[bytes, float]] = {}
_STREAK_OG_TTL   = 5 * 60  # 5 min — user pings might bump values quickly


def _render_streak_png(profile: dict, username: str) -> bytes:
    W, H = 1200, 630
    current = int(profile.get("access_streak_current") or 0)
    longest = int(profile.get("access_streak_longest") or 0)
    name = str(profile.get("name") or username)

    # Background — dark warm gradient (orange top → deep red bottom) so the
    # 🔥 metaphor lands even before the eyes catch the text.
    img = Image.new("RGB", (W, H), (18, 18, 24))
    top    = Image.new("RGB", (W, H), (255, 132, 61))   # ff843d
    bottom = Image.new("RGB", (W, H), (76, 22, 24))     # 4C1618
    mask   = Image.new("L", (W, H), 0)
    md = ImageDraw.Draw(mask)
    for y in range(H):
        md.line([(0, y), (W, y)], fill=int(255 * (y / H)))
    img.paste(top, (0, 0))
    img.paste(bottom, (0, 0), mask)
    d = ImageDraw.Draw(img)

    # Subtle overlay to darken bottom for text readability
    dark = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    dd = ImageDraw.Draw(dark)
    for y in range(H):
        alpha = int(80 * (y / H))
        dd.line([(0, y), (W, y)], fill=(0, 0, 0, alpha))
    img.paste(dark, (0, 0), dark)
    d = ImageDraw.Draw(img)

    # Left column — flame + big number
    flame_x, flame_y = 90, 200
    # Draw a stylised flame using triangles (avoids emoji font issues).
    d.polygon([(flame_x + 60, flame_y),  (flame_x + 120, flame_y + 130),
               (flame_x + 100, flame_y + 200), (flame_x + 60, flame_y + 170),
               (flame_x + 20, flame_y + 200), (flame_x, flame_y + 130)],
              fill=(255, 210, 100))
    d.polygon([(flame_x + 60, flame_y + 60), (flame_x + 90, flame_y + 130),
               (flame_x + 80, flame_y + 170), (flame_x + 60, flame_y + 155),
               (flame_x + 40, flame_y + 170), (flame_x + 30, flame_y + 130)],
              fill=(255, 120, 40))

    # Big number
    num_font = _font(FONT_BOLD_PATH, 260)
    d.text((240, 155), str(current), font=num_font, fill=FG)
    label_font = _font(FONT_BOLD_PATH, 48)
    unit = "dia" if current == 1 else "dias"
    d.text((240, 430), f"{unit} de ofensiva", font=label_font, fill=(255, 210, 130))

    # Right column — record + user handle
    right_x = 720
    d.text((right_x, 155),
           "RECORDE PESSOAL",
           font=_font(FONT_BOLD_PATH, 26), fill=(255, 200, 140))
    d.text((right_x, 195),
           f"{longest}", font=_font(FONT_BOLD_PATH, 140), fill=FG)
    d.text((right_x, 350),
           f"{'dia' if longest == 1 else 'dias'} consecutivos",
           font=_font(FONT_REG_PATH, 32), fill=MUTED)

    # Divider
    d.line([(right_x, 415), (right_x + 380, 415)], fill=(255, 255, 255, 60), width=2)
    d.text((right_x, 435),
           name if len(name) <= 22 else name[:20] + "…",
           font=_font(FONT_BOLD_PATH, 38), fill=FG)
    d.text((right_x, 490),
           f"@{username}", font=_font(FONT_REG_PATH, 26), fill=(255, 210, 140))

    # Footer
    d.text((90, H - 60),
           "karaboudjan.art", font=_font(FONT_BOLD_PATH, 24), fill=FG)
    d.text((W - 360, H - 58),
           "Junte-se à leitura diária.",
           font=_font(FONT_REG_PATH, 22), fill=(255, 220, 180))

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


@curator_og_router.get("/users/{username}/access-streak-og.png")
async def user_access_streak_og(username: str):
    """PNG 1200x630 com a ofensiva atual + recorde do usuário.
    Cache 5 min por username."""
    uid = _resolve_uid(username)
    if not uid:
        raise HTTPException(status_code=404, detail="not_found")
    snap = fs.collection(USERS_COL).document(uid).get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    profile = snap.to_dict() or {}

    now = time.time()
    hit = _STREAK_OG_CACHE.get(uid)
    if hit and (now - hit[1]) < _STREAK_OG_TTL:
        png = hit[0]
    else:
        try:
            png = _render_streak_png(profile, profile.get("username") or username)
        except Exception as e:
            logger.exception("access-streak-og render failed: %s", e)
            raise HTTPException(status_code=500, detail="render_failed")
        _STREAK_OG_CACHE[uid] = (png, now)
        if len(_STREAK_OG_CACHE) > 200:
            oldest = min(_STREAK_OG_CACHE.items(), key=lambda kv: kv[1][1])[0]
            _STREAK_OG_CACHE.pop(oldest, None)

    return Response(
        content=png,
        media_type="image/png",
        headers={
            "Cache-Control": "public, max-age=300",
            "Content-Disposition": f'inline; filename="{username}-ofensiva.png"',
        },
    )
