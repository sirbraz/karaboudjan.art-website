/*
 * favorites.js — Lists favorited posts + named collections management.
 * Reuses the network-post card style. Collections support drag-free reorder
 * via up/down arrows for accessibility.
 */
import { auth, apiFetch, VERIFIED_SVG, CURATOR_SVG, SHARE_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { confirmDialog, promptDialog } from "./ui-modal.js";

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };
const loading = document.getElementById("fav-loading");
const empty   = document.getElementById("fav-empty");
const list    = document.getElementById("fav-list");

// Collections DOM
const colList = document.getElementById("col-list");
const colForm = document.getElementById("col-form");
const colCancel = document.getElementById("col-cancel");

let allFavorites = [];   // array of post objects
let collections = [];    // array of collection objects

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
function fmtDate(iso) {
  try { return new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "short" }); }
  catch { return ""; }
}
function stripHtml(html) {
  const tmp = document.createElement("div");
  tmp.innerHTML = html || "";
  return (tmp.textContent || "").replace(/\s+/g, " ").trim();
}

// Small transient toast for add/remove feedback. Uses a single reusable
// element so rapid successive toasts replace instead of stacking.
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

function cardHTML(p, extra = "") {
  const av = p.author_image
    ? `<img class="network-post__avatar" src="${p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image,{w:80,q:80})}" alt="" onerror="this.remove()"/>`
    : `<span class="network-post__avatar network-post__avatar--initial">${(p.author_name || p.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
  const badge = p.author_is_curator
    ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
    : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
  const kindLabel = p.kind === "recommendation" ? "Recomendação" : "Publicação";
  const rawPreview = p.blurb ? p.blurb : stripHtml(p.body || "");
  const preview = rawPreview.slice(0, 200);
  const previewTail = rawPreview.length > 200 ? "…" : "";
  return `
    <article class="network-post network-post--clickable" data-post-id="${p.id}" data-post-url="post.html?id=${encodeURIComponent(p.id)}" data-testid="favorite-post-${p.id}">
      <header class="network-post__meta">
        <a class="network-post__author" href="profile.html?u=${encodeURIComponent(p.author_username || '')}">
          ${av}
          <span class="network-post__name">${esc(p.author_name || p.author_username)}${badge}</span>
        </a>
        <span class="network-post__area">${AREA_LABEL[p.area] || p.area}</span>
        <span class="network-post__kind">${kindLabel}</span>
        <time class="network-post__time">${fmtDate(p.created_at)}</time>
      </header>
      <a class="network-post__title-link" href="post.html?id=${encodeURIComponent(p.id)}">
        <h3 class="network-post__title">${esc(p.title)}</h3>
      </a>
      <p class="network-post__body">${esc(preview)}${previewTail}</p>
      <div class="network-post__stats">
        <span class="stat"><span class="stat__icon">❤</span> ${p.favorite_count || 0}</span>
        <span class="stat"><span class="stat__icon">💬</span> ${p.comment_count || 0}</span>
        <span class="stat"><span class="stat__icon">${SHARE_SVG}</span> ${p.share_count || 0}</span>
      </div>
      <footer class="network-post__footer">${extra}
        <button class="favorite-btn is-favorited" data-post="${p.id}" data-testid="favorites-remove-${p.id}" aria-label="Remover dos favoritos">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
          <span>Favorito</span>
        </button>
      </footer>
    </article>`;
}

async function render() {
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (!auth.currentUser) { window.location.replace("/pages/login.html"); return; }

  // Load collections FIRST so the "Add to collection" dropdown on each
  // favorite card has options ready before the cards render.
  await loadCollections();
  await loadFavorites();
}

async function loadFavorites() {
  try {
    const r = await apiFetch("/favorites/me?limit=60");
    if (!r.ok) throw new Error("load_failed");
    const { results } = await r.json();
    allFavorites = results;
    loading.hidden = true;
    if (!results.length) { empty.hidden = false; return; }
    empty.hidden = true;
    list.innerHTML = results.map((p) => cardHTML(p)).join("");
    wireFavRemove(list);
  } catch {
    loading.textContent = "Não foi possível carregar seus favoritos.";
  }
}

function wireFavRemove(scope) {
  scope.querySelectorAll(".favorite-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const r = await apiFetch(`/favorites/${btn.dataset.post}`, { method: "DELETE" });
        if (r.ok) {
          const card = btn.closest("article.network-post");
          card?.remove();
          allFavorites = allFavorites.filter((f) => f.id !== btn.dataset.post);
          if (!list.querySelector("article.network-post")) empty.hidden = false;
        }
      } finally { btn.disabled = false; }
    });
  });
  // Make the whole card clickable — ignore descendants that are naturally
  // interactive (links, buttons, controls).
  scope.querySelectorAll("article.network-post--clickable").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.closest("a, button, input, textarea, select, details, summary")) return;
      const url = card.dataset.postUrl;
      if (url) window.location.href = url;
    });
  });
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

async function loadCollections() {
  try {
    const r = await apiFetch("/collections/me");
    if (!r.ok) throw new Error("load_failed");
    const { results } = await r.json();
    collections = results;
    renderCollections();
  } catch { colList.innerHTML = ""; }
}

function renderMiniCover(items) {
  // Get up to 4 post objects
  const posts = items.slice(0, 4).map((it) => allFavorites.find((f) => f.id === it.post_id)).filter(Boolean);
  if (posts.length === 0) {
    return `<div class="col-card__mini-cover col-card__mini-cover--empty"></div>`;
  }
  const cells = posts.map((p) => {
    const initial = (p.author_name || p.author_username || "?").trim().slice(0,1).toUpperCase();
    if (p.author_image) {
      const src = p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image, {w:100,q:80});
      return `<div class="col-card__mini-cell"><img src="${src}" alt="" onerror="this.remove()"/></div>`;
    }
    const area = p.area === "films" ? "#5B21B6" : (p.area === "series" ? "#065F46" : "#0088A9");
    return `<div class="col-card__mini-cell" style="background:linear-gradient(135deg, ${area}, #24252A)">${initial}</div>`;
  }).join("");
  return `<div class="col-card__mini-cover col-card__mini-cover--n${posts.length}">${cells}</div>`;
}

function renderCollections() {
  if (!collections.length) {
    colList.innerHTML = `<div class="collections__empty" data-testid="col-empty">Nenhuma coleção ainda. Crie uma para organizar seus favoritos.</div>`;
    return;
  }
  colList.innerHTML = collections.map((c, idx) => `
    <details class="col-card" data-col-id="${c.id}" data-testid="col-card-${c.id}">
      <summary>
        ${renderMiniCover(c.items || [])}
        <div class="col-card__title">
          <span>${esc(c.name)}${c.is_private ? ` <span class="col-card__priv" title="Coleção privada — só você vê" data-testid="col-priv-${c.id}">🔒</span>` : ""}</span>
          <span class="col-card__count" data-testid="col-count-${c.id}">${(c.items || []).length} posts</span>
        </div>
        <div class="col-card__desc">${esc(c.description || "")}</div>
        <div class="col-card__actions">
          <button class="col-card__move" data-dir="up" data-testid="col-move-up-${c.id}" title="Mover para cima" ${idx === 0 ? "disabled" : ""}>▲</button>
          <button class="col-card__move" data-dir="down" data-testid="col-move-down-${c.id}" title="Mover para baixo" ${idx === collections.length - 1 ? "disabled" : ""}>▼</button>
          <a class="col-card__public" href="collection.html?id=${encodeURIComponent(c.id)}" data-testid="col-public-${c.id}" title="Abrir página da coleção">Ver coleção →</a>
          <button class="col-card__rename" data-testid="col-rename-${c.id}" title="Renomear">✎</button>
          <button class="col-card__delete" data-testid="col-delete-${c.id}" title="Apagar">×</button>
        </div>
      </summary>
      <div class="col-card__items" data-col-items="${c.id}"></div>
    </details>
  `).join("");

  // Wire expansion (lazy load items on open) + rename + delete + reorder
  colList.querySelectorAll("details.col-card").forEach((det) => {
    const cid = det.dataset.colId;
    det.addEventListener("toggle", () => {
      if (det.open) renderCollectionItems(cid);
    });
    det.querySelector(".col-card__rename").addEventListener("click", async (e) => {
      e.preventDefault();
      const c = collections.find((x) => x.id === cid);
      const name = await promptDialog({
        title: "Renomear coleção",
        message: "Escolha um novo nome para essa coleção.",
        defaultValue: c?.name || "",
        placeholder: "Nome da coleção",
        confirmLabel: "Renomear",
        validate: (v) => {
          const s = (v || "").trim();
          if (s.length < 2) return "Digite pelo menos 2 caracteres.";
          if (s.length > 80) return "Máximo de 80 caracteres.";
          return null;
        },
      });
      if (name === null) return;
      renameCollection(cid, name.trim());
    });
    det.querySelector(".col-card__delete").addEventListener("click", async (e) => {
      e.preventDefault();
      const c = collections.find((x) => x.id === cid);
      const ok = await confirmDialog({
        title: "Apagar coleção",
        message: `Tem certeza de que quer apagar a coleção "${c?.name || ''}"?\nEsta ação não pode ser desfeita — os posts continuam nos favoritos, mas a coleção some.`,
        confirmLabel: "Apagar",
        cancelLabel: "Cancelar",
        danger: true,
      });
      if (!ok) return;
      deleteCollection(cid);
    });
    det.querySelector(".col-card__public").addEventListener("click", (e) => {
      e.stopPropagation(); // avoid toggling <details>
    });
    det.querySelectorAll(".col-card__move").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        moveCollection(cid, btn.dataset.dir);
      });
    });
  });
}

function renderCollectionItems(cid) {
  const c = collections.find((x) => x.id === cid);
  if (!c) return;
  const box = colList.querySelector(`[data-col-items="${cid}"]`);
  if (!box) return;
  const items = c.items || [];
  const itemsBlockId = `col-items-body-${cid}`;
  const emptyBlock = !items.length
    ? `<div class="col-empty-slot" data-testid="col-empty-${cid}">Ainda não há posts nessa coleção. Adicione a partir dos seus favoritos abaixo.</div>`
    : items.map((it) => {
        const p = allFavorites.find((f) => f.id === it.post_id);
        if (!p) return `<div class="col-item col-item--missing" data-testid="col-item-missing-${it.post_id}">Post indisponível</div>`;
        return `
          <div class="col-item" draggable="true" data-post-id="${p.id}" data-testid="col-item-${p.id}">
            <span class="col-item__drag" aria-hidden="true">⋮⋮</span>
            <a class="col-item__link" href="post.html?id=${encodeURIComponent(p.id)}">
              <strong>${esc(p.title)}</strong>
              <span>por ${esc(p.author_name || p.author_username)}</span>
            </a>
            <button class="col-item__remove" data-post="${p.id}" data-testid="col-remove-${p.id}">Remover</button>
          </div>`;
      }).join("");

  box.innerHTML = `
    <div class="col-item-adder" data-testid="col-item-adder-${cid}">
      <div class="col-item-adder__head">
        <span class="col-item-adder__title">Adicionar à coleção</span>
        <div class="col-item-adder__mode" role="tablist" aria-label="Fonte de conteúdo">
          <button type="button" class="col-item-adder__mode-btn is-active" data-role="mode-fav" data-testid="col-adder-mode-fav-${cid}" role="tab" aria-selected="true">Meus favoritos</button>
          <button type="button" class="col-item-adder__mode-btn" data-role="mode-all" data-testid="col-adder-mode-all-${cid}" role="tab" aria-selected="false">Todo o Karaboudjan${c.dominant_area ? ` · ${AREA_LABEL[c.dominant_area] || c.dominant_area}` : ""}</button>
        </div>
      </div>
      <input type="text" class="col-item-adder__search"
             placeholder="Buscar por título ou autor…"
             data-role="adder-search" data-testid="col-adder-search-${cid}" />
      <div class="col-item-adder__list" data-role="adder-list" data-testid="col-adder-list-${cid}"></div>
    </div>
    <div id="${itemsBlockId}">${emptyBlock}</div>
  `;

  wireItemAdder(box, cid);
  const inner = box.querySelector(`#${itemsBlockId}`);
  if (inner) {
    wireDragDrop(inner, cid);
    inner.querySelectorAll(".col-item__remove").forEach((b) =>
      b.addEventListener("click", () => removeItemFromCollection(cid, b.dataset.post))
    );
  }
}

