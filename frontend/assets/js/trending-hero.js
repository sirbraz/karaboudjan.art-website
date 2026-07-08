/*
 * trending-hero.js — "Trending esta semana" hero at the top of the Home page.
 * Uses /api/posts/trending (last-7-days engagement ranking).
 */
import { API, VERIFIED_SVG, CURATOR_SVG, SHARE_SVG, BOOKMARK_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { esc } from "./home-common.js";

const AREA_LABELS = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };

function renderCard(p, rank) {
  const link = `pages/post.html?id=${encodeURIComponent(p.id)}`;
  const areaLabel = AREA_LABELS[p.area] || p.area || "";
  // Only real article/book covers — author avatars are excluded to prevent
  // the same face blurring across all 3 podium slots.
  const cover = p.cover_image || p.book_cover || "";
  const bg = cover
    ? `background-image:url('${cover.startsWith('/api/') ? cover : proxied(cover, { w: 900, q: 82 })}');`
    : "";
  const av = p.author_image
    ? `<img class="trending-card__avatar" src="${p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image, { w: 64, q: 80 })}" alt="" onerror="this.remove()"/>`
    : `<span class="trending-card__avatar trending-card__avatar--initial">${(p.author_name || p.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
  const badge = p.author_is_curator
    ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
    : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span> ` : "");
  const shortTitle = p.title && p.title.length > 90 ? p.title.slice(0, 90).trim() + "…" : (p.title || "");
  // Vote score with triangles: score >= 0 → ▲ (positive), score < 0 → ▼
  const voteScore = Number(p.vote_score) || 0;
  const voteIsNeg = voteScore < 0;
  const voteLabel = `${voteIsNeg ? "▼" : "▲"} ${Math.abs(voteScore)}`;
  const voteCls = voteIsNeg ? "th-vote th-vote--neg" : "th-vote th-vote--pos";
  return `
    <a class="trending-card" href="${link}" style="${bg}" data-testid="trending-card-${p.id}" data-rank="${rank}">
      <div class="trending-card__rank">#${rank}</div>
      <div class="trending-card__body">
        <h3 class="trending-card__title">${esc(shortTitle)}</h3>
        <div class="trending-card__author">
          ${av}
          <span class="trending-card__author-name">
            <strong>${esc(p.author_name || p.author_username || 'Anônimo')}</strong>${badge}
          </span>
        </div>
        <div class="trending-card__tags">
          <span class="trending-card__area trending-card__area--${p.area || 'books'}">${areaLabel}</span>
          <span class="trending-card__badge">🔥 Em alta</span>
        </div>
        <div class="trending-card__stats" data-testid="trending-stats-${p.id}">
          <span class="${voteCls}" aria-label="pontuação ${voteScore >= 0 ? 'positiva' : 'negativa'} ${voteScore}">${voteLabel}</span>
          <span aria-label="${p.favorite_count || 0} salvos">${BOOKMARK_SVG} ${p.favorite_count || 0}</span>
          <span aria-label="${p.comment_count || 0} comentários">💬 ${p.comment_count || 0}</span>
          <span aria-label="${p.share_count || 0} compartilhamentos" class="th-share">${SHARE_SVG} ${p.share_count || 0}</span>
        </div>
      </div>
    </a>`;
}

export async function loadTrendingHero() {
  const section = document.getElementById("trending-hero");
  const rail = document.getElementById("trending-hero-rail");
  if (!section || !rail) return;
  try {
    const r = await fetch(`${API}/posts/trending?limit=3`);
    if (!r.ok) return;
    const { results } = await r.json();
    if (!Array.isArray(results) || results.length === 0) return;
    section.hidden = false;
    rail.innerHTML = results.map((p, i) => renderCard(p, i + 1)).join("");
  } catch (e) {
    console.warn("trending hero failed", e);
  }
}
