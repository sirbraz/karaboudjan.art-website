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

from fastapi import APIRouter, HTTPException, Query, Request, Response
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


# ---------------------------------------------------------------------------
# Badge Trophy OG — "Compartilhar conquista"
# ---------------------------------------------------------------------------
_BADGE_OG_CACHE: dict[str, tuple[bytes, float]] = {}
_BADGE_OG_TTL = 60 * 60  # 1h — badges rarely change

# Trophy glyphs — restricted to chars that Liberation Sans renders reliably.
# Milestone badges get their numeric threshold (very trophy-like); the rest
# get a symbolic mark. Anything unknown falls through to ★.
BADGE_GLYPH = {
    "verified":       "✓",
    "curator":        "★",
    "first_post":     "1",
    "creator_5":      "5",
    "creator_25":     "25",
    "saver_10":       "10",
    "saver_50":       "50",
    "collector_1":    "1",
    "collector_5":    "5",
    "follower_10":    "10",
    "follower_100":   "100",
    "book_lover":     "♥",
    "streak_hunter":  "★",
}


def _glyph_font_size(glyph: str) -> int:
    # Shrink the font as the number grows so 3-digit values still fit.
    n = len(glyph)
    if n <= 1:
        return 150
    if n == 2:
        return 120
    return 96


