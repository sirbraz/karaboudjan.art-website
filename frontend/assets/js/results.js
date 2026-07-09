/*
 * results.js — Dedicated search results page.
 *
 * URL: /pages/results.html?q=<term>[&tab=all|books|users]
 *
 * Renders side-by-side blocks of BOOKS (Open Library search proxy)
 * and USERS (Firestore /api/users/search), with tab filters:
 *   - "Tudo"     : both blocks visible
 *   - "Livros"   : only books block
 *   - "Pessoas"  : only users block
 *
 * Submitting the local search form (Enter) navigates back to results.html
 * with an updated `q`, so the URL always encodes the current query — good
 * for share/back-button.
 */
import { proxied } from "./proxied.js";

const API_BASE = "/api";

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Escape helpers
// ---------------------------------------------------------------------------
const ESC = (s) => (s || "").replace(/[<>&"']/g, (m) => (
  { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
));

// ---------------------------------------------------------------------------
// URL params — support both new `q` and legacy `search` param for backward
// compatibility with the old inline handler in older pages.
// ---------------------------------------------------------------------------
const params = new URLSearchParams(window.location.search);
const initialQuery = (params.get("q") || params.get("search") || "").trim();
const initialTab = (params.get("tab") || "all").toLowerCase();

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------
function renderBookCard(b) {
  const cover = b.cover_url
    ? `<img class="results-book__cover" src="${proxied(b.cover_url, { w: 300, q: 82 })}" alt="Capa" loading="lazy" />`
    : `<div class="results-book__cover results-book__cover--empty">${ESC((b.title || "?")[0])}</div>`;
  const author = b.author || "Autor(a) desconhecido(a)";
  const year   = b.first_publish_year ? `<time>${b.first_publish_year}</time>` : "";
  return `
    <a class="results-book" href="book.html?id=${encodeURIComponent(b.id)}" data-testid="results-book-${b.id}">
      ${cover}
      <div class="results-book__body">
        <h3 class="results-book__title">${ESC(b.title || "Sem título")}</h3>
        <p class="results-book__author">${ESC(author)}</p>
        ${year}
      </div>
    </a>
  `;
}

function renderUserCard(u) {
  const avatar = u.image
    ? `<img class="results-user__avatar" src="${u.image.startsWith('/api/') ? u.image : proxied(u.image, { w: 128, q: 82 })}" alt="" loading="lazy" />`
    : `<div class="results-user__avatar results-user__avatar--initial">${ESC((u.name || u.username || "?")[0].toUpperCase())}</div>`;
  const badges = [
    u.verified   ? `<span class="results-user__badge results-user__badge--verified" title="Verificado">✓</span>` : "",
    u.is_curator ? `<span class="results-user__badge results-user__badge--curator"  title="Curador oficial">◈</span>` : "",
  ].filter(Boolean).join("");
  return `
    <a class="results-user" href="profile.html?u=${encodeURIComponent(u.username || "")}" data-testid="results-user-${u.username}">
      ${avatar}
      <div class="results-user__body">
        <strong class="results-user__name">${ESC(u.name || u.username || "")} ${badges}</strong>
        <span class="results-user__handle">@${ESC(u.username || "")}</span>
      </div>
    </a>
  `;
}

// ---------------------------------------------------------------------------
// Tab management — updates visibility of the two blocks and the URL param.
// ---------------------------------------------------------------------------
function applyTab(tab) {
  const validTabs = ["all", "books", "users"];
  const active = validTabs.includes(tab) ? tab : "all";
  document.querySelectorAll(".results-tab").forEach((btn) => {
    const isActive = btn.dataset.tab === active;
    btn.classList.toggle("results-tab--active", isActive);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
  });
  const showBooks = (active === "all" || active === "books");
  const showUsers = (active === "all" || active === "users");
  const booksBlock = $("results-books-block");
  const usersBlock = $("results-users-block");
  // A block is visible whenever its tab is selected — even if empty. In the
  // empty case, the inner "…-empty" hint below the heading renders instead.
  if (booksBlock) booksBlock.hidden = !showBooks;
  if (usersBlock) usersBlock.hidden = !showUsers;

  // When ALL is selected AND both blocks are empty, show the global empty state.
  const empty = $("results-empty");
  if (empty) {
    if (active === "all") {
      empty.hidden = !(booksBlock?.dataset.empty && usersBlock?.dataset.empty);
    } else {
      empty.hidden = true;
    }
  }

  // Reflect in URL so back-button + share work.
  const u = new URL(window.location.href);
  if (active === "all") u.searchParams.delete("tab");
  else u.searchParams.set("tab", active);
  window.history.replaceState(null, "", u.toString());
}

// ---------------------------------------------------------------------------
// Main search
// ---------------------------------------------------------------------------
async function runSearch(term) {
  const loading = $("results-loading");
  const empty   = $("results-empty");
  const booksBlock = $("results-books-block");
  const usersBlock = $("results-users-block");
  const booksBox   = $("results-books");
  const usersBox   = $("results-users");
  const booksCount = document.querySelector('[data-testid="results-books-count"]');
  const usersCount = document.querySelector('[data-testid="results-users-count"]');
  const queryLine  = $("results-query");

  loading.hidden = false;
  empty.hidden   = true;
  booksBlock.hidden = true;
  usersBlock.hidden = true;
  booksBlock.dataset.empty = "1";
  usersBlock.dataset.empty = "1";
  booksBox.innerHTML = "";
  usersBox.innerHTML = "";
  queryLine.textContent = `Resultados para "${term}"`;
  document.title = `Busca: ${term} — Karaboudjan.art`;

  const [booksRes, usersRes] = await Promise.all([
    fetch(`${API_BASE}/books/search?q=${encodeURIComponent(term)}&limit=25`).then((r) => r.ok ? r.json() : { results: [] }).catch(() => ({ results: [] })),
    fetch(`${API_BASE}/users/search?q=${encodeURIComponent(term)}&limit=20`).then((r) => r.ok ? r.json() : { results: [] }).catch(() => ({ results: [] })),
  ]);

  const books = booksRes.results || [];
  const users = usersRes.results || [];

  if (books.length) {
    booksBox.innerHTML = books.map(renderBookCard).join("");
    booksCount.textContent = books.length;
    delete booksBlock.dataset.empty;
  } else {
    booksBox.innerHTML = `<p class="results-block__empty">Nenhum livro encontrado no Open Library para esse termo.</p>`;
    booksCount.textContent = "0";
  }
  if (users.length) {
    usersBox.innerHTML = users.map(renderUserCard).join("");
    usersCount.textContent = users.length;
    delete usersBlock.dataset.empty;
  } else {
    usersBox.innerHTML = `<p class="results-block__empty">Nenhuma pessoa encontrada para esse termo.</p>`;
    usersCount.textContent = "0";
  }

  loading.hidden = true;
  if (!books.length && !users.length) {
    empty.hidden = false;
  }
  // Re-apply the current tab now that block visibility flags are set.
  const currentTab = document.querySelector(".results-tab--active")?.dataset.tab || initialTab;
  applyTab(currentTab);
}

// ---------------------------------------------------------------------------
// Wire the local search form + tab clicks.
// ---------------------------------------------------------------------------
function wire() {
  const form  = $("results-searchbar");
  const input = $("results-input");

  input.value = initialQuery;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = (input.value || "").trim();
    if (!q) return;
    const u = new URL(window.location.href);
    u.searchParams.set("q", q);
    u.searchParams.delete("search");
    window.location.href = u.toString();
  });

  document.querySelectorAll(".results-tab").forEach((btn) => {
    btn.addEventListener("click", () => applyTab(btn.dataset.tab));
  });
  applyTab(initialTab);
}

// Boot
wire();
if (initialQuery) {
  runSearch(initialQuery);
} else {
  $("results-query").textContent = "Digite um termo acima para começar.";
}
