/*
 * trending.js — Full trending page. Fetches top-50 posts sorted by vote_score
 * (last 7 days) from /api/posts/trending?limit=50 and renders:
 *   - Top 3 in a "podium" hero grid
 *   - Remaining 47 in a 9/page paginated gallery.
 */
import { API, mountAuthNav, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
mountAuthNav();

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries" };
const PAGE_SIZE = 9;
let allRest = [];
let currentPage = 1;

const grid = document.getElementById("trending-grid");
const top3 = document.getElementById("trending-top3");
const pager = document.querySelector(".trending-pager");
const info = document.getElementById("trending-info");
const prevBtn = document.querySelector('[data-role="prev"]');
const nextBtn = document.querySelector('[data-role="next"]');

function esc(s) { const d = document.createElement("div"); d.textContent = String(s ?? ""); return d.innerHTML; }
function stripHtml(html) { const t = document.createElement("div"); t.innerHTML = html || ""; return (t.textContent || "").replace(/\s+/g, " ").trim(); }
function fmtDate(iso) { try { return new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "short" }); } catch { return ""; } }

function renderTop3(items) {
  top3.innerHTML = items.slice(0, 3).map((p, idx) => {
    const av = p.author_image ? `<img src="${proxied(p.author_image, {w:80,q:80})}" alt="${esc(p.author_name || p.author_username)}"/>` : `<div class="podium-card__avatar-fallback">${(p.author_username || '?')[0].toUpperCase()}</div>`;
    const badge = p.author_verified ? VERIFIED_SVG : (p.author_is_curator ? CURATOR_SVG : "");
    return `
      <a class="podium-card podium-card--${idx + 1}" href="post.html?id=${encodeURIComponent(p.id)}" data-testid="podium-card-${idx + 1}">
        <span class="podium-card__rank">#${idx + 1}</span>
        <h3 class="podium-card__title">${esc(p.title)}</h3>
        <div class="podium-card__meta">
          <span class="podium-card__author">${av} <span>${esc(p.author_name || p.author_username)}${badge}</span></span>
          <span class="podium-card__area">${AREA_LABEL[p.area] || p.area}</span>
        </div>
        <div class="podium-card__stats">
          <span>▲ ${p.vote_score || 0}</span>
          <span>❤ ${p.favorite_count || 0}</span>
          <span>💬 ${p.comment_count || 0}</span>
        </div>
      </a>`;
  }).join("");
}

function renderPage() {
  const totalPages = Math.max(1, Math.ceil(allRest.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  const start = (currentPage - 1) * PAGE_SIZE;
  const pageItems = allRest.slice(start, start + PAGE_SIZE);
  if (!pageItems.length) {
    grid.innerHTML = `<div class="trending-grid__empty">Sem outras publicações nesta semana ainda.</div>`;
    pager.hidden = true;
    return;
  }
  grid.innerHTML = pageItems.map((p, idx) => {
    const rank = 3 + start + idx + 1;
    const preview = (p.blurb || stripHtml(p.body || "")).slice(0, 140);
    return `
      <a class="trending-card" href="post.html?id=${encodeURIComponent(p.id)}" data-testid="trending-card-${p.id}">
        <div class="trending-card__rank">#${rank}</div>
        <h4 class="trending-card__title">${esc(p.title)}</h4>
        <p class="trending-card__preview">${esc(preview)}${preview.length >= 140 ? '…' : ''}</p>
        <div class="trending-card__meta">
          <span>${esc(p.author_name || p.author_username)}</span>
          <span>${AREA_LABEL[p.area] || p.area}</span>
          <time>${fmtDate(p.created_at)}</time>
        </div>
        <div class="trending-card__stats">
          <span>▲ ${p.vote_score || 0}</span>
          <span>❤ ${p.favorite_count || 0}</span>
          <span>💬 ${p.comment_count || 0}</span>
        </div>
      </a>`;
  }).join("");
  pager.hidden = false;
  info.textContent = `Página ${currentPage} de ${totalPages}`;
  prevBtn.disabled = currentPage === 1;
  nextBtn.disabled = currentPage === totalPages;
}

async function load() {
  try {
    const r = await fetch(`${API}/posts/trending?limit=50`);
    if (!r.ok) throw new Error(String(r.status));
    const d = await r.json();
    const items = d.results || d.items || [];
    renderTop3(items);
    allRest = items.slice(3);
    renderPage();
  } catch (e) {
    grid.innerHTML = `<div class="trending-grid__empty">Não foi possível carregar. Tente daqui a pouco.</div>`;
    console.warn("trending load failed", e);
  }
}

prevBtn.addEventListener("click", () => { if (currentPage > 1) { currentPage--; renderPage(); window.scrollTo({top:top3.offsetTop, behavior:'smooth'}); } });
nextBtn.addEventListener("click", () => { currentPage++; renderPage(); window.scrollTo({top:top3.offsetTop, behavior:'smooth'}); });

load();