def _render_badge_png(profile: dict, username: str, badge: dict, unlocked_ts: Optional[str]) -> bytes:
    W, H = 1200, 630

    # Rich cream background with faint gold vignette — matches the site's
    # trophy-plaque aesthetic. Distinct palette from the streak OG so the
    # two share cards feel like siblings, not clones.
    img = Image.new("RGB", (W, H), (247, 243, 232))
    d = ImageDraw.Draw(img)
    # Radial-ish gold vignette (approximated with many concentric ellipses).
    cx, cy = W // 2, H // 2
    for r in range(700, 100, -40):
        alpha = int(24 * (r / 700))
        ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        od = ImageDraw.Draw(ov)
        od.ellipse((cx - r, cy - int(r * 0.75), cx + r, cy + int(r * 0.75)),
                   fill=(241, 212, 138, alpha))
        img.paste(ov, (0, 0), ov)
    d = ImageDraw.Draw(img)

    # Header ribbon
    d.text((W // 2, 60),
           "CONQUISTA DESBLOQUEADA",
           font=_font(FONT_BOLD_PATH, 26), fill=(180, 140, 54), anchor="mm")
    # Thin gold rule
    d.line([(W // 2 - 200, 92), (W // 2 + 200, 92)], fill=(180, 140, 54), width=2)

    # Medallion — big golden disc with the badge glyph in the center
    medal_r = 130
    mx, my = W // 2, 240
    # Outer ring (dark navy)
    d.ellipse((mx - medal_r - 10, my - medal_r - 10, mx + medal_r + 10, my + medal_r + 10),
              fill=(36, 37, 42))
    # Gold face
    d.ellipse((mx - medal_r, my - medal_r, mx + medal_r, my + medal_r),
              fill=(241, 212, 138))
    # Inner ring highlight
    d.ellipse((mx - medal_r + 14, my - medal_r + 14, mx + medal_r - 14, my + medal_r - 14),
              outline=(180, 140, 54), width=3)
    # Glyph — dynamic size so 1-3 digit numbers fit inside the medallion.
    glyph = BADGE_GLYPH.get(str(badge.get("id")), "★")
    d.text((mx, my + 4), glyph, font=_font(FONT_BOLD_PATH, _glyph_font_size(glyph)),
           fill=(36, 37, 42), anchor="mm")

    # Badge name — big serif
    d.text((W // 2, 415),
           str(badge.get("name") or ""),
           font=_font(FONT_BOLD_PATH, 62), fill=(36, 37, 42), anchor="mm")

    # Description
    desc = str(badge.get("desc") or "")
    if len(desc) > 78:
        desc = desc[:75] + "…"
    d.text((W // 2, 470), desc,
           font=_font(FONT_REG_PATH, 24), fill=(90, 90, 90), anchor="mm")

    # User handle + unlocked date
    tag = f"@{username}"
    if unlocked_ts:
        try:
            dt = datetime.fromisoformat(str(unlocked_ts).replace("Z", "+00:00"))
            months = ["janeiro","fevereiro","março","abril","maio","junho",
                      "julho","agosto","setembro","outubro","novembro","dezembro"]
            tag = f"@{username}  ·  desde {months[dt.month - 1]} de {dt.year}"
        except ValueError:
            pass
    d.text((W // 2, 525), tag,
           font=_font(FONT_BOLD_PATH, 26), fill=(139, 35, 37), anchor="mm")

    # Footer
    d.text((60, H - 44),
           "karaboudjan.art",
           font=_font(FONT_BOLD_PATH, 20), fill=(36, 37, 42))
    d.text((W - 340, H - 42),
           "Colecione suas conquistas.",
           font=_font(FONT_REG_PATH, 18), fill=(120, 100, 60))

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


@curator_og_router.get("/users/{username}/badges/{badge_id}/trophy-og.png")
async def user_badge_trophy_og(username: str, badge_id: str):
    """PNG 1200x630 do troféu de uma conquista desbloqueada pelo usuário.

    Requer que a conquista esteja ativa em `Users/{uid}.badges_unlocked`.
    A data mostrada vem de `badge_unlock_history` (quando existe) ou fica
    apenas com o handle. Cache 1h por (uid, badge_id).
    """
    from badges import BADGE_BY_ID
    badge = BADGE_BY_ID.get(badge_id)
    if not badge:
        raise HTTPException(status_code=404, detail="badge_not_found")

    uid = _resolve_uid(username)
    if not uid:
        raise HTTPException(status_code=404, detail="not_found")
    snap = fs.collection(USERS_COL).document(uid).get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    profile = snap.to_dict() or {}

    unlocked = set(profile.get("badges_unlocked") or [])
    # `verified` and `curator` are auto-badges represented via the
    # user's `verified`/`curator` fields, not the unlocked list.
    if badge_id == "verified" and not profile.get("verified"):
        raise HTTPException(status_code=404, detail="badge_not_unlocked")
    if badge_id == "curator" and not profile.get("curator"):
        raise HTTPException(status_code=404, detail="badge_not_unlocked")
    if badge_id not in unlocked and badge_id not in ("verified", "curator"):
        raise HTTPException(status_code=404, detail="badge_not_unlocked")

    # Find unlock timestamp from the rolling history if present.
    unlocked_ts = None
    for entry in (profile.get("badge_unlock_history") or []):
        if entry.get("badge_id") == badge_id:
            unlocked_ts = entry.get("ts")
            break

    cache_key = f"{uid}:{badge_id}"
    now = time.time()
    hit = _BADGE_OG_CACHE.get(cache_key)
    if hit and (now - hit[1]) < _BADGE_OG_TTL:
        png = hit[0]
    else:
        try:
            png = _render_badge_png(profile, profile.get("username") or username, badge, unlocked_ts)
        except Exception as e:
            logger.exception("badge-og render failed: %s", e)
            raise HTTPException(status_code=500, detail="render_failed")
        _BADGE_OG_CACHE[cache_key] = (png, now)
        if len(_BADGE_OG_CACHE) > 400:
            oldest = min(_BADGE_OG_CACHE.items(), key=lambda kv: kv[1][1])[0]
            _BADGE_OG_CACHE.pop(oldest, None)

    return Response(
        content=png,
        media_type="image/png",
        headers={
            "Cache-Control": "public, max-age=3600",
            "Content-Disposition": f'inline; filename="{username}-{badge_id}-conquista.png"',
        },
    )


# ---------------------------------------------------------------------------
# Social sharing HTML — Open Graph landing pages for user profiles
# ---------------------------------------------------------------------------
# The frontend is served statically by `serve` on port 3000 — the shared
# URL `/pages/profile.html?u=<user>` never hits FastAPI, so we can't inject
# per-user OG meta tags there.
#
# Solution: expose `GET /api/u/{username}` which returns a tiny HTML page
# with correct <meta property="og:*"> tags for crawlers (WhatsApp, X,
# Discord, Slack) + a 0-second `<meta http-equiv="refresh">` that sends
# real browsers straight to the static profile page.
#
# Bots parse the head and never follow the refresh; humans get the profile
# in one hop. This is the standard pattern for OG on static SPAs.
def _html_escape(s: str) -> str:
    return (
        (s or "")
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&#39;")
    )


def _abs_base(request: Request) -> str:
    """Public HTTPS base URL — reads X-Forwarded-* so we return the
    ingress-facing origin (the container itself sees an internal host)."""
    fwd_host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    fwd_proto = request.headers.get("x-forwarded-proto") or request.url.scheme or "https"
    return f"{fwd_proto}://{fwd_host}".rstrip("/")


def _render_social_html(
    title: str,
    description: str,
    canonical: str,
    img_url: str,
    og_type: str = "website",
    img_alt: str = "",
    extra_meta: str = "",
    redirect_label: str = "página",
) -> str:
    """Build the standard OG landing page. Bots parse the head; humans get
    an instant meta-refresh + JS redirect to `canonical`. Kept in one place
    so profile, post, and collection landings render identically."""
    et = _html_escape(title)
    eb = _html_escape(description)
    ec = _html_escape(canonical)
    ei = _html_escape(img_url)
    ea = _html_escape(img_alt or title)
    er = _html_escape(redirect_label)
    return (
        "<!DOCTYPE html>\n"
        '<html lang="pt-BR">\n'
        "<head>\n"
        '  <meta charset="UTF-8">\n'
        '  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n'
        f'  <title>{et}</title>\n'
        f'  <meta name="description" content="{eb}">\n'
        f'  <link rel="canonical" href="{ec}">\n'
        "\n"
        "  <!-- Open Graph -->\n"
        f'  <meta property="og:type" content="{og_type}">\n'
        '  <meta property="og:site_name" content="Karaboudjan.art">\n'
        f'  <meta property="og:title" content="{et}">\n'
        f'  <meta property="og:description" content="{eb}">\n'
        f'  <meta property="og:url" content="{ec}">\n'
        f'  <meta property="og:image" content="{ei}">\n'
        '  <meta property="og:image:width" content="1200">\n'
        '  <meta property="og:image:height" content="630">\n'
        f'  <meta property="og:image:alt" content="{ea}">\n'
        f"{extra_meta}"
        "\n"
        "  <!-- Twitter Card -->\n"
        '  <meta name="twitter:card" content="summary_large_image">\n'
        f'  <meta name="twitter:title" content="{et}">\n'
        f'  <meta name="twitter:description" content="{eb}">\n'
        f'  <meta name="twitter:image" content="{ei}">\n'
        "\n"
        f'  <meta http-equiv="refresh" content="0; url={ec}">\n'
        "  <style>body{font-family:Georgia,serif;margin:40px auto;max-width:520px;text-align:center;color:#24252A}</style>\n"
        "</head>\n"
        "<body>\n"
        f'  <p>Redirecionando para {er}…</p>\n'
        f'  <p><a href="{ec}">Clique aqui se não for redirecionado(a)</a>.</p>\n'
        '  <script>window.location.replace(document.querySelector(\'link[rel="canonical"]\').href);</script>\n'
        "</body>\n"
        "</html>\n"
    )


@curator_og_router.get("/u/{username}")
async def social_profile_html(request: Request, username: str):
    """Minimal HTML with Open Graph tags for social crawlers.

    Human browsers follow the 0-second meta refresh to
    `/pages/profile.html?u=<username>` and never see this page. Crawlers
    parse the tags and render a rich preview with the user's access-streak
    OG image + display name + bio.
    """
    if not is_valid_username(username):
        raise HTTPException(status_code=400, detail="invalid_username")

    uid = _resolve_uid(username)
    if not uid:
        raise HTTPException(status_code=404, detail="not_found")
    snap = fs.collection(USERS_COL).document(uid).get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    profile = snap.to_dict() or {}
    handle = profile.get("username") or username
    display_name = profile.get("display_name") or f"@{handle}"
    bio = (profile.get("bio") or "").strip()
    if not bio:
        streak = int(profile.get("access_streak_current") or 0)
        bio = (
            f"Curador(a) no Karaboudjan.art com {streak} dias de ofensiva."
            if streak > 0
            else "Curadoria diária de livros, filmes e séries no Karaboudjan.art."
        )
    if len(bio) > 200:
        bio = bio[:197].rstrip() + "…"

    base = _abs_base(request)
    img_url = f"{base}/api/users/{handle}/access-streak-og.png"
    canonical = f"{base}/pages/profile.html?u={handle}"
    title = f"{display_name} — Karaboudjan.art"

    html = _render_social_html(
        title=title,
        description=bio,
        canonical=canonical,
        img_url=img_url,
        og_type="profile",
        img_alt=f"Ofensiva de @{handle} no Karaboudjan.art",
        extra_meta=f'  <meta property="profile:username" content="{_html_escape(handle)}">\n',
        redirect_label=f"o perfil de <strong>@{_html_escape(handle)}</strong>",
    )
    return Response(
        content=html,
        media_type="text/html; charset=utf-8",
        headers={"Cache-Control": "public, max-age=300"},
    )


# ---------------------------------------------------------------------------
# Post OG image + social HTML — "compartilhar publicação"
# ---------------------------------------------------------------------------
_POST_OG_CACHE: dict[str, tuple[bytes, float]] = {}
_POST_OG_TTL = 60 * 60  # 1h — post metadata rarely changes


def _wrap_text(text: str, font, max_width: int, draw: ImageDraw.ImageDraw, max_lines: int = 3) -> list[str]:
    """Greedy word-wrap that respects a pixel width. Truncates with … if the
    wrap exceeds `max_lines`. Cheap: uses `draw.textlength` (PIL 10+)."""
    words = (text or "").split()
    lines: list[str] = []
    cur = ""
    for w in words:
        trial = f"{cur} {w}".strip()
        if draw.textlength(trial, font=font) <= max_width:
            cur = trial
        else:
            if cur:
                lines.append(cur)
            cur = w
            if len(lines) == max_lines - 1:
                # Last allowed line — pack as much as fits with a trailing …
                while draw.textlength(cur + "…", font=font) > max_width and len(cur) > 1:
                    cur = cur[:-1]
                lines.append(cur + "…")
                return lines
    if cur:
        lines.append(cur)
    return lines


def _render_post_og_png(post: dict, author: dict) -> bytes:
    """1200×630 dark card with area badge + title + author + brand.

    Kept fully text-based (no cover image compositing) — Pillow can't fetch
    remote images without an extra dependency and this way rendering is
    fast and deterministic. If a post's cover is important, users can
    always attach the direct cover URL as an alternative.
    """
    W, H = 1200, 630
    img = Image.new("RGB", (W, H), (28, 26, 22))

    # Vertical gradient: warm gold-tinted top → deep dark bottom (brand feel).
    top = Image.new("RGB", (W, H), (68, 55, 32))
    bot = Image.new("RGB", (W, H), (24, 24, 28))
    mask = Image.new("L", (W, H), 0)
    md = ImageDraw.Draw(mask)
    for y in range(H):
        md.line([(0, y), (W, y)], fill=int(255 * (y / H)))
    img.paste(top, (0, 0))
    img.paste(bot, (0, 0), mask)
    d = ImageDraw.Draw(img)

    # Subtle gold decorative bar on the left edge — visual anchor.
    d.rectangle([(0, 0), (18, H)], fill=(180, 140, 54))

    # Area badge (top left) — small gold pill with the area name.
    AREAS = {"books": "LIVROS", "films": "FILMES", "series": "SÉRIES", "people": "PESSOAS"}
    area_label = AREAS.get((post.get("area") or "").lower(), "PUBLICAÇÃO")
    badge_font = _font(FONT_BOLD_PATH, 26)
    badge_w = int(d.textlength(area_label, font=badge_font)) + 40
    d.rounded_rectangle([(80, 80), (80 + badge_w, 130)], radius=25, fill=(180, 140, 54))
    d.text((100, 90), area_label, font=badge_font, fill=(24, 24, 28))

    # Selo "curadoria oficial" quando aplicável.
    if post.get("is_official"):
        sel = "◈ CURADORIA OFICIAL"
        sf = _font(FONT_BOLD_PATH, 22)
        sw = int(d.textlength(sel, font=sf)) + 32
        d.rounded_rectangle([(80 + badge_w + 12, 84), (80 + badge_w + 12 + sw, 126)], radius=21,
                            outline=(241, 212, 138), width=2)
        d.text((80 + badge_w + 28, 92), sel, font=sf, fill=(241, 212, 138))

    # Title — biggest element. Wrap up to 3 lines within the safe zone.
    title = post.get("title") or "(sem título)"
    if post.get("deleted_at"):
        title = "[Publicação excluída]"
    title_font = _font(FONT_BOLD_PATH, 60)
    line_h = 78
    lines = _wrap_text(title, title_font, W - 160, d, max_lines=3)
    y = 175
    for ln in lines:
        d.text((80, y), ln, font=title_font, fill=(251, 251, 251))
        y += line_h

    # Author line — pushed near the footer with a gold divider above.
    author_name = author.get("name") or author.get("display_name") or post.get("author_name") or "curador(a)"
    author_handle = author.get("username") or post.get("author_username") or ""
    d.line([(80, H - 130), (W - 80, H - 130)], fill=(180, 140, 54), width=2)
    au_font = _font(FONT_BOLD_PATH, 34)
    d.text((80, H - 105), (author_name[:34] + "…") if len(author_name) > 34 else author_name,
           font=au_font, fill=(251, 251, 251))
    if author_handle:
        hf = _font(FONT_REG_PATH, 26)
        # Draw handle in gold to the right of the name — visual continuity
        # with the site's gold accent language.
        name_w = int(d.textlength((author_name[:34] + "…") if len(author_name) > 34 else author_name, font=au_font))
        d.text((80 + name_w + 20, H - 100), f"@{author_handle}", font=hf, fill=(241, 212, 138))

    # Brand footer bottom-right.
    d.text((W - 350, H - 55), "karaboudjan.art", font=_font(FONT_BOLD_PATH, 24), fill=(241, 212, 138))

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


@curator_og_router.get("/posts/{post_id}/og.png")
async def post_og_png(post_id: str):
    """1200×630 PNG do post — usado pelas meta tags de `/api/p/{post_id}`."""
    ref = fs.collection(POSTS_COL).document(post_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    post = snap.to_dict() or {}
    if post.get("deleted_at") or post.get("archived"):
        raise HTTPException(status_code=404, detail="not_available")

    author_snap = fs.collection(USERS_COL).document(post.get("author_uid") or "").get()
    author = author_snap.to_dict() if author_snap.exists else {}

    now = time.time()
    hit = _POST_OG_CACHE.get(post_id)
    if hit and (now - hit[1]) < _POST_OG_TTL:
        png = hit[0]
    else:
        try:
            png = _render_post_og_png(post, author or {})
        except Exception as e:
            logger.exception("post-og render failed: %s", e)
            raise HTTPException(status_code=500, detail="render_failed")
        _POST_OG_CACHE[post_id] = (png, now)
        if len(_POST_OG_CACHE) > 400:
            oldest = min(_POST_OG_CACHE.items(), key=lambda kv: kv[1][1])[0]
            _POST_OG_CACHE.pop(oldest, None)

    return Response(
        content=png,
        media_type="image/png",
        headers={
            "Cache-Control": "public, max-age=3600",
            "Content-Disposition": f'inline; filename="post-{post_id}.png"',
        },
    )


@curator_og_router.get("/p/{post_id}")
async def social_post_html(request: Request, post_id: str):
    """OG landing for a single post — bots see a rich preview, humans get
    a 0s redirect to `/pages/post.html?id=<post_id>`."""
    ref = fs.collection(POSTS_COL).document(post_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    post = snap.to_dict() or {}
    if post.get("deleted_at") or post.get("archived"):
        raise HTTPException(status_code=404, detail="not_available")

    author_snap = fs.collection(USERS_COL).document(post.get("author_uid") or "").get()
    author = author_snap.to_dict() if author_snap.exists else {}

    base = _abs_base(request)
    img_url = f"{base}/api/posts/{post_id}/og.png"
    canonical = f"{base}/pages/post.html?id={post_id}"

    title = post.get("title") or "Publicação"
    site_title = f"{title} — Karaboudjan.art"
    author_name = author.get("name") or author.get("display_name") or post.get("author_name") or "um curador"
    author_handle = author.get("username") or post.get("author_username") or ""
    author_suffix = f" (@{author_handle})" if author_handle else ""
    # Prefer the blurb — it's the author's own summary. Fallback to a
    # trimmed body extract stripped of any inline HTML.
    desc = (post.get("blurb") or "").strip()
    if not desc:
        raw = (post.get("body") or "").strip()
        # Cheap HTML strip — good enough for OG description.
        import re
        desc = re.sub(r"<[^>]+>", " ", raw)
        desc = re.sub(r"\s+", " ", desc).strip()
    if not desc:
        desc = f"Publicação de {author_name} no Karaboudjan.art."
    else:
        desc = f"{desc[:180]}" + (" — " if not desc.endswith(".") else " ") + f"por {author_name}{author_suffix}"
    if len(desc) > 240:
        desc = desc[:237].rstrip() + "…"

    html = _render_social_html(
        title=site_title,
        description=desc,
        canonical=canonical,
        img_url=img_url,
        og_type="article",
        img_alt=f"{title} — Karaboudjan.art",
        redirect_label=f"a publicação <strong>{_html_escape(title)}</strong>",
    )
    return Response(
        content=html,
        media_type="text/html; charset=utf-8",
        headers={"Cache-Control": "public, max-age=300"},
    )


# ---------------------------------------------------------------------------
# Collection OG image + social HTML — "compartilhar coleção"
# ---------------------------------------------------------------------------
_COLLECTION_OG_CACHE: dict[str, tuple[bytes, float]] = {}
_COLLECTION_OG_TTL = 30 * 60  # 30 min — collections change more than posts


def _render_collection_og_png(col: dict, curator: dict, item_count: int) -> bytes:
    """1200×630 cream card with collection title + item count + curator.

    Different palette from posts (cream/gold instead of dark/gold) so the
    two OG cards feel distinct at a glance in a WhatsApp chat scroll."""
    W, H = 1200, 630
    img = Image.new("RGB", (W, H), (247, 240, 220))

    # Diagonal gold accent stripe (top-left corner).
    stripe = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(stripe)
    sd.polygon([(0, 0), (380, 0), (0, 380)], fill=(241, 212, 138, 220))
    img.paste(stripe, (0, 0), stripe)

    d = ImageDraw.Draw(img)

    # "COLEÇÃO" eyebrow label.
    eb_font = _font(FONT_BOLD_PATH, 26)
    d.text((80, 100), "COLEÇÃO", font=eb_font, fill=(139, 105, 19))

    # Title — up to 3 lines wrapped.
    title = col.get("name") or "Coleção"
    title_font = _font(FONT_BOLD_PATH, 74)
    lines = _wrap_text(title, title_font, W - 160, d, max_lines=3)
    y = 155
    for ln in lines:
        d.text((80, y), ln, font=title_font, fill=(36, 37, 42))
        y += 92

    # Item count pill — bottom-left.
    n = item_count
    unit = "livro" if n == 1 else "itens"
    if n == 1:
        # keep "livro" only when the collection is books-heavy; else use "item"
        area = (col.get("dominant_area") or "").lower()
        unit = {"books": "livro", "films": "filme", "series": "série"}.get(area, "item")
    else:
        area = (col.get("dominant_area") or "").lower()
        unit = {"books": "livros", "films": "filmes", "series": "séries"}.get(area, "itens")
    pill_text = f"{n} {unit}"
    pf = _font(FONT_BOLD_PATH, 30)
    pw = int(d.textlength(pill_text, font=pf)) + 44
    d.rounded_rectangle([(80, H - 200), (80 + pw, H - 148)], radius=26, fill=(180, 140, 54))
    d.text((102, H - 190), pill_text, font=pf, fill=(255, 253, 246))

    # Curator line.
    curator_name = curator.get("name") or curator.get("display_name") or "curador(a)"
    curator_handle = curator.get("username") or ""
    d.line([(80, H - 118), (W - 80, H - 118)], fill=(180, 140, 54), width=2)
    curated_font = _font(FONT_REG_PATH, 24)
    d.text((80, H - 100), "Curada por", font=curated_font, fill=(139, 105, 19))
    cf = _font(FONT_BOLD_PATH, 34)
    d.text((80, H - 68),
           (curator_name[:34] + "…") if len(curator_name) > 34 else curator_name,
           font=cf, fill=(36, 37, 42))
    if curator_handle:
        hf = _font(FONT_REG_PATH, 24)
        name_w = int(d.textlength((curator_name[:34] + "…") if len(curator_name) > 34 else curator_name, font=cf))
        d.text((80 + name_w + 16, H - 64), f"@{curator_handle}", font=hf, fill=(139, 105, 19))

    # Brand footer.
    d.text((W - 350, H - 55), "karaboudjan.art", font=_font(FONT_BOLD_PATH, 24), fill=(139, 105, 19))

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def _count_alive_items(col_doc: dict, col_id: str) -> int:
    """Wrapper avoiding a circular import at module load time."""
    try:
        from favorite_collections import _load_items
        items = _load_items(col_doc, col_id) or []
        return len(items)
    except Exception:
        return int(col_doc.get("item_count") or len(col_doc.get("items") or []))


@curator_og_router.get("/collections/{col_id}/og.png")
async def collection_og_png(col_id: str):
    """1200×630 PNG da coleção — usado pelas meta tags de `/api/c/{col_id}`."""
    ref = fs.collection("favorite_collections").document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    col = snap.to_dict() or {}
    if col.get("is_private"):
        raise HTTPException(status_code=404, detail="not_available")

    curator_snap = fs.collection(USERS_COL).document(col.get("uid") or "").get()
    curator = curator_snap.to_dict() if curator_snap.exists else {}
    item_count = _count_alive_items(col, col_id)

    now = time.time()
    hit = _COLLECTION_OG_CACHE.get(col_id)
    if hit and (now - hit[1]) < _COLLECTION_OG_TTL:
        png = hit[0]
    else:
        try:
            png = _render_collection_og_png(col, curator or {}, item_count)
        except Exception as e:
            logger.exception("collection-og render failed: %s", e)
            raise HTTPException(status_code=500, detail="render_failed")
        _COLLECTION_OG_CACHE[col_id] = (png, now)
        if len(_COLLECTION_OG_CACHE) > 400:
            oldest = min(_COLLECTION_OG_CACHE.items(), key=lambda kv: kv[1][1])[0]
            _COLLECTION_OG_CACHE.pop(oldest, None)

    return Response(
        content=png,
        media_type="image/png",
        headers={
            "Cache-Control": "public, max-age=1800",
            "Content-Disposition": f'inline; filename="collection-{col_id}.png"',
        },
    )


@curator_og_router.get("/c/{col_id}")
async def social_collection_html(request: Request, col_id: str):
    """OG landing for a collection — bots see a rich preview, humans get
    a 0s redirect to `/pages/collection.html?id=<col_id>`."""
    ref = fs.collection("favorite_collections").document(col_id)
    snap = ref.get()
    if not snap.exists:
        raise HTTPException(status_code=404, detail="not_found")
    col = snap.to_dict() or {}
    if col.get("is_private"):
        raise HTTPException(status_code=404, detail="not_available")

    curator_snap = fs.collection(USERS_COL).document(col.get("uid") or "").get()
    curator = curator_snap.to_dict() if curator_snap.exists else {}
    item_count = _count_alive_items(col, col_id)

    base = _abs_base(request)
    img_url = f"{base}/api/collections/{col_id}/og.png"
    canonical = f"{base}/pages/collection.html?id={col_id}"

    name = col.get("name") or "Coleção"
    site_title = f"{name} — Karaboudjan.art"
    curator_name = curator.get("name") or curator.get("display_name") or "um curador"
    handle = curator.get("username") or ""
    handle_suffix = f" (@{handle})" if handle else ""
    body = (col.get("description") or "").strip()
    unit = "item" if item_count == 1 else "itens"
    if not body:
        body = f"Coleção com {item_count} {unit} curada por {curator_name}{handle_suffix}."
    else:
        body = f"{body[:170].rstrip()} — {item_count} {unit} curados por {curator_name}{handle_suffix}."
    if len(body) > 240:
        body = body[:237].rstrip() + "…"

    html = _render_social_html(
        title=site_title,
        description=body,
        canonical=canonical,
        img_url=img_url,
        og_type="article",
        img_alt=f"Coleção {name} — Karaboudjan.art",
        redirect_label=f"a coleção <strong>{_html_escape(name)}</strong>",
    )
    return Response(
        content=html,
        media_type="text/html; charset=utf-8",
        headers={"Cache-Control": "public, max-age=300"},
    )
