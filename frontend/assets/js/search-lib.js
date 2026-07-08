/*
 * search-lib.js
 *
 * Global site search — books + users. Auto-mounts if the page has:
 *   <input id="search-input" oninput="searchBooks(this.value)" ...>
 *   <div id="suggestions" class="suggestions-list"></div>
 *
 * Exposes `window.searchBooks` and `window.handleSearchKey` so the inline
 * handlers on the header input keep working across all pages.
 *
 * The Library page overrides `window.searchBooks` with a books-only version.
 */

import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-app.js";
import { getFirestore, collection, query, where, orderBy, limit, getDocs } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { API, VERIFIED_SVG, CURATOR_SVG, firebaseConfig, apiFetch } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { suggestSimilar } from "./fuzzy-search.js";

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const db = getFirestore(app);

let token = 0;

/* ---------------------------------------------------------------------------
 * Query normalisation — mirrors backend/search_index.py exactly so the two
 * sides tokenise identically. Diacritics are stripped ("cão" → "cao"),
 * everything is lowercased, and only word-tokens of ≥2 chars are kept.
 * ------------------------------------------------------------------------- */
function stripDiacritics(s) {
  return (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function tokenize(text) {
  const ascii = stripDiacritics(text).toLowerCase();
  const seen = new Set();
  const out = [];
  for (const m of ascii.matchAll(/[a-z0-9]+/g)) {
    const t = m[0];
    if (t.length < 2 || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}
function normalisedPrefix(text) {
  // Full lowercased/diacritic-free string, used for `name_lower` prefix queries.
  return stripDiacritics(text || "").toLowerCase().trim();
}

function labelForSource(src) {
  switch (src) {
    case "books":  return "Livros";
    case "films":  return "Filmes";
    case "series": return "Séries";
    case "people": return "Pessoas";
    default:       return "resultados";
  }
}

/**
 * Fetch a wide candidate pool from all searchable collections so we can
 * offer "Você quis dizer …?" suggestions when a query returns nothing.
 *
 * We deliberately keep this cheap:
 *   • Use the first query token (or the whole prefix if <2 chars) as the
 *     seed on `name_tokens array-contains`. This finds any doc that
 *     shares at least one prefix-token with the user's query — the pool
 *     from which Levenshtein picks the closest term.
 *   • Cap per-collection at 20 to bound the client-side comparison work.
 *   • Fail-open: any error yields an empty candidate list — no throw.
 */
async function gatherSuggestions(text, qTokens, qPrefix) {
  const seed = (qTokens[0] || qPrefix || "").slice(0, 12);
  if (!seed) return [];
  const seedFragment = seed.length >= 2 ? seed.slice(0, 3) : seed;

  const fetchPool = async (col, source) => {
    // Try a wide fetch anchored on the first 2-3 chars of the seed — this
    // is enough to catch typos where the first character is wrong (e.g.
    // "silmar" vs "silmarillion"). Then fall back to any doc if that
    // returns nothing.
    try {
      const start = seedFragment;
      const end = start + "\uf8ff";
      const s = await getDocs(query(
        collection(db, col),
        where("name_lower", ">=", start),
        where("name_lower", "<=", end),
        orderBy("name_lower"),
        limit(20),
      ));
      if (s.docs.length) {
        return s.docs.map((d) => ({ name: (d.data().name || ""), source }));
      }
    } catch { /* fall through */ }
    return [];
  };

  const [books, films, series] = await Promise.all([
    fetchPool("books",  "books"),
    fetchPool("films",  "films"),
    fetchPool("series", "series"),
  ]);
  const corpus = [...books, ...films, ...series];
  return suggestSimilar(text, corpus, { limit: 5 });
}

function detailsHref(id, area) {
  const inPages = window.location.pathname.startsWith("/pages/");
  const qs = `id=${encodeURIComponent(id)}${area ? `&area=${area}` : ""}`;
  return inPages ? `details.html?${qs}` : `pages/details.html?${qs}`;
}
function profileHref(uname) {
  return window.location.pathname.startsWith("/pages/")
    ? `profile.html?u=${encodeURIComponent(uname)}`
    : `pages/profile.html?u=${encodeURIComponent(uname)}`;
}

async function globalSearch(text) {
  const box = document.getElementById("suggestions");
  if (!box) return;
  box.innerHTML = "";
  if (!text || !text.trim()) { box.style.display = "none"; return; }

  const myToken = ++token;
  const qTokens = tokenize(text);
  const qPrefix = normalisedPrefix(text);

  // Two query strategies, picked by whether the user typed one word or many.
  //   • Single-word queries → anchored prefix on `name_lower` (case-
  //     insensitive, diacritic-free). Very cheap and preserves original
  //     ordering by name.
  //   • Multi-word queries → `array-contains-any` on `name_tokens` using up
  //     to 10 leading tokens (Firestore's cap), then client-side filter to
  //     enforce AND-of-prefixes semantics. This makes "tolkien silmar"
  //     match "O Silmarillion, J.R.R. Tolkien" even though neither token
  //     is a prefix of the full title on its own.
  //
  // Falls back to the legacy `name` prefix query if the collection hasn't
  // been backfilled yet (indexed via a null-safe .catch on both promises).
  const buildQuery = (col) => {
    if (qTokens.length <= 1 && qPrefix) {
      const end = qPrefix + "\uf8ff";
      return query(
        collection(db, col),
        where("name_lower", ">=", qPrefix),
        where("name_lower", "<=", end),
        orderBy("name_lower"),
        limit(5),
      );
    }
    const leadTokens = qTokens.slice(0, 10);
    return query(
      collection(db, col),
      where("name_tokens", "array-contains-any", leadTokens.length ? leadTokens : [qPrefix]),
      limit(15),
    );
  };

  const areaP = (col) => getDocs(buildQuery(col))
    .then((s) => s.docs)
    .catch(async (err) => {
      // Backfill hasn't run yet — retry with the legacy `name` prefix query
      // so the site still returns something instead of an empty box.
      try {
        const legacy = await getDocs(query(
          collection(db, col),
          where("name", ">=", text),
          where("name", "<=", text + "\uf8ff"),
          orderBy("name"),
          limit(5),
        ));
        return legacy.docs;
      } catch { return []; }
    })
    .then((docs) => {
      // Multi-token: keep only docs whose `name_tokens` contain a prefix
      // match for EVERY token in the query. AND semantics.
      if (qTokens.length <= 1) return docs;
      return docs.filter((d) => {
        const tks = (d.data().name_tokens || []).map((t) => String(t).toLowerCase());
        return qTokens.every((qt) => tks.some((nt) => nt.startsWith(qt)));
      }).slice(0, 5);
    });

  const booksP  = areaP("books");
  const filmsP  = areaP("films");
  const seriesP = areaP("series");

  const usersP = apiFetch(`/users/search?q=${encodeURIComponent(text)}&limit=5`)
    .then((r) => (r.ok ? r.json() : { results: [] }))
    .then((d) => d.results || [])
    .catch(() => []);

  const [bookDocs, filmDocs, seriesDocs, users] = await Promise.all([booksP, filmsP, seriesP, usersP]);
  if (myToken !== token) return;

  const totalHits = bookDocs.length + filmDocs.length + seriesDocs.length + users.length;
  if (totalHits === 0) {
    // Zero hits — fetch a wider candidate pool and offer "Você quis
    // dizer …?" suggestions via Levenshtein distance. This is 100%
    // client-side, adds no Firestore traffic (we recycle the same
    // token-based query with a broader `limit`).
    const suggestions = await gatherSuggestions(text, qTokens, qPrefix);
    if (myToken !== token) return;
    if (suggestions.length) {
      const wrap = document.createElement("div");
      wrap.className = "suggestion-heading suggestion-heading--typo";
      wrap.textContent = "Você quis dizer:";
      box.appendChild(wrap);
      suggestions.forEach((s) => {
        const item = document.createElement("div");
        item.classList.add("suggestion-item", "suggestion-item--typo");
        item.dataset.testid = `suggestion-typo-${s.term}`;
        item.innerHTML = `<span class="suggestion-item__typo-icon" aria-hidden="true">↻</span> <strong>${s.term}</strong><span class="suggestion-item__typo-src"> em ${labelForSource(s.source)}</span>`;
        item.onclick = () => {
          // Replace the input value with the corrected term and re-run
          // the search — the caller autoWire dispatches the input event.
          const input = document.querySelector('[data-search-mount]');
          if (input) {
            input.value = s.term;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.focus();
          }
        };
        box.appendChild(item);
      });
      box.style.display = "block";
      return;
    }
    box.style.display = "none";
    return;
  }

  const renderArea = (docs, label, area) => {
    if (!docs.length) return;
    const h = document.createElement("div");
    h.className = "suggestion-heading";
    h.textContent = label;
    box.appendChild(h);
    docs.forEach((doc) => {
      const b = doc.data();
      const item = document.createElement("div");
      item.classList.add("suggestion-item");
      item.textContent = b.name;
      item.onclick = () => { window.location.href = detailsHref(doc.id, area); };
      box.appendChild(item);
    });
  };
  renderArea(bookDocs,   "Livros",  "books");
  renderArea(filmDocs,   "Filmes",  "films");
  renderArea(seriesDocs, "Séries",  "series");

  if (users.length) {
    const h = document.createElement("div");
    h.className = "suggestion-heading";
    h.textContent = "Usuários";
    box.appendChild(h);
    users.forEach((u) => {
      const item = document.createElement("div");
      item.classList.add("suggestion-item", "suggestion-item--user");
      const badges = [
        u.verified   ? `<span class="verified-badge verified-badge--search">${VERIFIED_SVG}</span>` : "",
        u.is_curator ? `<span class="curator-badge curator-badge--search">${CURATOR_SVG}</span>` : "",
      ].filter(Boolean).join("");
      const av = u.image
        ? `<img class="suggestion-avatar" src="${u.image.startsWith('/api/') ? u.image : proxied(u.image, { w: 64, q: 80 })}" alt="" />`
        : `<span class="suggestion-avatar suggestion-avatar--initial">${(u.name || u.username || "?").trim().slice(0,1).toUpperCase()}</span>`;
      item.innerHTML = `${av}<div class="suggestion-user"><strong>${u.name || u.username}</strong><span>@${u.username} ${badges}</span></div>`;
      item.onclick = () => { window.location.href = profileHref(u.username); };
      box.appendChild(item);
    });
  }

  box.style.display = "block";
}

// Force the global search everywhere — replaces per-page overrides so
// details.html / library.html / etc. all share the same unified search.
window.searchBooks = globalSearch;

if (!window.handleSearchKey) {
  window.handleSearchKey = function (e) {
    if (e.key === "Escape") {
      document.getElementById("suggestions").style.display = "none";
    }
  };
}

// Close suggestions when clicking outside
document.addEventListener("click", (e) => {
  const box = document.getElementById("suggestions");
  const input = document.getElementById("search-input");
  if (box && !box.contains(e.target) && e.target !== input) {
    box.style.display = "none";
  }
});

// Auto-wire the search input if the page didn't add inline handlers.
// This guarantees the global search works on every page that ships the
// standard <input id="search-input"> + <div id="suggestions"> markup and
// loads this module — no inline `oninput`/`onkeydown` required.
function autoWire() {
  const input = document.getElementById("search-input");
  if (!input || input.dataset.searchWired === "1") return;
  input.dataset.searchWired = "1";
  // Tag the input so the "Você quis dizer …?" affordance can find it back
  // from anywhere in the DOM (e.g. clicked in the suggestions dropdown).
  input.setAttribute("data-search-mount", "1");
  input.addEventListener("input", (e) => globalSearch(e.target.value));
  input.addEventListener("keydown", (e) => window.handleSearchKey(e));
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", autoWire);
} else {
  autoWire();
}
