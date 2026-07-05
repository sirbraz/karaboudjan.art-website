/*
 * collection.js — Public collection page. Renders a 2×2 cover from the
 * first four post authors + a network-feed grid of every post.
 */
import { API, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries" };

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
function fmtDate(iso) {
  try { return new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "short" }); }
  catch { return ""; }
}

function renderCover(posts) {
  const cover = document.getElementById("col-cover");
  const cells = posts.slice(0, 4);
  if (cells.length === 0) {
    cover.classList.add("collection-cover--empty");
    cover.innerHTML = "";
    return;
  }
  // 1 → single big tile; 2 → side by side; 3 → 1 big + 2 small; 4 → 2×2
  cover.classList.remove("collection-cover--empty");
  cover.classList.add(`collection-cover--n${cells.length}`);
  cover.innerHTML = cells.map((p) => {
    const initial = (p.author_name || p.author_username || "?").trim().slice(0,1).toUpperCase();
    const bg = p.author_image
      ? (p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image,{w:220,q:80}))
      : "";
    if (bg) {
      return `<div class="collection-cover__cell"><img src="${bg}" alt="" /></div>`;
    }
    // Fallback: initial on gradient tinted by area
    const areaColor = p.area === "films" ? "#5B21B6" : (p.area === "series" ? "#065F46" : "#0088A9");
    return `<div class="collection-cover__cell collection-cover__cell--initial" style="background:linear-gradient(135deg, ${areaColor}, #24252A)">${initial}</div>`;
  }).join("");
}

async function render() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get("id");
  if (!id) { showNotFound(); return; }

  try {
    const r = await fetch(`${API}/collections/${encodeURIComponent(id)}`);
    if (!r.ok) { showNotFound(); return; }
    const { collection, posts, owner } = await r.json();

    document.getElementById("col-loading").hidden = true;
    document.getElementById("col-view").hidden = false;

    document.title = `${collection.name} — Karaboudjan.art`;
    document.getElementById("col-name").textContent = collection.name || "";
    document.getElementById("col-desc").textContent = collection.description || "";
    document.getElementById("col-count").textContent = collection.item_count || posts.length || 0;

    // Owner link
    const ownerEl = document.getElementById("col-owner");
    if (owner && owner.username) {
      ownerEl.textContent = `por ${owner.name || owner.username}`;
      ownerEl.setAttribute("href", `profile.html?u=${encodeURIComponent(owner.username)}`);
    } else {
      ownerEl.remove();
      document.querySelector(".collection-view__dot")?.remove();
    }

    renderCover(posts);

    // Post grid — reuse the network-post card style
    const grid = document.getElementById("col-posts");
    if (!posts.length) {
      grid.innerHTML = `<div class="post-loading" data-testid="collection-empty">Coleção ainda vazia.</div>`;
      return;
    }
    grid.innerHTML = posts.map((p) => {
      const av = p.author_image
        ? `<img class="network-post__avatar" src="${p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image,{w:80,q:80})}" alt="" onerror="this.remove()"/>`
        : `<span class="network-post__avatar network-post__avatar--initial">${(p.author_name || p.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
      const badge = p.author_is_curator
        ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
        : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
      const kindLabel = p.kind === "recommendation" ? "Recomendação" : "Publicação";
      const preview = (p.blurb || p.body || "").slice(0, 200);
      return `
        <article class="network-post" data-testid="collection-post-${p.id}">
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
            <span class="stat" aria-label="favoritos"><span class="stat__icon" aria-hidden="true">❤</span> ${p.favorite_count || 0}</span>
            <span class="stat" aria-label="comentários"><span class="stat__icon" aria-hidden="true">💬</span> ${p.comment_count || 0}</span>
            <span class="stat" aria-label="compartilhamentos"><span class="stat__icon" aria-hidden="true">↗</span> ${p.share_count || 0}</span>
          </div>
        </article>`;
    }).join("");

    // Share button
    document.getElementById("col-share-btn").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const url = window.location.href;
      try { await navigator.clipboard.writeText(url); }
      catch { window.prompt("Copie o link:", url); }
      const span = btn.querySelector("span");
      const original = span.textContent;
      span.textContent = "Copiado!";
      btn.classList.add("is-copied");
      setTimeout(() => { span.textContent = original; btn.classList.remove("is-copied"); }, 1600);
    });
  } catch { showNotFound(); }
}

function showNotFound() {
  document.getElementById("col-loading").hidden = true;
  document.getElementById("col-notfound").hidden = false;
}

render();
