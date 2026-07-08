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
    # Trim bio to a comfortable OG description length (~200 chars).
    if len(bio) > 200:
        bio = bio[:197].rstrip() + "…"

    # Absolute URLs — most crawlers need them (relative paths fail).
    # Prefer the X-Forwarded-* headers when present so we return the
    # public-facing host (the container itself sees an internal domain).
    fwd_host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    fwd_proto = request.headers.get("x-forwarded-proto") or request.url.scheme or "https"
    base = f"{fwd_proto}://{fwd_host}".rstrip("/")
    img_url = f"{base}/api/users/{handle}/access-streak-og.png"
    canonical = f"{base}/pages/profile.html?u={handle}"
    title = f"{display_name} — Karaboudjan.art"

    et, eb = _html_escape(title), _html_escape(bio)
    ec = _html_escape(canonical)
    ei = _html_escape(img_url)
    eh = _html_escape(handle)

    html = (
        "<!DOCTYPE html>\n"
        f'<html lang="pt-BR">\n'
        "<head>\n"
        '  <meta charset="UTF-8">\n'
        '  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n'
        f'  <title>{et}</title>\n'
        f'  <meta name="description" content="{eb}">\n'
        f'  <link rel="canonical" href="{ec}">\n'
        "\n"
        "  <!-- Open Graph -->\n"
        f'  <meta property="og:type" content="profile">\n'
        f'  <meta property="og:site_name" content="Karaboudjan.art">\n'
        f'  <meta property="og:title" content="{et}">\n'
        f'  <meta property="og:description" content="{eb}">\n'
        f'  <meta property="og:url" content="{ec}">\n'
        f'  <meta property="og:image" content="{ei}">\n'
        f'  <meta property="og:image:width" content="1200">\n'
        f'  <meta property="og:image:height" content="630">\n'
        f'  <meta property="og:image:alt" content="Ofensiva de @{eh} no Karaboudjan.art">\n'
        f'  <meta property="profile:username" content="{eh}">\n'
        "\n"
        "  <!-- Twitter Card -->\n"
        '  <meta name="twitter:card" content="summary_large_image">\n'
        f'  <meta name="twitter:title" content="{et}">\n'
        f'  <meta name="twitter:description" content="{eb}">\n'
        f'  <meta name="twitter:image" content="{ei}">\n'
        "\n"
        "  <!-- Redirect real browsers to the actual profile page. -->\n"
        f'  <meta http-equiv="refresh" content="0; url={ec}">\n'
        "  <style>body{font-family:Georgia,serif;margin:40px auto;max-width:520px;text-align:center;color:#24252A}</style>\n"
        "</head>\n"
        "<body>\n"
        f'  <p>Redirecionando para o perfil de <strong>@{eh}</strong>…</p>\n'
        f'  <p><a href="{ec}">Clique aqui se não for redirecionado(a)</a>.</p>\n'
        '  <script>window.location.replace(document.querySelector(\'link[rel="canonical"]\').href);</script>\n'
        "</body>\n"
        "</html>\n"
    )
    return Response(
        content=html,
        media_type="text/html; charset=utf-8",
        headers={"Cache-Control": "public, max-age=300"},
    )
