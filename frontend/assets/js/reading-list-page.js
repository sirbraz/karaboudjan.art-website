/*
 * Dedicated reading-list page.
 *
 * Route: /pages/reading-list.html?list=<read|reading|want|dropped>
 *
 * The owner sees ALL books in a single reading list as a full grid.
 * From here they can:
 *   - Reorder the list with native drag-and-drop
 *     (persisted via POST /api/lists/{list_type}/reorder)
 *   - Move a book to another list
 *     (POST /api/lists/{new_list} {book_id} — the backend already handles
 *     removal from the old list because reading_lists uses a single doc
 *     per (uid, book) and re-writing overwrites the `list` field)
 *   - Remove a book
 *     (DELETE /api/lists/{list_type}/{book_id})
 *
 * No React, no libraries — Vanilla JS + DOM.
 */
import { auth, apiFetch, onAuthReady } from "./auth-lib.js";
import { proxied } from "./proxied.js";

const VALID_LISTS = ["read", "reading", "want", "dropped"];
const LIST_META = {
  read:    { title: "Já li",       icon: "✓",  color: "#4CAF50" },
  reading: { title: "Lendo",       icon: "📖", color: "#0088A9" },
  want:    { title: "Quero ler",   icon: "★",  color: "#B08D57" },
  dropped: { title: "Parei de ler", icon: "⏹", color: "#8B8580" },
};

const params = new URLSearchParams(location.search);
const listKey = params.get("list");

const T  = (id) => document.querySelector(`[data-testid="${id}"]`);
const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

let bookSnapshots = {};
let currentOrder = []; // Ordered array of book_ids in this list
// Set of currently-selected book_ids. Persists across renders (and across
// pages) so the user can accumulate a selection while paginating.
const selected = new Set();
// Anchor for Shift+click range selection (last book toggled ON).
let lastSelectedBid = null;

// Pagination
const PAGE_SIZE = 9;
// Read initial page from URL (`?page=N`) so deep-links and bookmarks work.
// Falls back to 1 for missing/invalid values.
let currentPage = (() => {
  const raw = parseInt(params.get("page") || "1", 10);
  return Number.isFinite(raw) && raw >= 1 ? raw : 1;
})();

const totalPages = () => Math.max(1, Math.ceil(filteredOrder().length / PAGE_SIZE));
const pageSlice  = () => {
  const start = (currentPage - 1) * PAGE_SIZE;
  return filteredOrder().slice(start, start + PAGE_SIZE);
};

// Client-side filter — matches title (from bookSnapshots) OR book_id if
// snapshot is missing. Case-insensitive substring. Empty query = all books.
let searchQuery = "";
function filteredOrder() {
  if (!searchQuery) return currentOrder;
  const q = searchQuery.toLowerCase();
  return currentOrder.filter((bid) => {
    const snap = bookSnapshots[bid];
    const title = (snap?.name || "").toLowerCase();
    return title.includes(q) || bid.toLowerCase().includes(q);
  });
}

// ---------------------------------------------------------------------------
// Init: guard invalid params, require auth, then load data.
// ---------------------------------------------------------------------------
if (!listKey || !VALID_LISTS.includes(listKey)) {
  showStatus("Lista inválida. Escolha uma das listas na sua estante.", "error");
} else {
  const meta = LIST_META[listKey];
  document.title = `Karaboudjan.art | ${meta.title}`;
  T("rl-title").textContent = `${meta.icon} ${meta.title}`;
  document.documentElement.style.setProperty("--rl-accent", meta.color);
}

onAuthReady(async () => {
  if (!auth.currentUser) {
    // Redirect to login preserving intent
    const next = encodeURIComponent(location.pathname + location.search);
    location.href = `login.html?next=${next}`;
    return;
  }
  if (!listKey || !VALID_LISTS.includes(listKey)) return;
  await loadList();
});

async function loadList() {
  try {
    const r = await apiFetch("/lists/me");
    if (!r.ok) {
      showStatus("Não foi possível carregar a lista. Tente novamente.", "error");
      return;
    }
    const data = await r.json();
    // Backend returns lists at the top level: {read:[...], reading:[...], ...}
    const list = data?.[listKey] || [];
    currentOrder = list.map((b) => b.book_id);

    if (currentOrder.length === 0) {
      T("rl-count").textContent = "0 livros";
      T("rl-empty").hidden = false;
      T("rl-grid").innerHTML = "";
      return;
    }

    // Fetch book snapshots in one shot for cover/title/year metadata.
    const rS = await apiFetch(`/books/snapshots?ids=${encodeURIComponent(currentOrder.join(","))}`);
    if (rS.ok) {
      const sd = await rS.json();
      bookSnapshots = sd.books || {};
    }
    renderGrid();
  } catch (e) {
    console.error(e);
    showStatus(`Erro: ${e.message}`, "error");
  }
}