function wireItemAdder(box, cid) {
  const searchEl = box.querySelector('[data-role="adder-search"]');
  const listEl   = box.querySelector('[data-role="adder-list"]');
  const modeFavBtn = box.querySelector('[data-role="mode-fav"]');
  const modeAllBtn = box.querySelector('[data-role="mode-all"]');
  if (!searchEl || !listEl) return;

  // Mode: "fav" = search among user's favorites; "all" = search all
  // Karaboudjan posts filtered by the collection's dominant_area.
  let mode = "fav";
  let allPostsCache = null;  // cached "Todo o Karaboudjan" pool (fetched on demand)

  const setActiveTab = (active) => {
    modeFavBtn.classList.toggle("is-active", active === "fav");
    modeFavBtn.setAttribute("aria-selected", active === "fav" ? "true" : "false");
    modeAllBtn.classList.toggle("is-active", active === "all");
    modeAllBtn.setAttribute("aria-selected", active === "all" ? "true" : "false");
  };

  const fetchAllPool = async () => {
    if (allPostsCache) return allPostsCache;
    const c = collections.find((x) => x.id === cid);
    const params = new URLSearchParams({ limit: "100" });
    if (c?.dominant_area) params.set("area", c.dominant_area);
    try {
      const r = await apiFetch(`/posts?${params.toString()}`);
      if (r.ok) {
        allPostsCache = (await r.json()).results || [];
      } else {
        allPostsCache = [];
      }
    } catch { allPostsCache = []; }
    return allPostsCache;
  };

  const renderResults = async () => {
    const c = collections.find((x) => x.id === cid);
    const inColl = new Set((c?.items || []).map((it) => it.post_id));
    const q = (searchEl.value || "").trim().toLowerCase();
    let pool;
    if (mode === "fav") {
      pool = allFavorites.filter((p) => !inColl.has(p.id));
    } else {
      // Loading state before fetch resolves
      listEl.innerHTML = `<div class="col-item-adder__empty" data-testid="col-adder-loading-${cid}">Carregando publicações…</div>`;
      const all = await fetchAllPool();
      pool = all.filter((p) => !inColl.has(p.id) && !p.archived);
    }
    const filtered = q
      ? pool.filter((p) =>
          (p.title || "").toLowerCase().includes(q) ||
          (p.author_name || "").toLowerCase().includes(q) ||
          (p.author_username || "").toLowerCase().includes(q))
      : pool;
    if (!filtered.length) {
      const emptyMsg = mode === "fav"
        ? (pool.length === 0
            ? "Todos os seus favoritos já estão nessa coleção. Troque para \"Todo o Karaboudjan\" acima para adicionar mais."
            : "Nenhum favorito bate com essa busca.")
        : (q ? "Nenhuma publicação bate com essa busca." : "Não há publicações disponíveis nessa categoria ainda.");
      listEl.innerHTML = `<div class="col-item-adder__empty" data-testid="col-adder-empty-${cid}">${emptyMsg}</div>`;
      return;
    }
    listEl.innerHTML = filtered.slice(0, 25).map((p) => `
      <div class="col-item-adder__row" data-post-id="${p.id}" data-testid="col-adder-row-${p.id}">
        <div class="col-item-adder__row-meta">
          <div class="col-item-adder__row-title">${esc(p.title || "(sem título)")}</div>
          <div class="col-item-adder__row-sub">${esc(p.author_name || p.author_username || "")} · ${AREA_LABEL[p.area] || p.area}</div>
        </div>
        <button class="col-item-adder__add-btn" data-post="${p.id}" data-testid="col-adder-add-${p.id}">＋ Adicionar</button>
      </div>
    `).join("");
    listEl.querySelectorAll(".col-item-adder__add-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        btn.textContent = "✓ Adicionado";
        const savedSearch = searchEl.value;
        const savedMode = mode;
        try {
          const r = await apiFetch(`/collections/${cid}/items`, {
            method: "POST", body: JSON.stringify({ post_id: btn.dataset.post }),
          });
          if (r.ok) {
            const updated = await r.json();
            const c = collections.find((x) => x.id === cid);
            if (c) c.items = updated.items;
            // Update the count in this card's summary without collapsing anything
            const det = colList.querySelector(`details[data-col-id="${cid}"]`);
            const countEl = det?.querySelector(`[data-testid="col-count-${cid}"]`);
            if (countEl) countEl.textContent = `${(c?.items || []).length} posts`;
            showToast(`Item adicionado a "${c?.name || 'coleção'}" ✓`);
            // Re-render items + adder inside this card — restore search state
            renderCollectionItems(cid);
            // After re-render, restore state
            const newBox = colList.querySelector(`[data-col-items="${cid}"]`);
            const newSearch = newBox?.querySelector('[data-role="adder-search"]');
            const newFavBtn = newBox?.querySelector('[data-role="mode-fav"]');
            const newAllBtn = newBox?.querySelector('[data-role="mode-all"]');
            if (newSearch) newSearch.value = savedSearch;
            if (savedMode === "all" && newAllBtn) newAllBtn.click();
            else if (newSearch && savedSearch) newSearch.dispatchEvent(new Event("input"));
          } else {
            btn.disabled = false;
            btn.textContent = "＋ Adicionar";
          }
        } catch {
          btn.disabled = false;
          btn.textContent = "＋ Adicionar";
        }
      });
    });
  };
  let searchTimer;
  searchEl.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderResults, 200);
  });
  modeFavBtn.addEventListener("click", () => { mode = "fav"; setActiveTab("fav"); renderResults(); });
  modeAllBtn.addEventListener("click", () => { mode = "all"; setActiveTab("all"); renderResults(); });
  renderResults();
}

