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
  T("rl-grid").innerHTML = currentOrder.map((bid) => bookCardHTML(bid)).join("");
  wireCards();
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
      class="rl-card"
      role="listitem"
      draggable="true"
      data-book-id="${esc(bookId)}"
      data-testid="rl-card-${esc(bookId)}"
    >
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
