/*
 * trending.js — Full trending page. Fetches top-50 posts sorted by vote_score
 * (last 7 days) from /api/posts/trending?limit=50 and renders:
 *   - Top 3 in a "podium" hero grid
 *   - Remaining 47 in a 9/page paginated gallery.
 */
import { API, mountAuthNav, VERIFIED_SVG, CURATOR_SVG, BOOKMARK_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { voteInline } from "./vote-icon.js";
mountAuthNav();

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };
const RANK_LABEL = { 1: "1º lugar", 2: "2º lugar", 3: "3º lugar" };
const RANK_MEDAL = { 1: "🥇", 2: "🥈", 3: "🥉" };
const AUTHOR_PEN = "✒";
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

/* Deterministic gradient fallback when a post has no cover image, keyed by
   its cover_seed / id / title. */
const SEED_PALETTE = [
  "linear-gradient(135deg,#0088A9 0%,#24252A 100%)",
  "linear-gradient(135deg,#8B2325 0%,#3B0F10 100%)",
  "linear-gradient(135deg,#065F46 0%,#0F172A 100%)",
  "linear-gradient(135deg,#5B21B6 0%,#1E1B4B 100%)",
  "linear-gradient(135deg,#B45309 0%,#3B1F00 100%)",
  "linear-gradient(135deg,#0F766E 0%,#111827 100%)",
  "linear-gradient(135deg,#4338CA 0%,#1E1B4B 100%)",
  "linear-gradient(135deg,#B91C1C 0%,#3B0F10 100%)",
];
function seedGradient(seed) {
  const s = String(seed || "");
  let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return SEED_PALETTE[h % SEED_PALETTE.length];
}

/**
/**
 * Podium background: uses the article's own cover_image when present.
 * When absent we deliberately fall back to just the rank-color gradient —
 * no author avatar leak (previously the same face bled into all 3 tiles
 * when curators posted without a cover). See feedback iter36.
 */
function podiumBg(p, rank) {
  const overlay = rank === 1
    ? "linear-gradient(155deg, rgba(217,164,32,0.42) 0%, rgba(60,40,5,0.78) 100%)"
    : rank === 2
      ? "linear-gradient(155deg, rgba(160,168,180,0.42) 0%, rgba(30,32,36,0.78) 100%)"
      : "linear-gradient(155deg, rgba(200,120,50,0.42) 0%, rgba(45,22,5,0.82) 100%)";
  // Only accept a REAL article cover (uploaded via user_uploads) or the
  // curated book_cover. Author avatars are excluded on purpose.
  const cover = p.cover_image || p.book_cover || "";
  if (cover) {
    const url = cover.startsWith("/api/") ? cover : proxied(cover, { w: 720, q: 80 });
    // NB: single quotes inside url(...) — double quotes would close the
    // outer style="..." attribute in the template literal.
    return `${overlay}, url('${url}') center/cover no-repeat`;
  }
  // No cover → keep only the medal-colored gradient (no seed pattern that
  // could visually compete with the medal).
  return overlay;
}

function renderTop3(items) {
  if (!items.length) { top3.innerHTML = ""; return; }
  top3.innerHTML = items.slice(0, 3).map((p, idx) => {
    const rank = idx + 1;
    const av = p.author_image ? `<img src="${proxied(p.author_image, {w:80,q:80})}" alt="${esc(p.author_name || p.author_username)}"/>` : `<div class="podium-card__avatar-fallback">${(p.author_username || '?')[0].toUpperCase()}</div>`;
    const badge = p.author_verified ? VERIFIED_SVG : (p.author_is_curator ? CURATOR_SVG : "");
    const bg = podiumBg(p, rank);
    return `
      <a class="podium-card podium-card--${rank}" href="post.html?id=${encodeURIComponent(p.id)}" data-testid="podium-card-${rank}" style="background:${bg}">
        <span class="podium-card__medal" aria-hidden="true">${RANK_MEDAL[rank]}</span>
        <span class="podium-card__rank" data-rank="${rank}">${RANK_LABEL[rank]}</span>
        <span class="podium-card__area-pill">${AREA_LABEL[p.area] || p.area}</span>
        <div class="podium-card__spacer"></div>
        <h3 class="podium-card__title">${esc(p.title)}</h3>
        <div class="podium-card__meta">
          <span class="podium-card__author">
            ${av}
            <span class="podium-card__author-name">
              ${esc(p.author_name || p.author_username)}${badge}
            </span>
          </span>
        </div>
        <div class="podium-card__stats">
          ${voteInline(p.vote_score || 0, { title: "Votos", testid: `podium-vote-${p.id}` })}
          <span title="Salvos">${BOOKMARK_SVG} ${p.favorite_count || 0}</span>
          <span title="Comentários">💬 ${p.comment_count || 0}</span>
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
      <a class="trending-item" href="post.html?id=${encodeURIComponent(p.id)}" data-testid="trending-card-${p.id}">
        <div class="trending-item__rank">#${rank}</div>
        <h4 class="trending-item__title">${esc(p.title)}</h4>
        <p class="trending-item__preview">${esc(preview)}${preview.length >= 140 ? '…' : ''}</p>
        <div class="trending-item__meta">
          <span class="trending-item__author" title="Autor"><span class="trending-item__author-icon" aria-hidden="true">${AUTHOR_PEN}</span>${esc(p.author_name || p.author_username)}</span>
          <span>${AREA_LABEL[p.area] || p.area}</span>
          <time>${fmtDate(p.created_at)}</time>
        </div>
        <div class="trending-item__stats">
          ${voteInline(p.vote_score || 0, { testid: `trending-vote-${p.id}` })}
          <span>${BOOKMARK_SVG} ${p.favorite_count || 0}</span>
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