function renderGrid() {
  T("rl-empty").hidden = true;
  T("rl-count").textContent = `${currentOrder.length} ${currentOrder.length === 1 ? "livro" : "livros"}`;

  // Clamp page after mutations (e.g. bulk-remove that shrinks the list).
  const pages = totalPages();
  const before = currentPage;
  if (currentPage > pages) currentPage = pages;
  if (currentPage < 1) currentPage = 1;
  // If the clamp changed the page, silently update the URL (replaceState so
  // we don't pollute the history stack with side-effects of mutations).
  if (before !== currentPage) syncUrlToPage({ push: false });

  const slice = pageSlice();
  T("rl-grid").innerHTML = slice.map((bid) => bookCardHTML(bid)).join("");

  // Empty search state — the list has books but the query matched none.
  const hasSearchNoMatch = searchQuery && currentOrder.length > 0 && slice.length === 0;
  if (hasSearchNoMatch) {
    T("rl-grid").innerHTML = `
      <div class="rl-search-empty" data-testid="rl-search-empty">
        <p>Nenhum livro nesta lista corresponde a <strong>“${escapeHtml(searchQuery)}”</strong>.</p>
      </div>
    `;
  }

  // Purge stale selections (books that no longer exist in this list)
  for (const bid of Array.from(selected)) {
    if (!currentOrder.includes(bid)) selected.delete(bid);
  }
  // Toolbar + searchbar visible whenever the list has ≥1 book.
  T("rl-toolbar").hidden = currentOrder.length === 0;
  T("rl-searchbar").hidden = currentOrder.length === 0;

  // Pagination visibility + indicator update.
  const pag = T("rl-pagination");
  pag.hidden = pages <= 1 || hasSearchNoMatch;
  T("rl-page-indicator").textContent = `${currentPage} / ${pages}`;
  pag.querySelector('[data-role="page-prev"]').disabled = currentPage <= 1;
  pag.querySelector('[data-role="page-next"]').disabled = currentPage >= pages;

  wireCards();
  updateSelectionUI();
}

// Basic HTML escape for user-supplied strings dropped into templates.
function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function bookCardHTML(bookId) {
  const snap = bookSnapshots[bookId] || {};
  const title = snap.name || "Livro";
  const yearMatch = String(snap.date || "").match(/\d{4}/);
  const year = yearMatch ? yearMatch[0] : "";
  const coverUrl = snap.cover_image || "";
  const coverStyle = coverUrl
    ? `style="background-image:url('${coverUrl.startsWith("/api/") ? coverUrl : proxied(coverUrl, { w: 400, q: 82 })}')"`
    : "";

  const otherLists = VALID_LISTS.filter((l) => l !== listKey);
  const moveOptions = otherLists.map((lk) =>
    `<button type="button" class="rl-menu__item" data-role="move" data-target="${lk}" data-testid="rl-move-${bookId}-${lk}">${LIST_META[lk].icon} Mover para <strong>${esc(LIST_META[lk].title)}</strong></button>`
  ).join("");

  return `
    <article
      class="rl-card ${selected.has(bookId) ? 'is-selected' : ''}"
      role="listitem"
      draggable="true"
      data-book-id="${esc(bookId)}"
      data-testid="rl-card-${esc(bookId)}"
    >
      <label class="rl-card__checkbox" data-testid="rl-check-label-${esc(bookId)}" title="Selecionar">
        <input type="checkbox" data-role="select" data-book="${esc(bookId)}"
               data-testid="rl-check-${esc(bookId)}"
               ${selected.has(bookId) ? "checked" : ""} />
        <span class="rl-card__checkbox-box" aria-hidden="true"></span>
      </label>
      <span class="rl-card__handle" aria-hidden="true" title="Arraste para reordenar">☰</span>

      <a class="rl-card__link" href="details.html?id=${encodeURIComponent(bookId)}&area=books" aria-label="${esc(title)}">
        <div class="rl-card__cover" ${coverStyle}>
          ${coverUrl ? "" : `<span class="rl-card__cover-initial">${esc((title || "?").slice(0,1).toUpperCase())}</span>`}
        </div>
      </a>

      <div class="rl-card__body">
        <a class="rl-card__title-link" href="details.html?id=${encodeURIComponent(bookId)}&area=books">
          <h3 class="rl-card__title">${esc(title)}</h3>
        </a>
        ${year ? `<p class="rl-card__year">${esc(year)}</p>` : ""}
      </div>

      <div class="rl-card__actions">
        <div class="rl-menu">
          <button type="button" class="rl-menu__trigger" data-role="menu-toggle" aria-haspopup="true" aria-expanded="false" data-testid="rl-menu-${bookId}" aria-label="Ações">⋯</button>
          <div class="rl-menu__panel" hidden>
            ${moveOptions}
            <button type="button" class="rl-menu__item rl-menu__item--danger" data-role="remove" data-testid="rl-remove-${bookId}">✕ Remover da lista</button>
          </div>
        </div>
      </div>
    </article>
  `;
}