function wireDragDrop(container, cid) {
  let dragEl = null;
  container.querySelectorAll(".col-item[draggable='true']").forEach((el) => {
    el.addEventListener("dragstart", (e) => {
      dragEl = el;
      el.classList.add("is-dragging");
      e.dataTransfer.effectAllowed = "move";
      // Firefox requires data to be set
      try { e.dataTransfer.setData("text/plain", el.dataset.postId); } catch { void 0; }
    });
    el.addEventListener("dragend", () => {
      el.classList.remove("is-dragging");
      container.querySelectorAll(".is-drop-target").forEach((n) => n.classList.remove("is-drop-target"));
      persistOrder(container, cid);
    });
    el.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const target = e.currentTarget;
      if (!dragEl || dragEl === target) return;
      target.classList.add("is-drop-target");
      const rect = target.getBoundingClientRect();
      const middle = rect.top + rect.height / 2;
      if (e.clientY < middle) {
        target.parentNode.insertBefore(dragEl, target);
      } else {
        target.parentNode.insertBefore(dragEl, target.nextSibling);
      }
    });
    el.addEventListener("dragleave", (e) => {
      e.currentTarget.classList.remove("is-drop-target");
    });
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      e.currentTarget.classList.remove("is-drop-target");
    });
  });
}

async function persistOrder(container, cid) {
  const order = Array.from(container.querySelectorAll(".col-item[data-post-id]")).map((el) => el.dataset.postId);
  const c = collections.find((x) => x.id === cid);
  if (c) c.items = order.map((pid) => ({ post_id: pid }));
  try {
    await apiFetch(`/collections/${cid}/reorder`, {
      method: "POST", body: JSON.stringify({ post_ids: order }),
    });
  } catch { void 0; }
}

