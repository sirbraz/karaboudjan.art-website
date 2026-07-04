/*
 * favorites.js — Lists the current user's favorited posts and lets them
 * un-favorite from the list itself. Reuses the network-post card style.
 */
import { auth, apiFetch, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries" };
const loading = document.getElementById("fav-loading");
const empty   = document.getElementById("fav-empty");
const list    = document.getElementById("fav-list");

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
function fmtDate(iso) {
  try { return new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "short" }); }
  catch { return ""; }
}

async function render() {
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (!auth.currentUser) { window.location.replace("/pages/login.html"); return; }

  try {
    const r = await apiFetch("/favorites/me?limit=60");
    if (!r.ok) throw new Error("load_failed");
    const { results } = await r.json();
    loading.hidden = true;
    if (!results.length) { empty.hidden = false; return; }

    list.innerHTML = results.map((p) => {
      const av = p.author_image
        ? `<img class="network-post__avatar" src="${p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image,{w:80,q:80})}" alt="" onerror="this.remove()"/>`
        : `<span class="network-post__avatar network-post__avatar--initial">${(p.author_name || p.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
      const badge = p.author_is_curator
        ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
        : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
      const kindLabel = p.kind === "recommendation" ? "Recomendação" : "Publicação";
      const preview = (p.blurb || p.body || "").slice(0, 200);
      return `
        <article class="network-post" data-testid="favorite-post-${p.id}">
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
          <footer class="network-post__footer">
            <button class="favorite-btn is-favorited" data-post="${p.id}" data-testid="favorites-remove-${p.id}" aria-label="Remover dos favoritos">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
              <span>Favorito</span>
            </button>
          </footer>
        </article>`;
    }).join("");

    list.querySelectorAll(".favorite-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const r = await apiFetch(`/favorites/${btn.dataset.post}`, { method: "DELETE" });
          if (r.ok) {
            const card = btn.closest("article.network-post");
            card?.remove();
            if (!list.querySelector("article.network-post")) empty.hidden = false;
          }
        } finally { btn.disabled = false; }
      });
    });
  } catch {
    loading.textContent = "Não foi possível carregar seus favoritos.";
  }
}

render();
