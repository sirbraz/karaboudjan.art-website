/*
 * curators.js — /pages/curators.html
 *
 * Renders the "Curadores em destaque" grid (public). Reads /api/curators/featured
 * with optional ?area=books|films|series filter. Each card links to the
 * curator's profile.
 */
import { API, VERIFIED_SVG, CURATOR_SVG, BOOKMARK_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { voteIcon, voteInline } from "./vote-icon.js";

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

function areaLabel(a) { return a === "films" ? "Filmes" : a === "series" ? "Séries" : a === "people" ? "Pessoas" : "Livros"; }

function tileFor(p) {
  // Prefer the POST cover image — collection tiles must show the artwork of
  // the item, not the curator's face. Fall back to a colored initial when the
  // post has no cover set.
  const cover = p && (p.cover_image || p.cover || p.image || "");
  if (cover) {
    const url = cover.startsWith("/api/") ? cover : proxied(cover, { w: 240, q: 80 });
    return `<div class="curator-card__cover-tile" style="background-image:url('${url}')"></div>`;
  }
  if (p) {
    const areaColor = p.area === "films" ? "#5B21B6" : (p.area === "series" ? "#065F46" : "#0088A9");
    const initial = (p.title || p.name || "?").trim().slice(0, 1).toUpperCase();
    return `<div class="curator-card__cover-tile" style="background:linear-gradient(135deg, ${areaColor}, #24252A);display:flex;align-items:center;justify-content:center;color:#fff;font-family:'Libre Baskerville',serif;font-size:0.9rem;">${initial}</div>`;
  }
  return `<div class="curator-card__cover-tile"></div>`;
}

function renderCard(entry) {
  const c = entry.curator || {};
  const top = entry.top_collection;
  const preview = entry.top_collection_preview || [];
  const tvp = entry.top_voted_post || null;
  const areas = (c.curator_areas || []).map((a) => `<span class="curator-card__area curator-card__area--${a}">${areaLabel(a)}</span>`).join("");
  const badge = c.is_curator
    ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
    : (c.verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");

  const av = c.image
    ? `<img class="curator-card__avatar" src="${c.image.startsWith('/api/') ? c.image : proxied(c.image, { w: 128, q: 80 })}" alt="" onerror="this.remove()"/>`
    : `<span class="curator-card__avatar curator-card__avatar--initial">${(c.name || c.username || "?").trim().slice(0,1).toUpperCase()}</span>`;

  const officialAreasCount = Array.isArray(c.curator_areas) ? c.curator_areas.length : 0;
  const officialAreasBadge = officialAreasCount > 0
    ? `<div class="curator-card__official-count" data-testid="curator-official-count-${c.username}" title="${officialAreasCount} ${officialAreasCount === 1 ? 'área oficial' : 'áreas oficiais'} de curadoria">
         <span class="curator-card__official-count-icon" aria-hidden="true">◈</span>
         ${officialAreasCount} ${officialAreasCount === 1 ? "área oficial" : "áreas oficiais"}
       </div>`
    : "";

  // If the collection has a custom cover_image, show that as a single
  // full-bleed background. Otherwise fall back to the 4-item post-cover
  // mosaic built from the collection's top preview posts.
  const customCover = top && (top.cover_image || top.cover || "");
  let coverHTML;
  if (customCover) {
    const url = customCover.startsWith("/api/") ? customCover : proxied(customCover, { w: 480, q: 82 });
    coverHTML = `<div class="curator-card__cover curator-card__cover--custom" style="background-image:url('${url}')"></div>`;
  } else {
    const tiles = [];
    for (let i = 0; i < 4; i++) tiles.push(tileFor(preview[i]));
    coverHTML = `<div class="curator-card__cover">${tiles.join("")}</div>`;
  }

  // Top voted post — highlighted "editorial" strip: 7-day winner.
  // Rendered as a clickable link to the post detail. Only shown if the
  // curator has a post with >=1 upvote in the last 7 days.
  const topVotedBlock = tvp
    ? `
      <a class="curator-card__tvp" href="post.html?id=${encodeURIComponent(tvp.id)}" data-testid="curator-tvp-${c.username}">
        <span class="curator-card__tvp-label">
          <span class="curator-card__tvp-icon" aria-hidden="true">${(tvp.vote_score || 0) < 0 ? "▼" : "▲"}</span>
          Post mais votado · 7 dias
        </span>
        <strong class="curator-card__tvp-title">${esc(tvp.title || "Sem título")}</strong>
        <span class="curator-card__tvp-stats">
          ${voteInline(tvp.vote_score || 0, { testid: `curator-tvp-vote-${c.username}` })}
          <span>${BOOKMARK_SVG} ${tvp.favorite_count || 0}</span>
          <span>💬 ${tvp.comment_count || 0}</span>
        </span>
      </a>`
    : "";

  const topBlock = top
    ? `
      <a class="curator-card__top" href="collection.html?id=${encodeURIComponent(top.id)}" data-testid="curator-top-col-${top.id}">
        ${coverHTML}
        <div class="curator-card__top-meta">
          <span class="curator-card__top-label">Coleção em destaque</span>
          <strong>${esc(top.name)}</strong>
          <span class="curator-card__top-count">${top.item_count || 0} ${top.item_count === 1 ? "item" : "itens"}</span>
        </div>
      </a>`
    : "";

  return `
    <article class="curator-card curator-card--clickable" data-testid="curator-card-${c.username}" data-uid="${c.uid || ''}" data-profile-url="profile.html?u=${encodeURIComponent(c.username || '')}">
      <div class="curator-card__header">
        ${av}
        <div class="curator-card__identity">
          <a class="curator-card__name" href="profile.html?u=${encodeURIComponent(c.username || '')}" data-testid="curator-profile-link-${c.username}">
            ${esc(c.name || c.username || "Anônimo")}${badge}
          </a>
          <div class="curator-card__handle">@${esc(c.username || "")}</div>
          ${officialAreasBadge}
        </div>
      </div>
      <div class="curator-card__areas">${areas || `<span class="curator-card__area">Sem áreas definidas</span>`}</div>
      ${topVotedBlock}
      <div class="curator-card__stats">
        ${entry.streak_weeks > 0 ? `<a class="curator-card__streak" href="curator.html?u=${encodeURIComponent(c.username || '')}" data-testid="curator-streak-${c.username}" title="Ver histórico de streak">🔥 <strong>${entry.streak_weeks}</strong> ${entry.streak_weeks === 1 ? "semana" : "semanas"}</a>` : ""}
        <span data-testid="curator-recent-posts-${c.username}"><strong>${entry.recent_posts_30d || 0}</strong> pubs · 30d</span>
        <span data-testid="curator-vote-total-${c.username}" title="Votos acumulados em todos os posts">
          ${voteIcon(entry.vote_score_total || 0)} <strong>${entry.vote_score_total || 0}</strong> votos
        </span>
      </div>
      ${topBlock}
    </article>`;
}

// Module-level cache of the current fetched results so we can re-filter
// client-side (e.g. toggling "só oficiais") without hitting the network.
let _lastResults = [];
let _onlyOfficial = false;

async function load(area) {
  const grid = document.getElementById("curators-grid");
  grid.innerHTML = `<p class="curators-loading" data-testid="curators-loading">Carregando…</p>`;
  try {
    const url = area ? `${API}/curators/featured?limit=18&area=${area}` : `${API}/curators/featured?limit=18`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { results } = await r.json();
    _lastResults = Array.isArray(results) ? results : [];
    renderFromCache();
  } catch (e) {
    console.warn("curators load failed", e);
    grid.innerHTML = `<p class="curators-empty">Não foi possível carregar os curadores. Tente novamente em instantes.</p>`;
  }
}

// Re-render the grid from the module cache, applying the current "só oficiais"
// filter + sort. Extracted so toggling the filter doesn't re-fetch.
function renderFromCache() {
  const grid = document.getElementById("curators-grid");
  let items = _lastResults.slice();
  if (_onlyOfficial) {
    items = items.filter((entry) => {
      const c = entry.curator || {};
      const areas = Array.isArray(c.curator_areas) ? c.curator_areas : [];
      return areas.length > 0;
    });
    // Sort by number of curated areas DESC. Ties broken by existing order
    // (which reflects the backend's "featured" ranking).
    items.sort((a, b) => {
      const la = ((a.curator && a.curator.curator_areas) || []).length;
      const lb = ((b.curator && b.curator.curator_areas) || []).length;
      return lb - la;
    });
  }
  if (items.length === 0) {
    grid.innerHTML = `<p class="curators-empty" data-testid="curators-empty">${_onlyOfficial ? "Nenhum curador oficial nessa área ainda." : "Nenhum curador ativo nesta área nos últimos 30 dias."}</p>`;
    return;
  }
  grid.innerHTML = items.map(renderCard).join("");
  grid.querySelectorAll("article.curator-card--clickable").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.closest("a, button, input, select, textarea")) return;
      const url = card.dataset.profileUrl;
      if (url) window.location.href = url;
    });
  });
}

function wireFilters() {
  const chips = document.querySelectorAll("#curators-filters .explore-filter[data-area]");
  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      chips.forEach((c) => c.setAttribute("aria-pressed", c === chip ? "true" : "false"));
      load(chip.dataset.area || "");
    });
  });
  // "Só oficiais" is an independent toggle — combines with the area chips
  // instead of replacing them, so users can filter by both.
  const officialBtn = document.getElementById("curators-only-official");
  if (officialBtn) {
    officialBtn.addEventListener("click", () => {
      _onlyOfficial = !_onlyOfficial;
      officialBtn.setAttribute("aria-pressed", _onlyOfficial ? "true" : "false");
      officialBtn.classList.toggle("is-active", _onlyOfficial);
      renderFromCache();
    });
  }
}

window.addEventListener("DOMContentLoaded", () => {
  load("");
  wireFilters();
});