async function removeItemFromCollection(cid, postId) {
  try {
    const r = await apiFetch(`/collections/${cid}/items/${encodeURIComponent(postId)}`, { method: "DELETE" });
    if (!r.ok) return;
    const c = collections.find((x) => x.id === cid);
    if (c) c.items = (c.items || []).filter((i) => i.post_id !== postId);
    // Update just the count in the summary + re-render items in this card
    const det = colList.querySelector(`details[data-col-id="${cid}"]`);
    const countEl = det?.querySelector(`[data-testid="col-count-${cid}"]`);
    if (countEl) countEl.textContent = `${(c?.items || []).length} posts`;
    renderCollectionItems(cid);
  } catch { void 0; }
}

async function renameCollection(cid, name) {
  try {
    const r = await apiFetch(`/collections/${cid}`, {
      method: "PATCH", body: JSON.stringify({ name }),
    });
    if (!r.ok) return;
    const c = collections.find((x) => x.id === cid);
    if (c) c.name = name;
    renderCollections();
  } catch { void 0; }
}

async function deleteCollection(cid) {
  try {
    const r = await apiFetch(`/collections/${cid}`, { method: "DELETE" });
    if (!r.ok) return;
    collections = collections.filter((x) => x.id !== cid);
    renderCollections();
  } catch { void 0; }
}

