/*
 * search-lib.js — Global site search (books via Open Library + users via
 * our /api/users/search endpoint).
 *
 * Auto-mounts if the page has:
 *   <input id="search-input" oninput="searchBooks(this.value)" ...>
 *   <div id="suggestions" class="suggestions-list"></div>
 *
 * Exposes `window.searchBooks` and `window.handleSearchKey` so the inline
 * handlers on the header input keep working across all pages.
 *
 * All book-title matches now come from Open Library. Karaboudjan-side we
 * only store `book_id` (OL work id) on posts + reading lists — no local
 * `books` collection is queried by search anymore.
 */
import { API, VERIFIED_SVG, CURATOR_SVG, apiFetch } from "./auth-lib.js";
import { proxied } from "./proxied.js";

let token = 0;

function bookHref(olId) {
  const inPages = window.location.pathname.startsWith("/pages/");
  const qs = `id=${encodeURIComponent(olId)}`;
  return inPages ? `book.html?${qs}` : `pages/book.html?${qs}`;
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
  const q = (text || "").trim();
  if (q.length < 2) { box.style.display = "none"; return; }

  const myToken = ++token;

  const booksP = fetch(`${API}/books/search?q=${encodeURIComponent(q)}&limit=6`)
    .then((r) => (r.ok ? r.json() : { results: [] }))
    .then((d) => (d && d.results) || [])
    .catch(() => []);

  const usersP = apiFetch(`/users/search?q=${encodeURIComponent(q)}&limit=5`)
    .then((r) => (r.ok ? r.json() : { results: [] }))
    .then((d) => d.results || [])
    .catch(() => []);

  const [books, users] = await Promise.all([booksP, usersP]);
  if (myToken !== token) return;

  if (!books.length && !users.length) {
    box.innerHTML = `<div class="suggestion-empty">Nenhum resultado — tente outra palavra.</div>`;
    box.style.display = "block";
    return;
  }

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
      item.innerHTML = `${av}<div class="suggestion-user"><strong>${escapeHtml(u.name || u.username)}</strong><span>@${escapeHtml(u.username || '')} ${badges}</span></div>`;
      item.onclick = () => { window.location.href = profileHref(u.username); };
      box.appendChild(item);
    });
  }

  if (books.length) {
    const h = document.createElement("div");
    h.className = "suggestion-heading";
    h.textContent = "Livros (Open Library)";
    box.appendChild(h);
    books.forEach((b) => {
      if (!b.id) return;
      const item = document.createElement("div");
      item.classList.add("suggestion-item", "suggestion-item--book");
      const cover = b.cover_url
        ? `<img class="suggestion-avatar" src="${proxied(b.cover_url, { w: 64, q: 82 })}" alt="" />`
        : `<span class="suggestion-avatar suggestion-avatar--initial">${(b.title || "?").trim().slice(0,1).toUpperCase()}</span>`;
      const author = b.author || "Autor(a) desconhecido(a)";
      const yr = b.first_publish_year ? ` · ${b.first_publish_year}` : "";
      item.innerHTML = `${cover}<div class="suggestion-user"><strong>${escapeHtml(b.title || 'Sem título')}</strong><span>${escapeHtml(author)}${yr}</span></div>`;
      item.onclick = () => { window.location.href = bookHref(b.id); };
      box.appendChild(item);
    });
  }

  box.style.display = "block";
}

function escapeHtml(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}

// Global handlers — inline `oninput` and `onkeydown` in every header still work.
window.searchBooks = globalSearch;
if (!window.handleSearchKey) {
  window.handleSearchKey = function (e) {
    if (e.key === "Escape") {
      const box = document.getElementById("suggestions");
      if (box) box.style.display = "none";
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const input = e.target;
      const q = (input?.value || "").trim();
      if (!q) return;
      // Navigate to the dedicated results page. Path handles both root
      // (`/`) and `/pages/*` origins.
      const base = window.location.pathname.startsWith("/pages/")
        ? "results.html"
        : "pages/results.html";
      window.location.href = `${base}?q=${encodeURIComponent(q)}`;
    }
  };
}

document.addEventListener("click", (e) => {
  const box = document.getElementById("suggestions");
  const input = document.getElementById("search-input");
  if (box && !box.contains(e.target) && e.target !== input) {
    box.style.display = "none";
  }
});

function autoWire() {
  const input = document.getElementById("search-input");
  if (!input || input.dataset.searchWired === "1") return;
  input.dataset.searchWired = "1";
  input.setAttribute("data-search-mount", "1");
  // Debounce input so we don't hit OL on every keystroke.
  let deb = null;
  input.addEventListener("input", (e) => {
    clearTimeout(deb);
    const v = e.target.value;
    deb = setTimeout(() => globalSearch(v), 250);
  });
  input.addEventListener("keydown", (e) => window.handleSearchKey(e));
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", autoWire);
} else {
  autoWire();
}