// ---------------------------------------------------------------------------
// Wire per-card interactions: menu toggle, move-to-list, remove, drag-drop.
// ---------------------------------------------------------------------------
function wireCards() {
  const grid = T("rl-grid");

  // Close all menus on outside click (single listener, idempotent)
  if (!wireCards._outsideBound) {
    document.addEventListener("click", (e) => {
      if (e.target.closest(".rl-menu")) return;
      document.querySelectorAll(".rl-menu__panel").forEach((p) => (p.hidden = true));
      document.querySelectorAll(".rl-menu__trigger").forEach((t) => t.setAttribute("aria-expanded", "false"));
    });
    wireCards._outsideBound = true;
  }

  grid.querySelectorAll(".rl-card").forEach((card) => {
    const bid = card.dataset.bookId;

    // Selection — we listen on the LABEL and preventDefault, which stops
    // the browser from forwarding a synthetic click to the inner <input>.
    // This eliminates a subtle race where the label's default action would
    // toggle the checkbox back AFTER our range logic ran, causing the last
    // shift-clicked card to appear unselected (bug reported by the user).
    const label = card.querySelector('.rl-card__checkbox');
    if (label) {
      label.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();

        if (e.shiftKey && lastSelectedBid && lastSelectedBid !== bid) {
          const from = currentOrder.indexOf(lastSelectedBid);
          const to   = currentOrder.indexOf(bid);
          if (from >= 0 && to >= 0) {
            const [lo, hi] = from < to ? [from, to] : [to, from];
            const wantOn = selected.has(lastSelectedBid);
            for (let i = lo; i <= hi; i++) {
              const rb = currentOrder[i];
              if (wantOn) selected.add(rb); else selected.delete(rb);
            }
            lastSelectedBid = bid;
            reflectSelectionOnCards();
            updateSelectionUI();
            return;
          }
        }

        // Regular click → toggle just this book.
        if (selected.has(bid)) {
          selected.delete(bid);
        } else {
          selected.add(bid);
          lastSelectedBid = bid;
        }
        reflectSelectionOnCards();
        updateSelectionUI();
      });
    }

    // Menu toggle
    const trigger = card.querySelector('[data-role="menu-toggle"]');
    const panel = card.querySelector(".rl-menu__panel");
    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      const wasOpen = !panel.hidden;
      // Close other menus first
      document.querySelectorAll(".rl-menu__panel").forEach((p) => (p.hidden = true));
      document.querySelectorAll(".rl-menu__trigger").forEach((t) => t.setAttribute("aria-expanded", "false"));
      panel.hidden = wasOpen;
      trigger.setAttribute("aria-expanded", wasOpen ? "false" : "true");
    });

    // Move to another list
    card.querySelectorAll('[data-role="move"]').forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const target = btn.dataset.target;
        panel.hidden = true;
        await moveBook(bid, target, card);
      });
    });

    // Remove from list
    card.querySelector('[data-role="remove"]').addEventListener("click", async (e) => {
      e.stopPropagation();
      panel.hidden = true;
      await removeBook(bid, card);
    });

    // Drag-drop reorder
    wireDrag(card);
  });
}

// ---------------------------------------------------------------------------
// Drag-and-drop reorder.
// ---------------------------------------------------------------------------
let draggedBid = null;

