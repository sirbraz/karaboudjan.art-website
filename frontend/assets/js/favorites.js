/*
 * favorites.js — "Minha Estante" (rebrand from Favoritos).
 * Renders the logged-in user's personal shelf:
 *   - 4 area shelves (Livros / Filmes / Séries / Pessoas) — carousels of
 *     favorited posts, 4 cards per view + prev/next arrows.
 *   - 1 collections shelf — owner's collections (public + private), also
 *     as a 4-card carousel.
 *
 * Each favorite card includes an inline "+ Adicionar à coleção" popover
 * that lists the user's collections and a "+ Nova coleção" shortcut so
 * organising favourites into named shelves takes one click.
 */
import { API, auth, apiFetch, onAuthReady, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { promptDialog, alertDialog } from "./ui-modal.js";

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };
const AREAS = ["films", "series", "people"]; // "books" now uses reading-list sub-shelves
const LIST_LABELS = { read: "Já li", reading: "Lendo", want: "Quero ler", dropped: "Parei de ler" };
const LIST_ORDER = ["read", "reading", "want", "dropped"];

let allFavorites = [];
let collections = [];
let readingLists = { read: [], reading: [], want: [], dropped: [] };
let bookSnapshots = {};

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
function stripHtml(html) {
  const tmp = document.createElement("div");
  tmp.innerHTML = html || "";
  return (tmp.textContent || "").replace(/\s+/g, " ").trim();
}
function absUrl(url) {
  if (!url) return "";
  if (url.startsWith("/api/")) return `${API.replace(/\/api$/, "")}${url}`;
  return url;
}
function showToast(message) {
  let node = document.getElementById("__karaboudjan_toast");
  if (!node) {
    node = document.createElement("div");
    node.id = "__karaboudjan_toast";
    node.className = "ka-toast";
    node.setAttribute("role", "status");
    node.setAttribute("aria-live", "polite");
    document.body.appendChild(node);
  }
  node.textContent = message;
  node.classList.add("is-visible");
  clearTimeout(node._t);
  node._t = setTimeout(() => node.classList.remove("is-visible"), 2400);
}

