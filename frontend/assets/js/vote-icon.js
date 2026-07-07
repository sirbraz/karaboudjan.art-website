/*
 * vote-icon.js — Shared helper that returns the correct vote-direction icon
 * based on the score value.
 *   score >= 0  → ▲ (triangle-up)
 *   score < 0   → ▼ (triangle-down, inverted)
 * The icon is wrapped in a span with a class so callers can colour it.
 */
export function voteIcon(score, opts = {}) {
  const s = Number(score || 0);
  const cls = s < 0 ? "vote-icon vote-icon--neg" : "vote-icon vote-icon--pos";
  const glyph = s < 0 ? "▼" : "▲";
  const extraCls = opts.extraClass ? ` ${opts.extraClass}` : "";
  return `<span class="${cls}${extraCls}" aria-hidden="true">${glyph}</span>`;
}

/**
 * voteInline — full "▲ N" / "▼ N" formatted inline for stat rows.
 * Score is rendered as-is (can be negative). Wraps in a span.
 */
export function voteInline(score, opts = {}) {
  const s = Number(score || 0);
  const testid = opts.testid ? ` data-testid="${opts.testid}"` : "";
  const label = opts.title ? ` title="${opts.title}"` : "";
  return `<span class="vote-stat"${testid}${label}>${voteIcon(s)} <strong>${s}</strong></span>`;
}