function wireDrag(card) {
  card.addEventListener("dragstart", (e) => {
    draggedBid = card.dataset.bookId;
    card.classList.add("is-dragging");
    try {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", draggedBid);
    } catch { /* noop */ }
  });
  card.addEventListener("dragend", () => {
    card.classList.remove("is-dragging");
    document.querySelectorAll(".rl-card").forEach((c) => c.classList.remove("is-drop-target"));
    draggedBid = null;
  });
  card.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (!draggedBid || card.dataset.bookId === draggedBid) return;
    card.classList.add("is-drop-target");
  });
  card.addEventListener("dragleave", () => card.classList.remove("is-drop-target"));
  card.addEventListener("drop", async (e) => {
    e.preventDefault();
    card.classList.remove("is-drop-target");
    const targetBid = card.dataset.bookId;
    if (!draggedBid || targetBid === draggedBid) return;

    const from = currentOrder.indexOf(draggedBid);
    const to = currentOrder.indexOf(targetBid);
    if (from < 0 || to < 0) return;

    const next = [...currentOrder];
    next.splice(from, 1);
    next.splice(to, 0, draggedBid);
    const prev = currentOrder;
    currentOrder = next;
    renderGrid();

    // Persist
    const r = await apiFetch(`/lists/${listKey}/reorder`, {
      method: "POST",
      body: JSON.stringify({ book_ids: currentOrder }),
    });
    if (!r.ok) {
      currentOrder = prev;
      renderGrid();
      showStatus("Erro ao salvar a nova ordem. Tente de novo.", "error");
    }
  });
}

// ---------------------------------------------------------------------------
// Move / Remove actions.
// ---------------------------------------------------------------------------
async function moveBook(bookId, targetList, cardEl) {
  cardEl.classList.add("is-busy");
  // Backend uses a single doc per (uid, book) — POSTing to a different list
  // simply overwrites the `list` field, atomically moving the book.
  const r = await apiFetch(`/lists/${targetList}`, {
    method: "POST",
    body: JSON.stringify({ book_id: bookId }),
  });
  cardEl.classList.remove("is-busy");
  if (!r.ok) {
    showStatus("Não foi possível mover o livro.", "error");
    return;
  }
  // Remove card locally + update order
  currentOrder = currentOrder.filter((b) => b !== bookId);
  renderGrid();
  showStatus(`Movido para ${LIST_META[targetList].title}.`, "ok");
}

async function removeBook(bookId, cardEl) {
  cardEl.classList.add("is-busy");
  const r = await apiFetch(`/lists/${listKey}/${encodeURIComponent(bookId)}`, {
    method: "DELETE",
  });
  cardEl.classList.remove("is-busy");
  if (!r.ok) {
    showStatus("Não foi possível remover o livro.", "error");
    return;
  }
  currentOrder = currentOrder.filter((b) => b !== bookId);
  renderGrid();
  showStatus("Livro removido.", "ok");
}

// ---------------------------------------------------------------------------
// Bulk selection: toolbar (select-all / invert) + floating actionbar
// (bulk move / bulk remove). Wired once on module load; the actionbar's
// "Mover para…" panel is populated dynamically based on the current list.
// ---------------------------------------------------------------------------
function updateSelectionUI() {
  const n = selected.size;
  const toolbar = T("rl-toolbar");
  const actionbar = T("rl-actionbar");
  const selCountEl = T("rl-selected-count");
  const actCountEl = T("rl-actionbar-count");
  if (selCountEl) selCountEl.textContent = `${n} ${n === 1 ? "selecionado" : "selecionados"}`;
  if (actCountEl) actCountEl.textContent = `${n} ${n === 1 ? "selecionado" : "selecionados"}`;

  if (actionbar) actionbar.hidden = n === 0;

  // "Select all" checkbox reflects the state: none / all / indeterminate.
  if (toolbar) {
    const allBox = toolbar.querySelector('[data-role="select-all"]');
    if (allBox) {
      allBox.checked = n > 0 && n === currentOrder.length;
      allBox.indeterminate = n > 0 && n < currentOrder.length;
    }
  }
}

