/*
 * fuzzy-search.js — Client-side "Você quis dizer …?" suggestions for the
 * global search bar. Uses Levenshtein edit distance to score how close a
 * user's query is to each candidate name token, with an early-exit
 * optimisation so we never allocate a full DP matrix for obviously
 * dissimilar strings.
 *
 * Public API:
 *   • levenshtein(a, b)              → number (edit distance)
 *   • levenshteinLE(a, b, maxDist)   → number ≤ maxDist, or Infinity
 *   • suggestSimilar(query, corpus)  → array of unique suggestions ranked
 *                                       by distance; each item is an
 *                                       object { term, distance, source }.
 *
 * `corpus` is an array of { name, source? } objects. Only terms whose
 * edit distance to at least one query token is ≤ maxDist are returned.
 * By default:
 *   • Queries of ≤ 4 chars   → allow 1 edit.
 *   • Queries of 5–7 chars   → allow 2 edits.
 *   • Queries of ≥ 8 chars   → allow 3 edits.
 *
 * Diacritics are stripped and text is lowercased before comparison to
 * mirror the backend/search_index.py normalisation.
 */

function stripDiacritics(s) {
  return (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function normalize(s) {
  return stripDiacritics(s).toLowerCase();
}

/**
 * Full Levenshtein distance. O(n*m) time, O(m) memory (single-row DP).
 * Prefer `levenshteinLE` when a threshold is known.
 */
export function levenshtein(a, b) {
  a = a || "";
  b = b || "";
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const m = a.length;
  const n = b.length;
  // Ensure the shorter string is along `b` so memory stays O(min(n, m)).
  if (n > m) return levenshtein(b, a);
  const prev = new Array(n + 1);
  const curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(
        curr[j - 1] + 1,        // insertion
        prev[j] + 1,            // deletion
        prev[j - 1] + cost,     // substitution
      );
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

/**
 * Levenshtein with early exit at `maxDist`. When a partial row's min is
 * already > maxDist, we bail with Infinity — no point pursuing further.
 * Roughly O(min(m,n) * maxDist) in the average case.
 */
export function levenshteinLE(a, b, maxDist) {
  a = a || "";
  b = b || "";
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return Infinity;
  if (!a.length) return b.length <= maxDist ? b.length : Infinity;
  if (!b.length) return a.length <= maxDist ? a.length : Infinity;
  const m = a.length;
  const n = b.length;
  if (n > m) return levenshteinLE(b, a, maxDist);
  const prev = new Array(n + 1);
  const curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(
        curr[j - 1] + 1,
        prev[j] + 1,
        prev[j - 1] + cost,
      );
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return Infinity;
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n] <= maxDist ? prev[n] : Infinity;
}

function maxDistFor(query) {
  const len = query.length;
  if (len <= 4) return 1;
  if (len <= 7) return 2;
  return 3;
}

/**
 * Given a query string and a corpus of candidate names (each with optional
 * `source` metadata like "books"|"films"), return up to `limit` unique
 * suggestions sorted by ascending edit distance. Uses tokenised comparison:
 * the closest match between any query token and any candidate token wins.
 *
 * Returned items:
 *   { term: "silmarillion", distance: 1, source: "books" }
 */
export function suggestSimilar(query, corpus, { limit = 5 } = {}) {
  const qNorm = normalize(query).trim();
  if (!qNorm) return [];
  const qTokens = qNorm.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  if (!qTokens.length) return [];
  const seen = new Map();  // normalised term → { term, distance, source }
  for (const entry of corpus || []) {
    if (!entry || !entry.name) continue;
    const nName = normalize(entry.name);
    const nTokens = nName.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
    if (!nTokens.length) continue;
    // Best distance between any pair (qToken, nToken).
    let best = Infinity;
    let bestToken = "";
    for (const qt of qTokens) {
      const md = maxDistFor(qt);
      for (const nt of nTokens) {
        // Skip identical — user already typed it. We're looking for
        // near-misses.
        if (qt === nt) continue;
        // Skip terms that are prefixes of each other — those are already
        // matched by the prefix search.
        if (nt.startsWith(qt) || qt.startsWith(nt)) continue;
        const d = levenshteinLE(qt, nt, md);
        if (d < best) { best = d; bestToken = nt; }
      }
    }
    if (best === Infinity) continue;
    const prior = seen.get(bestToken);
    if (!prior || best < prior.distance) {
      seen.set(bestToken, { term: bestToken, distance: best, source: entry.source || "" });
    }
  }
  return Array.from(seen.values())
    .sort((a, b) => a.distance - b.distance || a.term.localeCompare(b.term))
    .slice(0, limit);
}
