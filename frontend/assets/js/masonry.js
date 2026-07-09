/*
 * masonry.js — tiny CSS-driven masonry layout using `column-count` with a
 * mobile-first fallback. No external lib, no DOM churn beyond a class toggle.
 *
 * Why not `masonry-layout` lib? For our card volumes (9-25 items), CSS
 * column layout produces the same visual muro effect with zero JS cost
 * and is instantly responsive. The only trade-off is card order goes
 * TOP→BOTTOM per column (vs. left→right) — accepted since posts on the
 * home feed are sorted by recency + engagement, not by strict order.
 *
 * Behaviour:
 *   mountMasonry(container)   — adds `.is-masonry` and applies column CSS.
 *   relayoutMasonry(container) — no-op today (kept as API for the JS-based
 *   fallback if we ever swap to a true masonry lib without breaking callers).
 */

export function mountMasonry(container) {
  if (!container) return;
  container.classList.add("is-masonry");
}

export function relayoutMasonry(container) {
  // CSS column-based masonry auto-reflows — this is a no-op stub kept for
  // API compatibility with callers that expect to trigger a re-layout.
  if (!container) return;
  // Force a reflow by nudging a hidden style — works around some older
  // Safari versions dropping images mid-decode.
  container.style.willChange = "column-count";
  requestAnimationFrame(() => { container.style.willChange = ""; });
}