function wireBulkToolbar() {
  const toolbar = T("rl-toolbar");
  if (!toolbar) return;
  const allBox = toolbar.querySelector('[data-role="select-all"]');
  const clearBtn = toolbar.querySelector('[data-role="clear-selection"]');

  allBox.addEventListener("change", () => {
    if (allBox.checked) currentOrder.forEach((b) => selected.add(b));
    else selected.clear();
    lastSelectedBid = null;
    reflectSelectionOnCards();
    updateSelectionUI();
  });

  clearBtn.addEventListener("click", () => {
    selected.clear();
    lastSelectedBid = null;
    reflectSelectionOnCards();
    updateSelectionUI();
  });
}

function reflectSelectionOnCards() {
  document.querySelectorAll(".rl-card").forEach((card) => {
    const b = card.dataset.bookId;
    const on = selected.has(b);
    card.classList.toggle("is-selected", on);
    const cb = card.querySelector('[data-role="select"]');
    if (cb) cb.checked = on;
  });
}

function wireBulkActionbar() {
  const actionbar = T("rl-actionbar");
  if (!actionbar) return;

  const moveToggle = actionbar.querySelector('[data-role="bulk-move-toggle"]');
  const movePanel  = actionbar.querySelector('[data-role="bulk-move-panel"]');
  const removeBtn  = actionbar.querySelector('[data-role="bulk-remove"]');
  const clearBtn   = actionbar.querySelector('[data-role="bulk-clear"]');

  // Populate the move panel with the OTHER 3 lists once.
  const otherLists = VALID_LISTS.filter((l) => l !== listKey);
  movePanel.innerHTML = otherLists.map((lk) =>
    `<button type="button" class="rl-menu__item" data-role="bulk-move" data-target="${lk}" data-testid="rl-bulk-move-${lk}">${LIST_META[lk].icon} Mover para <strong>${esc(LIST_META[lk].title)}</strong></button>`
  ).join("");

  moveToggle.addEventListener("click", (e) => {
    e.stopPropagation();
    movePanel.hidden = !movePanel.hidden;
  });
  document.addEventListener("click", (e) => {
    if (e.target.closest('[data-role="bulk-move-toggle"], [data-role="bulk-move-panel"]')) return;
    movePanel.hidden = true;
  });
  movePanel.querySelectorAll('[data-role="bulk-move"]').forEach((btn) => {
    btn.addEventListener("click", async () => {
      const target = btn.dataset.target;
      movePanel.hidden = true;
      await bulkMove(target);
    });
  });

  removeBtn.addEventListener("click", async () => {
    await bulkRemove();
  });
  clearBtn.addEventListener("click", () => {
    selected.clear();
    reflectSelectionOnCards();
    updateSelectionUI();
  });
}

async function bulkMove(targetList) {
  const ids = Array.from(selected);
  if (ids.length === 0) return;
  disableActionbar(true);
  // Fire in parallel — each move POST rewrites the single doc's `list`
  // field so this is atomic per-book. Failures are collected and reported.
  const results = await Promise.allSettled(
    ids.map((bid) => apiFetch(`/lists/${targetList}`, {
      method: "POST",
      body: JSON.stringify({ book_id: bid }),
    })),
  );
  const okIds = ids.filter((_, i) => results[i].status === "fulfilled" && results[i].value.ok);
  const failCount = ids.length - okIds.length;

  currentOrder = currentOrder.filter((b) => !okIds.includes(b));
  okIds.forEach((b) => selected.delete(b));
  renderGrid();
  disableActionbar(false);

  if (failCount === 0) {
    showStatus(`${okIds.length} ${okIds.length === 1 ? "livro movido" : "livros movidos"} para ${LIST_META[targetList].title}.`, "ok");
  } else if (okIds.length === 0) {
    showStatus("Não foi possível mover os livros. Tente novamente.", "error");
  } else {
    showStatus(`${okIds.length} movidos, ${failCount} falharam.`, "error");
  }
}

async function bulkRemove() {
  const ids = Array.from(selected);
  if (ids.length === 0) return;
  disableActionbar(true);
  const results = await Promise.allSettled(
    ids.map((bid) => apiFetch(`/lists/${listKey}/${encodeURIComponent(bid)}`, {
      method: "DELETE",
    })),
  );
  const okIds = ids.filter((_, i) => results[i].status === "fulfilled" && results[i].value.ok);
  const failCount = ids.length - okIds.length;

  currentOrder = currentOrder.filter((b) => !okIds.includes(b));
  okIds.forEach((b) => selected.delete(b));
  renderGrid();
  disableActionbar(false);

  if (failCount === 0) {
    showStatus(`${okIds.length} ${okIds.length === 1 ? "livro removido" : "livros removidos"}.`, "ok");
  } else if (okIds.length === 0) {
    showStatus("Não foi possível remover os livros. Tente novamente.", "error");
  } else {
    showStatus(`${okIds.length} removidos, ${failCount} falharam.`, "error");
  }
}

