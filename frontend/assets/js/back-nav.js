/*
 * back-nav.js — Reusable "voltar" button. Any element with the
 * `[data-back-nav]` attribute becomes a smart back navigator:
 *
 *   • If the user reached the page from the same origin (window.history has
 *     more than one entry AND document.referrer is same-origin), we go
 *     back one step in history — preserving scroll position and any state.
 *   • Otherwise (direct URL, bookmark, external referral), we navigate to
 *     the `data-fallback` URL. If no fallback is provided, we default to
 *     the site root.
 *
 * Usage in HTML:
 *   <a href="/pages/profile.html" class="back-nav-btn" data-back-nav data-fallback="/pages/profile.html">
 *     <span class="back-nav-btn__arrow">←</span>
 *     <span>Voltar à Minha Estante</span>
 *   </a>
 *
 * The `href` on the <a> is the same as `data-fallback` so keyboard users
 * (and non-JS environments) still get a working link.
 */

function sameOriginReferrer() {
  const ref = document.referrer || "";
  if (!ref) return false;
  try {
    const u = new URL(ref);
    return u.origin === window.location.origin;
  } catch { return false; }
}

function onBackClick(e) {
  const el = e.target.closest("[data-back-nav]");
  if (!el) return;
  // Don't interfere with modifier-clicks (open in new tab, etc.)
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  const fallback = el.getAttribute("data-fallback") || el.getAttribute("href") || "/";
  // window.history.length is >1 for any programmatic navigation; on a fresh
  // tab it's 1. Combining with the referrer check avoids leaving the site.
  if (window.history.length > 1 && sameOriginReferrer()) {
    history.back();
  } else {
    window.location.href = fallback;
  }
}

document.addEventListener("click", onBackClick);