async function moveCollection(cid, dir) {
  const idx = collections.findIndex((x) => x.id === cid);
  if (idx < 0) return;
  const swapWith = dir === "up" ? idx - 1 : idx + 1;
  if (swapWith < 0 || swapWith >= collections.length) return;
  // Swap in local array
  const arr = [...collections];
  [arr[idx], arr[swapWith]] = [arr[swapWith], arr[idx]];
  collections = arr;
  renderCollections();
  // Persist new order
  const ids = collections.map((c) => c.id);
  try {
    await apiFetch("/collections/reorder", {
      method: "POST", body: JSON.stringify({ col_ids: ids }),
    });
  } catch { void 0; }
}

// The "+ Nova coleção" button is now an anchor pointing directly at
// collection-new.html (which has the full form with area + private toggle),
// so we no longer show/hide an inline form here. Keep the form node in the
// DOM (hidden) for backward compat; nothing else references it.
if (colForm) colForm.hidden = true;
if (colCancel) colCancel.addEventListener("click", () => { if (colForm) colForm.hidden = true; });
if (colForm) {
  colForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("col-name").value.trim();
    const desc = document.getElementById("col-desc").value.trim();
    if (!name) return;
    try {
      const r = await apiFetch("/collections", {
        method: "POST", body: JSON.stringify({ name, description: desc }),
      });
      if (!r.ok) return;
      const newCol = await r.json();
      collections.push(newCol);
      colForm.hidden = true;
      colForm.reset();
      renderCollections();
    } catch { void 0; }
  });
}

render();