function disableActionbar(disabled) {
  const bar = T("rl-actionbar");
  if (!bar) return;
  bar.querySelectorAll("button").forEach((b) => (b.disabled = disabled));
  bar.classList.toggle("is-busy", disabled);
}

function wirePagination() {
  const pag = T("rl-pagination");
  if (!pag) return;
  pag.querySelector('[data-role="page-prev"]').addEventListener("click", () => {
    if (currentPage > 1) {
      currentPage -= 1;
      renderGrid();
      syncUrlToPage({ push: true });
      T("rl-grid").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
  pag.querySelector('[data-role="page-next"]').addEventListener("click", () => {
    if (currentPage < totalPages()) {
      currentPage += 1;
      renderGrid();
      syncUrlToPage({ push: true });
      T("rl-grid").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  // Browser back/forward should revisit paginated slices without a full
  // page reload. Only the grid re-renders; the URL is the source of truth.
  window.addEventListener("popstate", () => {
    const url = new URL(location.href);
    const raw = parseInt(url.searchParams.get("page") || "1", 10);
    const next = Number.isFinite(raw) && raw >= 1 ? raw : 1;
    if (next !== currentPage) {
      currentPage = next;
      renderGrid();
    }
  });
}

// Keep the URL query param in sync with the current page. `push:true` adds
// a new history entry (so back/forward buttons work); `push:false` uses
// replaceState (used for clamping after mutations that shrink the list —
// we don't want those to pollute the history stack).
function syncUrlToPage({ push = false } = {}) {
  const url = new URL(location.href);
  if (currentPage <= 1) url.searchParams.delete("page");
  else url.searchParams.set("page", String(currentPage));
  const method = push ? "pushState" : "replaceState";
  history[method]({ page: currentPage }, "", url.toString());
}

function wireKeyboardShortcuts() {
  document.addEventListener("keydown", (e) => {
    // Skip when user is typing in an input/textarea/contenteditable
    const t = e.target;
    const inField = t && (
      t.tagName === "INPUT" ||
      t.tagName === "TEXTAREA" ||
      t.isContentEditable
    );
    if (inField) return;

    // Esc → cancel selection
    if (e.key === "Escape" && selected.size > 0) {
      selected.clear();
      lastSelectedBid = null;
      reflectSelectionOnCards();
      updateSelectionUI();
      e.preventDefault();
      return;
    }

    // Ctrl/Cmd+A → select all in list (across pages)
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") {
      if (currentOrder.length === 0) return;
      currentOrder.forEach((b) => selected.add(b));
      reflectSelectionOnCards();
      updateSelectionUI();
      e.preventDefault();
    }
  });
}

function wireSearch() {
  const input = T("rl-search");
  const clearBtn = document.querySelector('[data-role="search-clear"]');
  if (!input || !clearBtn) return;

  // 200ms debounce → filter cards without hitting the network (all data is
  // already in `bookSnapshots`). Empty query resets pagination to page 1.
  let debounceTimer = null;
  const apply = () => {
    const raw = input.value.trim();
    if (raw === searchQuery) return;
    searchQuery = raw;
    currentPage = 1;
    clearBtn.hidden = !raw;
    renderGrid();
  };
  input.addEventListener("input", () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(apply, 200);
  });
  clearBtn.addEventListener("click", () => {
    input.value = "";
    if (debounceTimer) clearTimeout(debounceTimer);
    apply();
    input.focus();
  });
}

// One-time wiring for the toolbar + actionbar. Cards will call
// updateSelectionUI() to sync counts and toggle bar visibility.
wireBulkToolbar();
wireBulkActionbar();
wirePagination();
wireKeyboardShortcuts();
wireSearch();

// ---------------------------------------------------------------------------
// Status toast (auto-dismiss).
// ---------------------------------------------------------------------------
let statusTimer = null;
function showStatus(msg, kind) {
  const el = T("rl-status");
  el.textContent = msg;
  el.hidden = false;
  el.classList.remove("is-error", "is-ok");
  el.classList.add(kind === "error" ? "is-error" : "is-ok");
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { el.hidden = true; }, 3200);
}
