/*
 * cover-fallback.js
 *
 * Helper `applyCover(el, url, title, opts?)` that sets a background image on
 * `el` only after we confirm the image loads successfully. If loading fails
 * (e.g. upstream returns 402/403/404), we render a colored placeholder with
 * the book title so the feed never looks broken.
 *
 * Works together with `proxied()`. Optional overlays (gradients, spine
 * lighting) can be prepended via `opts.gradient`.
 */

import { proxied } from "./proxied.js";

const FALLBACK_CLASS = "cover--fallback";
const READY_CLASS = "cover--ready";

/**
 * Deterministic hash → hue so the same title always gets the same color.
 */
function titleHue(title) {
  const s = String(title || "");
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return h % 360;
}

function ensureFallbackContent(el, title) {
  if (el.querySelector(".cover__fallback-title")) return;
  const wrap = document.createElement("div");
  wrap.className = "cover__fallback-title";
  wrap.setAttribute("data-fallback", "1");

  const label = document.createElement("span");
  label.className = "cover__fallback-label";
  label.textContent = "Cover indisponível";

  const heading = document.createElement("strong");
  heading.className = "cover__fallback-name";
  heading.textContent = title || "Sem título";

  wrap.appendChild(label);
  wrap.appendChild(heading);
  el.appendChild(wrap);
}

function applyFallback(el, title) {
  el.classList.add(FALLBACK_CLASS);
  el.classList.remove(READY_CLASS);
  const hue = titleHue(title);
  // Solid, on-brand gradient — no external image dependency.
  el.style.backgroundImage = `linear-gradient(135deg, hsl(${hue} 55% 22%) 0%, hsl(${(hue + 40) % 360} 40% 14%) 100%)`;
  ensureFallbackContent(el, title);
}

/**
 * applyCover(el, rawUrl, title, opts)
 *   el      — DOM element that will receive background-image
 *   rawUrl  — external cover URL (may be empty)
 *   title   — book title (used in fallback UI + hash color)
 *   opts    — { w, q, gradient }
 *              gradient: CSS string prepended before the url (e.g. the
 *              details-page "book spine" effect or the feed dark overlay).
 */
export function applyCover(el, rawUrl, title, opts = {}) {
  if (!el) return;
  const { w, q, gradient } = opts;

  if (!rawUrl) {
    applyFallback(el, title);
    return;
  }

  const src = proxied(rawUrl, { w, q });
  const probe = new Image();
  // The proxy sets permissive CORS, but we don't need pixel access.
  probe.decoding = "async";
  probe.loading = "eager";

  probe.onload = () => {
    el.classList.remove(FALLBACK_CLASS);
    el.classList.add(READY_CLASS);
    // Remove any prior fallback label
    const prior = el.querySelector('[data-fallback="1"]');
    if (prior) prior.remove();
    const bg = gradient ? `${gradient}, url("${src}")` : `url("${src}")`;
    el.style.backgroundImage = bg;
  };
  probe.onerror = () => {
    applyFallback(el, title);
  };
  probe.src = src;
}

/**
 * applyImgCover(imgEl, rawUrl, title, opts)
 * For real <img> tags: swaps to a data-URI SVG placeholder on error.
 */
export function applyImgCover(imgEl, rawUrl, title, opts = {}) {
  if (!imgEl) return;
  const { w, q } = opts;

  const showFallback = () => {
    const hue = titleHue(title);
    const safeTitle = String(title || "Sem título")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue} 55% 22%)"/>
      <stop offset="1" stop-color="hsl(${(hue + 40) % 360} 40% 14%)"/>
    </linearGradient>
  </defs>
  <rect width="400" height="600" fill="url(#g)"/>
  <text x="200" y="285" fill="rgba(255,255,255,0.72)" font-family="Georgia,serif" font-size="18" text-anchor="middle" letter-spacing="2">COVER</text>
  <text x="200" y="315" fill="rgba(255,255,255,0.55)" font-family="Georgia,serif" font-size="14" text-anchor="middle" letter-spacing="2">INDISPONÍVEL</text>
  <foreignObject x="30" y="340" width="340" height="220">
    <div xmlns="http://www.w3.org/1999/xhtml" style="color:#fff;font-family:Georgia,serif;font-size:22px;line-height:1.25;text-align:center;padding:12px;">
      ${safeTitle}
    </div>
  </foreignObject>
</svg>`;
    imgEl.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    imgEl.classList.add("img--fallback");
  };

  if (!rawUrl) {
    showFallback();
    return;
  }
  imgEl.onerror = showFallback;
  imgEl.src = proxied(rawUrl, { w, q });
}

export default applyCover;
