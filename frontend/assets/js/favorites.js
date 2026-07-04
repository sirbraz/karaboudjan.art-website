/*
 * favorites.js — Lists favorited posts + named collections management.
 * Reuses the network-post card style. Collections support drag-free reorder
 * via up/down arrows for accessibility.
 */
import { auth, apiFetch, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries" };
const loading = document.getElementById("fav-loading");
const empty   = document.getElementById("fav-empty");
const list    = document.getElementById("fav-list");

// Collections DOM
const colList = document.getElementById("col-list");
const colForm = document.getElementById("col-form");
const colNewBtn = document.getElementById("col-new-btn");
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

function cardHTML(p, extra = "") {
  const av = p.author_image
    ? `<img class="network-post__avatar" src="${p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image,{w:80,q:80})}" alt="" onerror="this.remove()"/>`
    : `<span class="network-post__avatar network-post__avatar--initial">${(p.author_name || p.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
  const badge = p.author_is_curator
    ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
    : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
  const kindLabel = p.kind === "recommendation" ? "Recomendação" : "Publicação";
  const preview = (p.blurb || p.body || "").slice(0, 200);
  const colOpts = collections.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
  return `
    <article class="network-post" data-post-id="${p.id}" data-testid="favorite-post-${p.id}">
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
      <p class="network-post__body">${esc(preview)}${(p.blurb || p.body || "").length > 200 ? "…" : ""}</p>
      <div class="network-post__stats">
        <span class="stat"><span class="stat__icon">❤</span> ${p.favorite_count || 0}</span>
        <span class="stat"><span class="stat__icon">💬</span> ${p.comment_count || 0}</span>
        <span class="stat"><span class="stat__icon">↗</span> ${p.share_count || 0}</span>
      </div>
      <footer class="network-post__footer">${extra}
        ${collections.length ? `
          <select class="col-select" data-post="${p.id}" data-testid="col-add-select-${p.id}">
            <option value="">Adicionar a coleção…</option>
            ${colOpts}
          </select>
        ` : ''}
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
  scope.querySelectorAll(".col-select").forEach((sel) => {
    sel.addEventListener("change", async () => {
      const cid = sel.value;
      if (!cid) return;
      const postId = sel.dataset.post;
      try {
        const r = await apiFetch(`/collections/${cid}/items`, {
          method: "POST", body: JSON.stringify({ post_id: postId }),
        });
        if (r.ok) {
          const updated = await r.json();
          const c = collections.find((x) => x.id === cid);
          if (c) c.items = updated.items;
          renderCollections();
        }
      } finally { sel.value = ""; }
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

function renderCollections() {
  if (!collections.length) {
    colList.innerHTML = `<div class="collections__empty" data-testid="col-empty">Nenhuma coleção ainda. Crie uma para organizar seus favoritos.</div>`;
    return;
  }
  colList.innerHTML = collections.map((c) => `
    <details class="col-card" data-col-id="${c.id}" data-testid="col-card-${c.id}">
      <summary>
        <div class="col-card__title">
          <span>${esc(c.name)}</span>
          <span class="col-card__count">${(c.items || []).length}</span>
        </div>
        <div class="col-card__desc">${esc(c.description || "")}</div>
        <div class="col-card__actions">
          <button class="col-card__rename" data-testid="col-rename-${c.id}" title="Renomear">✎</button>
          <button class="col-card__delete" data-testid="col-delete-${c.id}" title="Apagar">×</button>
        </div>
      </summary>
      <div class="col-card__items" data-col-items="${c.id}"></div>
    </details>
  `).join("");

  // Wire expansion (lazy load items on open) + rename + delete
  colList.querySelectorAll("details.col-card").forEach((det) => {
    const cid = det.dataset.colId;
    det.addEventListener("toggle", () => {
      if (det.open) renderCollectionItems(cid);
    });
    det.querySelector(".col-card__rename").addEventListener("click", (e) => {
      e.preventDefault();
      const c = collections.find((x) => x.id === cid);
      const name = prompt("Novo nome:", c?.name || "");
      if (!name) return;
      renameCollection(cid, name.trim());
    });
    det.querySelector(".col-card__delete").addEventListener("click", (e) => {
      e.preventDefault();
      const c = collections.find((x) => x.id === cid);
      if (!confirm(`Apagar coleção "${c?.name || ''}"?`)) return;
      deleteCollection(cid);
    });
  });
}

function renderCollectionItems(cid) {
  const c = collections.find((x) => x.id === cid);
  if (!c) return;
  const box = colList.querySelector(`[data-col-items="${cid}"]`);
  if (!box) return;
  const items = c.items || [];
  if (!items.length) {
    box.innerHTML = `
      <div class="col-empty-slot" data-testid="col-empty-${cid}">
        Nenhum post nessa coleção. Use o botão + no card do favorito abaixo pra adicionar.
      </div>`;
    return;
  }
  const rows = items.map((it, idx) => {
    const p = allFavorites.find((f) => f.id === it.post_id);
    if (!p) return `<div class="col-item col-item--missing" data-testid="col-item-missing-${it.post_id}">Post indisponível</div>`;
    return `
      <div class="col-item" data-post-id="${p.id}" data-testid="col-item-${p.id}">
        <div class="col-item__order">
          <button class="col-item__up" data-idx="${idx}" data-testid="col-up-${p.id}" ${idx === 0 ? 'disabled' : ''}>▲</button>
          <button class="col-item__down" data-idx="${idx}" data-testid="col-down-${p.id}" ${idx === items.length - 1 ? 'disabled' : ''}>▼</button>
        </div>
        <a class="col-item__link" href="post.html?id=${encodeURIComponent(p.id)}">
          <strong>${esc(p.title)}</strong>
          <span>por ${esc(p.author_name || p.author_username)}</span>
        </a>
        <button class="col-item__remove" data-post="${p.id}" data-testid="col-remove-${p.id}">Remover</button>
      </div>`;
  }).join("");
  box.innerHTML = rows;

  box.querySelectorAll(".col-item__up").forEach((b) => b.addEventListener("click", () => moveItem(cid, +b.dataset.idx, -1)));
  box.querySelectorAll(".col-item__down").forEach((b) => b.addEventListener("click", () => moveItem(cid, +b.dataset.idx, +1)));
  box.querySelectorAll(".col-item__remove").forEach((b) => b.addEventListener("click", () => removeItemFromCollection(cid, b.dataset.post)));
}

async function moveItem(cid, idx, dir) {
  const c = collections.find((x) => x.id === cid);
  if (!c) return;
  const items = [...(c.items || [])];
  const j = idx + dir;
  if (j < 0 || j >= items.length) return;
  [items[idx], items[j]] = [items[j], items[idx]];
  c.items = items;
  renderCollectionItems(cid);
  try {
    await apiFetch(`/collections/${cid}/reorder`, {
      method: "POST",
      body: JSON.stringify({ post_ids: items.map((i) => i.post_id) }),
    });
  } catch { void 0; }
}

async function removeItemFromCollection(cid, postId) {
  try {
    const r = await apiFetch(`/collections/${cid}/items/${encodeURIComponent(postId)}`, { method: "DELETE" });
    if (!r.ok) return;
    const c = collections.find((x) => x.id === cid);
    if (c) c.items = (c.items || []).filter((i) => i.post_id !== postId);
    // Re-render the count in summary + items
    renderCollections();
    const det = colList.querySelector(`details[data-col-id="${cid}"]`);
    if (det) { det.open = true; renderCollectionItems(cid); }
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

colNewBtn.addEventListener("click", () => {
  colForm.hidden = false;
  colNewBtn.hidden = true;
  document.getElementById("col-name").focus();
});
colCancel.addEventListener("click", () => {
  colForm.hidden = true;
  colNewBtn.hidden = false;
  colForm.reset();
});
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
    colNewBtn.hidden = false;
    colForm.reset();
    renderCollections();
  } catch { void 0; }
});

render();