// ---------------------------------------------------------------------------
// Card templates
// ---------------------------------------------------------------------------
function favoriteCardHTML(p) {
  const av = p.author_image
    ? `<img class="shelf-card__avatar" src="${p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image,{w:80,q:80})}" alt="" onerror="this.remove()"/>`
    : `<span class="shelf-card__avatar shelf-card__avatar--initial">${(p.author_name || p.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
  const badge = p.author_is_curator
    ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
    : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
  const rawPreview = p.blurb ? p.blurb : stripHtml(p.body || "");
  const preview = rawPreview.slice(0, 120);
  const previewTail = rawPreview.length > 120 ? "…" : "";

  // Cover mini — either the article's real cover or a color tile with the title's initial
  const initial = (p.title || "?").trim().slice(0, 1).toUpperCase();
  const coverInner = p.cover_image
    ? `<img src="${absUrl(p.cover_image)}" alt="" onerror="this.remove()"/>`
    : `<span class="shelf-card__cover-initial">${esc(initial)}</span>`;
  const coverArea = p.area === "films" ? "films" : (p.area === "series" ? "series" : (p.area === "people" ? "people" : "books"));

  return `
    <article class="shelf-card shelf-card--clickable" data-post-id="${p.id}" data-testid="shelf-card-${p.id}">
      <a class="shelf-card__cover-link" href="post.html?id=${encodeURIComponent(p.id)}" aria-label="Abrir ${esc(p.title || 'publicação')}">
        <div class="shelf-card__cover shelf-card__cover--${coverArea}">${coverInner}</div>
      </a>
      <div class="shelf-card__body">
        <span class="shelf-card__area">${AREA_LABEL[p.area] || p.area}</span>
        <a class="shelf-card__title-link" href="post.html?id=${encodeURIComponent(p.id)}" data-testid="shelf-card-open-${p.id}">
          <h3 class="shelf-card__title">${esc(p.title || "(sem título)")}</h3>
        </a>
        <p class="shelf-card__preview">${esc(preview)}${previewTail}</p>
        <div class="shelf-card__author">
          ${av}
          <span>${esc(p.author_name || p.author_username || 'Anônimo')}${badge}</span>
        </div>
        <div class="shelf-card__actions">
          <button type="button" class="shelf-card__add-btn" data-role="add-to-col" data-post="${p.id}" data-testid="shelf-add-col-${p.id}" title="Adicionar à coleção">
            <span aria-hidden="true">＋</span>
            <span class="shelf-card__add-btn-label">Adicionar à coleção</span>
          </button>
          <button type="button" class="shelf-card__fav-btn" data-role="unfav" data-post="${p.id}" data-testid="shelf-unfav-${p.id}" aria-label="Remover dos salvos" title="Remover dos salvos">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
          </button>
        </div>
      </div>
    </article>`;
}

function collectionCardHTML(c) {
  const items = c.items || [];
  const preview = (c.preview_posts || []).slice(0, 4);
  // 4-tile mini mosaic when preview available, else color tile with name initial
  let coverInner;
  if (c.cover_image) {
    coverInner = `<img src="${absUrl(c.cover_image)}" alt="" onerror="this.remove()"/>`;
  } else if (preview.length) {
    const tiles = [];
    for (let i = 0; i < 4; i++) {
      const p = preview[i];
      if (p && p.cover_image) {
        tiles.push(`<span class="shelf-card__mosaic-tile"><img src="${absUrl(p.cover_image)}" alt="" onerror="this.remove()"/></span>`);
      } else {
        const areaColor = p?.area === "films" ? "#5B21B6" : (p?.area === "series" ? "#065F46" : (p?.area === "people" ? "#B45309" : "#0088A9"));
        tiles.push(`<span class="shelf-card__mosaic-tile" style="background:${areaColor}"></span>`);
      }
    }
    coverInner = `<div class="shelf-card__mosaic">${tiles.join("")}</div>`;
  } else {
    coverInner = `<span class="shelf-card__cover-initial">${esc((c.name || "?").slice(0,1).toUpperCase())}</span>`;
  }
  const badges = [];
  if (c.is_private) badges.push('<span class="shelf-card__badge" title="Coleção privada">🔒</span>');
  if (c.pinned_as_featured) badges.push('<span class="shelf-card__badge" title="Fixada como destaque">📌</span>');

  return `
    <article class="shelf-card shelf-card--collection" data-testid="shelf-collection-${c.id}">
      <a class="shelf-card__cover-link" href="collection.html?id=${encodeURIComponent(c.id)}" data-testid="shelf-collection-open-${c.id}">
        <div class="shelf-card__cover shelf-card__cover--collection">${coverInner}</div>
      </a>
      <div class="shelf-card__body">
        <span class="shelf-card__area">${c.dominant_area ? AREA_LABEL[c.dominant_area] : "Coleção"}</span>
        <a class="shelf-card__title-link" href="collection.html?id=${encodeURIComponent(c.id)}">
          <h3 class="shelf-card__title">${esc(c.name || "Coleção")}${badges.join("")}</h3>
        </a>
        ${c.description ? `<p class="shelf-card__preview">${esc(c.description)}</p>` : ""}
        <div class="shelf-card__meta">
          <span>${items.length} ${items.length === 1 ? "item" : "itens"}</span>
        </div>
      </div>
    </article>`;
}

// ---------------------------------------------------------------------------
// Book card (for reading-list sub-shelves in the Livros section)
// ---------------------------------------------------------------------------
function bookCardHTML(bookId, listKey) {
  const snap = bookSnapshots[bookId] || {};
  const title = snap.name || "Livro";
  // Extract 4-digit year from any date-like string (accepts ISO or PT-BR).
  const yearMatch = String(snap.date || "").match(/\d{4}/);
  const year = yearMatch ? yearMatch[0] : "";
  const coverUrl = snap.cover_image || "";
  const coverStyle = coverUrl
    ? `style="background-image:url('${coverUrl.startsWith('/api/') ? coverUrl : proxied(coverUrl, {w:400,q:82})}')"`
    : "";
  const titleShort = title.length > 30 ? title.slice(0, 30) + "…" : title;
  return `
    <article class="shelf-book" data-book-id="${esc(bookId)}" data-list="${listKey}" data-testid="shelf-book-card-${esc(bookId)}">
      <a class="shelf-book__link" href="details.html?id=${encodeURIComponent(bookId)}&area=books" aria-label="${esc(title)}">
        <div class="shelf-book__cover" ${coverStyle}>
          ${coverUrl ? "" : `<span class="shelf-book__cover-initial">${esc((title || "?").slice(0,1).toUpperCase())}</span>`}
          <span class="shelf-book__ribbon shelf-book__ribbon--${listKey}" aria-hidden="true"></span>
        </div>
        <h3 class="shelf-book__title">${esc(titleShort)}</h3>
        ${year ? `<p class="shelf-book__year">${esc(year)}</p>` : ""}
      </a>
      <button type="button" class="shelf-book__remove" data-role="unlist" data-book="${esc(bookId)}" data-list="${listKey}" data-testid="shelf-unlist-${esc(bookId)}" aria-label="Remover da lista" title="Remover da lista">×</button>
    </article>`;
}

// ---------------------------------------------------------------------------
// Rendering pipeline
// ---------------------------------------------------------------------------
async function render() {
  // Wait for Firebase Auth to hydrate from IndexedDB before deciding.
  await new Promise((r) => { const un = onAuthReady((u) => { un(); r(u); }); });
  if (!auth.currentUser) { window.location.replace("/pages/login.html"); return; }

  const [rF, rC, rL] = await Promise.all([
    apiFetch("/favorites/me?limit=100"),
    apiFetch("/collections/me"),
    apiFetch("/lists/me"),
  ]);
  allFavorites = rF.ok ? ((await rF.json()).results || []) : [];
  collections = rC.ok ? ((await rC.json()).results || []) : [];
  readingLists = rL.ok ? await rL.json() : { read: [], reading: [], want: [], dropped: [] };

  // Batch-fetch book snapshots for all book_ids across the 4 lists.
  const allBookIds = new Set();
  for (const k of LIST_ORDER) {
    for (const it of (readingLists[k] || [])) {
      if (it.book_id) allBookIds.add(it.book_id);
    }
  }
  if (allBookIds.size > 0) {
    try {
      const idsParam = Array.from(allBookIds).join(",");
      const rB = await apiFetch(`/books/snapshots?ids=${encodeURIComponent(idsParam)}`);
      if (rB.ok) {
        const data = await rB.json();
        bookSnapshots = data.books || {};
      }
    } catch (e) { console.warn("book snapshots failed", e); }
  }

  document.getElementById("me-loading").hidden = true;
  document.getElementById("me-content").hidden = false;

  // Render Livros section (reading-list sub-shelves)
  const booksSection = document.querySelector('[data-testid="shelf-section-books"]');
  const totalBooks = LIST_ORDER.reduce((n, k) => n + (readingLists[k]?.length || 0), 0);
  let anyContent = totalBooks > 0;
  if (booksSection) {
    booksSection.hidden = totalBooks === 0;
    booksSection.querySelector('[data-role="count"]').textContent = totalBooks;
    booksSection.querySelectorAll('.shelf-sublist').forEach((sub) => {
      const listKey = sub.dataset.list;
      const items = readingLists[listKey] || [];
      sub.querySelector('[data-role="sub-count"]').textContent = items.length;
      const track = sub.querySelector('[data-role="track"]');
      if (items.length) {
        track.innerHTML = items.map((it) => bookCardHTML(it.book_id, listKey)).join("");
      } else {
        track.innerHTML = `<div class="shelf-sublist__empty">Nenhum livro em "${LIST_LABELS[listKey]}".</div>`;
      }
      wireCarousel(sub);
    });
  }

  // Films / Series / People — saved posts (unchanged, minus books)
  const byArea = { films: [], series: [], people: [] };
  for (const p of allFavorites) {
    if (byArea[p.area]) byArea[p.area].push(p);
  }

  for (const area of AREAS) {
    const section = document.querySelector(`[data-testid="shelf-section-${area}"]`);
    const items = byArea[area];
    if (!items.length) { section.hidden = true; continue; }
    anyContent = true;
    section.hidden = false;
    section.querySelector('[data-role="count"]').textContent = items.length;
    wirePaginatedSection(section, items, {
      renderCard: favoriteCardHTML,
      matchesFilter: matchesFavorite,
    });
  }

  const colSection = document.querySelector('[data-testid="shelf-section-collections"]');
  if (collections.length) {
    anyContent = true;
    colSection.hidden = false;
    colSection.querySelector('[data-role="count"]').textContent = collections.length;
    wirePaginatedSection(colSection, collections, {
      renderCard: collectionCardHTML,
      matchesFilter: matchesCollection,
    });
  } else {
    colSection.hidden = true;
  }

  document.getElementById("me-empty").hidden = anyContent;
  wireGlobal();
}

// ---------------------------------------------------------------------------
// Carousel — used ONLY by the reading-list sub-shelves inside "Livros" now.
// Scroll by exactly the width of the visible viewport.
// ---------------------------------------------------------------------------
function wireCarousel(section) {
  const track = section.querySelector('[data-role="track"]');
  const prev = section.querySelector('[data-dir="prev"]');
  const next = section.querySelector('[data-dir="next"]');
  // Sublists (Já li / Lendo / Quero ler / Parei de ler) no longer have
  // prev/next arrows — they use a "Ver todos" link instead. Skip wiring
  // gracefully when either button is absent.
  if (!prev || !next) return;

  const updateArrows = () => {
    const atStart = track.scrollLeft <= 4;
    const atEnd   = track.scrollLeft + track.clientWidth >= track.scrollWidth - 4;
    prev.disabled = atStart;
    next.disabled = atEnd;
  };

  const scrollByAmount = (dir) => {
    // Prefer scrolling by whole "cards" — measure the first card's width + gap
    const first = track.querySelector(".shelf-card, .shelf-book");
    if (!first) return;
    const style = getComputedStyle(track);
    const gap = parseFloat(style.columnGap || style.gap || "16") || 16;
    const step = (first.getBoundingClientRect().width + gap) * (dir === "prev" ? -1 : 1);
    track.scrollBy({ left: step, behavior: "smooth" });
  };

  prev.addEventListener("click", () => scrollByAmount("prev"));
  next.addEventListener("click", () => scrollByAmount("next"));
  track.addEventListener("scroll", updateArrows, { passive: true });
  requestAnimationFrame(updateArrows);
  setTimeout(updateArrows, 300);
}

// ---------------------------------------------------------------------------
// Paginated section — used by the 4 top-level shelves (Filmes / Séries /
// Pessoas / Coleções). Provides:
//   • debounced search input (case-insensitive match on title/blurb/author)
//   • client-side pagination (8 cards desktop, 4 mobile)
//   • prev/next PAGE arrows + "n/m" indicator
//   • empty-state when the filter matches nothing
// ---------------------------------------------------------------------------
const PAGE_SIZE_DESKTOP = 8;
const PAGE_SIZE_MOBILE  = 4;
function shelfPageSize() {
  return window.matchMedia && window.matchMedia("(max-width: 640px)").matches
    ? PAGE_SIZE_MOBILE
    : PAGE_SIZE_DESKTOP;
}

function matchesFavorite(p, q) {
  if (!q) return true;
  const hay = [
    p.title, p.blurb, p.body, p.author_name, p.author_username,
  ].map((s) => (s || "").toLowerCase()).join(" ");
  return hay.includes(q);
}
function matchesCollection(c, q) {
  if (!q) return true;
  const hay = [
    c.name, c.description,
    ...(c.items || []).map((it) => it.title || ""),
  ].map((s) => (s || "").toLowerCase()).join(" ");
  return hay.includes(q);
}

function wirePaginatedSection(section, items, { renderCard, matchesFilter }) {
  const track       = section.querySelector('[data-role="track"]');
  const searchInput = section.querySelector('[data-role="search"]');
  const prevBtn     = section.querySelector('[data-dir="prev"]');
  const nextBtn     = section.querySelector('[data-dir="next"]');
  const pageInd     = section.querySelector('[data-role="page-indicator"]');
  const emptyEl     = section.querySelector('[data-role="empty-filter"]');

  const state = { query: "", page: 1, all: items };
  section._paginatedState = state;

  const doRender = () => {
    const q = state.query.trim().toLowerCase();
    const filtered = state.all.filter((it) => matchesFilter(it, q));
    const size = shelfPageSize();
    const totalPages = Math.max(1, Math.ceil(filtered.length / size));
    if (state.page > totalPages) state.page = totalPages;
    if (state.page < 1) state.page = 1;
    const start = (state.page - 1) * size;
    const slice = filtered.slice(start, start + size);
    track.innerHTML = slice.map(renderCard).join("");
    pageInd.textContent = `${filtered.length ? state.page : 0}/${totalPages}`;
    prevBtn.disabled = state.page <= 1;
    nextBtn.disabled = state.page >= totalPages;
    // Show empty message only when there's a filter yielding zero results.
    // If items are exhausted without a filter, the section itself is hidden
    // by the caller — we don't need to render a message here.
    if (q && filtered.length === 0) {
      emptyEl.hidden = false;
      track.hidden = true;
    } else {
      emptyEl.hidden = true;
      track.hidden = false;
    }
  };

  let searchTimer = null;
  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = searchInput.value || "";
      state.page = 1;
      doRender();
    }, 180);
  });
  prevBtn.addEventListener("click", () => { state.page -= 1; doRender(); });
  nextBtn.addEventListener("click", () => { state.page += 1; doRender(); });

  // Re-render when the viewport crosses the mobile breakpoint so the
  // page size adapts (4 items on phone, 8 on desktop).
  let resizeTimer = null;
  let lastMobile = window.matchMedia("(max-width: 640px)").matches;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const now = window.matchMedia("(max-width: 640px)").matches;
      if (now !== lastMobile) {
        lastMobile = now;
        state.page = 1;
        doRender();
      }
    }, 200);
  });

  doRender();
}

// ---------------------------------------------------------------------------
// Global wiring — unfavorite / add-to-collection popover
// ---------------------------------------------------------------------------
let openPopover = null;

function wireGlobal() {
  document.addEventListener("click", async (e) => {
    // Close any open popover when clicking outside
    if (openPopover && !e.target.closest(".shelf-popover") && !e.target.closest('[data-role="add-to-col"]')) {
      openPopover.remove();
      openPopover = null;
    }

    const btn = e.target.closest("[data-role]");
    if (!btn) return;
    const role = btn.dataset.role;
    const pid = btn.dataset.post;

    if (role === "unfav") {
      btn.disabled = true;
      const r = await apiFetch(`/favorites/${pid}`, { method: "DELETE" });
      if (r.ok) {
        allFavorites = allFavorites.filter((f) => f.id !== pid);
        // Re-render each area section that holds this post — the paginated
        // state needs to be rebuilt so pagination indicators stay accurate.
        for (const area of AREAS) {
          const sec = document.querySelector(`[data-testid="shelf-section-${area}"]`);
          if (!sec) continue;
          const remain = allFavorites.filter((f) => f.area === area);
          if (!remain.length) { sec.hidden = true; continue; }
          sec.querySelector('[data-role="count"]').textContent = remain.length;
          wirePaginatedSection(sec, remain, {
            renderCard: favoriteCardHTML,
            matchesFilter: matchesFavorite,
          });
        }
      } else {
        btn.disabled = false;
      }
      return;
    }

    if (role === "unlist") {
      const bookId = btn.dataset.book;
      const listKey = btn.dataset.list;
      if (!bookId || !listKey) return;
      btn.disabled = true;
      const r = await apiFetch(`/lists/${listKey}/${encodeURIComponent(bookId)}`, { method: "DELETE" });
      if (r.ok) {
        btn.closest("article.shelf-book")?.remove();
        readingLists[listKey] = (readingLists[listKey] || []).filter((it) => it.book_id !== bookId);
        // Update the list's counter
        const sub = document.querySelector(`.shelf-sublist[data-list="${listKey}"]`);
        if (sub) sub.querySelector('[data-role="sub-count"]').textContent = readingLists[listKey].length;
        // Update total Books counter
        const booksSection = document.querySelector('[data-testid="shelf-section-books"]');
        const total = LIST_ORDER.reduce((n, k) => n + (readingLists[k]?.length || 0), 0);
        if (booksSection) {
          booksSection.querySelector('[data-role="count"]').textContent = total;
          if (total === 0) booksSection.hidden = true;
        }
        showToast("Removido da lista ✓");
      } else {
        btn.disabled = false;
      }
      return;
    }

    if (role === "add-to-col") {
      e.preventDefault();
      openAddToCollectionPopover(btn, pid);
      return;
    }
  });
}

function openAddToCollectionPopover(anchor, postId) {
  if (openPopover) { openPopover.remove(); openPopover = null; }

  const pop = document.createElement("div");
  pop.className = "shelf-popover";
  pop.setAttribute("role", "menu");
  pop.dataset.testid = `shelf-popover-${postId}`;

  const inColSet = new Set();
  for (const c of collections) {
    if ((c.items || []).some((it) => it.post_id === postId)) inColSet.add(c.id);
  }

  const items = collections.length
    ? collections.map((c) => `
        <button type="button" class="shelf-popover__item ${inColSet.has(c.id) ? 'is-in' : ''}"
                data-col-id="${c.id}" data-testid="shelf-popover-col-${c.id}"
                title="${inColSet.has(c.id) ? 'Já está nesta coleção' : 'Adicionar a esta coleção'}">
          <span class="shelf-popover__item-name">${esc(c.name || "Coleção")}${c.is_private ? ' <span class="shelf-popover__lock">🔒</span>' : ''}</span>
          <span class="shelf-popover__item-count">${(c.items || []).length}</span>
          ${inColSet.has(c.id) ? '<span class="shelf-popover__check" aria-hidden="true">✓</span>' : ''}
        </button>`).join("")
    : `<div class="shelf-popover__empty">Nenhuma coleção ainda.</div>`;

  pop.innerHTML = `
    <div class="shelf-popover__head">Adicionar a</div>
    <div class="shelf-popover__list">${items}</div>
    <button type="button" class="shelf-popover__new" data-role="popover-new" data-testid="shelf-popover-new">
      <span aria-hidden="true">＋</span> Nova coleção
    </button>
  `;

  document.body.appendChild(pop);
  openPopover = pop;

  // Position anchored to the button
  const rect = anchor.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  let top = rect.bottom + window.scrollY + 6;
  let left = rect.left + window.scrollX;
  if (left + popRect.width > window.innerWidth - 16) {
    left = window.innerWidth - popRect.width - 16;
  }
  pop.style.top = `${top}px`;
  pop.style.left = `${left}px`;

  // Wire item click
  pop.querySelectorAll(".shelf-popover__item[data-col-id]").forEach((el) => {
    el.addEventListener("click", async () => {
      const cid = el.dataset.colId;
      const c = collections.find((x) => x.id === cid);
      // Already contains item — show friendly info toast and close
      if (el.classList.contains("is-in")) {
        showToast(`Já está em "${c?.name || 'coleção'}"`);
        pop.remove();
        openPopover = null;
        return;
      }
      el.disabled = true;
      try {
        const r = await apiFetch(`/collections/${cid}/items`, {
          method: "POST",
          body: JSON.stringify({ post_id: postId }),
        });
        if (r.ok) {
          const updated = await r.json();
          if (c) c.items = updated.items;
          const cname = c?.name || "coleção";
          showToast(`Adicionado a "${cname}" ✓`);
          pop.remove();
          openPopover = null;
        } else {
          el.disabled = false;
          showToast(`Erro ao adicionar (${r.status})`);
        }
      } catch (err) {
        el.disabled = false;
        showToast(`Erro: ${err.message}`);
      }
    });
  });

  // "+ Nova coleção"
  pop.querySelector('[data-role="popover-new"]').addEventListener("click", async () => {
    const name = await promptDialog({
      title: "Nova coleção",
      message: "Dê um nome para a sua nova coleção — ela vai começar já com este item.",
      placeholder: "Ex: Livros pra ler no verão",
      confirmLabel: "Criar coleção",
      validate: (v) => {
        const s = (v || "").trim();
        if (s.length < 2) return "Digite pelo menos 2 caracteres.";
        if (s.length > 80) return "Máximo 80 caracteres.";
        return null;
      },
    });
    if (name === null) return;
    try {
      const rC = await apiFetch("/collections", {
        method: "POST", body: JSON.stringify({ name: name.trim() }),
      });
      if (!rC.ok) {
        await alertDialog({ title: "Erro", message: "Não foi possível criar a coleção." });
        return;
      }
      const newCol = await rC.json();
      // Add the item
      const rI = await apiFetch(`/collections/${newCol.id}/items`, {
        method: "POST", body: JSON.stringify({ post_id: postId }),
      });
      if (rI.ok) {
        const updated = await rI.json();
        newCol.items = updated.items;
      }
      collections.push(newCol);
      showToast(`"${newCol.name}" criada com este item ✓`);
      pop.remove();
      openPopover = null;
      // Show/update the Collections section
      const colSection = document.querySelector('[data-testid="shelf-section-collections"]');
      if (colSection) {
        colSection.hidden = false;
        colSection.querySelector('[data-role="count"]').textContent = collections.length;
        wirePaginatedSection(colSection, collections, {
          renderCard: collectionCardHTML,
          matchesFilter: matchesCollection,
        });
      }
    } catch (e) {
      await alertDialog({ title: "Erro", message: `Falha: ${e.message}` });
    }
  });
}

render();
