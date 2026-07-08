/*
 * explore-collections.js — Home-page "Explorar coleções" + "Novas essa semana"
 * Public feed of collections. Uses /api/collections/popular and /recent.
 */
import { API, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { esc } from "./home-common.js";

function tileFor(p) {
  // Prefer the ARTICLE's own cover — that's the item's visual identity.
  // Author avatars are never used here to avoid the "same face bleeds into
  // every tile" bug when a curator has multiple items in the collection.
  const cov = p && (p.cover_image || p.book_cover);
  if (cov) {
    const url = cov.startsWith("/api/") ? cov : proxied(cov, { w: 300, q: 80 });
    return `<div class="exp-col-card__cover-tile" style="background-image:url('${url}')"></div>`;
  }
  if (p) {
    const areaColor = p.area === "films" ? "#5B21B6"
                     : p.area === "series" ? "#065F46"
                     : p.area === "people" ? "#B45309"
                     : "#0088A9";
    const initial = (p.title || p.author_name || p.author_username || "?").trim().slice(0, 1).toUpperCase();
    return `<div class="exp-col-card__cover-tile" style="background:linear-gradient(135deg, ${areaColor}, #24252A);display:flex;align-items:center;justify-content:center;color:#fff;font-family:'Libre Baskerville',serif;font-size:1.1rem;">${initial}</div>`;
  }
  return `<div class="exp-col-card__cover-tile"></div>`;
}

function cardHTML(entry, testidPrefix) {
  const c = entry.collection || {};
  const owner = entry.owner || {};
  const previews = (entry.preview_posts || []).slice(0, 4);
  const link = `pages/collection.html?id=${encodeURIComponent(c.id)}`;

  // If the collection has a custom cover image uploaded by its owner,
  // that takes precedence over the 4-post mosaic — it's the persistent
  // visual identity of the collection until the owner removes it.
  let coverHTML;
  if (c.cover_image) {
    const src = c.cover_image.startsWith("/api/") ? c.cover_image : proxied(c.cover_image, { w: 480, q: 82 });
    coverHTML = `<div class="exp-col-card__cover exp-col-card__cover--single" style="background-image:url('${src}')"></div>`;
  } else if (previews.length) {
    const tiles = [];
    for (let i = 0; i < 4; i++) tiles.push(tileFor(previews[i]));
    coverHTML = `<div class="exp-col-card__cover">${tiles.join("")}</div>`;
  } else {
    coverHTML = `<div class="exp-col-card__cover exp-col-card__cover--empty">Coleção vazia</div>`;
  }

  const ownerAvatar = owner.image
    ? `<img class="exp-col-card__avatar" src="${owner.image.startsWith('/api/') ? owner.image : proxied(owner.image, { w: 64, q: 80 })}" alt="" onerror="this.remove()"/>`
    : `<span class="exp-col-card__avatar">${(owner.name || owner.username || "?").trim().slice(0,1).toUpperCase()}</span>`;

  const badge = owner.is_curator
    ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
    : (owner.verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");

  return `
    <a class="exp-col-card" href="${link}"
       data-testid="${testidPrefix}-${c.id}"
       data-col-id="${c.id}">
      ${coverHTML}
      <div class="exp-col-card__body">
        <h3 class="exp-col-card__title">${esc(c.name || "Coleção")}</h3>
        ${c.description ? `<p class="exp-col-card__desc">${esc(c.description)}</p>` : ""}
        <div class="exp-col-card__owner">
          ${ownerAvatar}
          <span>${esc(owner.name || owner.username || "Anônimo")}${badge}</span>
          <span class="exp-col-card__count">${c.item_count || 0} ${(c.item_count === 1) ? "item" : "itens"}</span>
        </div>
      </div>
    </a>`;
}

export async function loadExploreCollections(area = "") {
  const section = document.getElementById("explore-collections");
  const grid = document.getElementById("explore-collections-grid");
  if (!section || !grid) return;
  try {
    const url = area ? `${API}/collections/popular?limit=12&area=${area}` : `${API}/collections/popular?limit=12`;
    const r = await fetch(url);
    if (!r.ok) {
      console.warn("popular collections HTTP", r.status);
      return;
    }
    const { results } = await r.json();
    if (!Array.isArray(results)) return;
    // Show the section on first load even if the current filter is empty,
    // so users can switch back to "Todas" without the whole section disappearing.
    section.hidden = false;
    if (results.length === 0) {
      grid.innerHTML = `<p class="explore-empty" data-testid="explore-empty">Nenhuma coleção nesta área ainda. Volte em breve.</p>`;
      return;
    }
    grid.innerHTML = results.map((e) => cardHTML(e, "explore-col")).join("");
  } catch (e) {
    console.warn("explore collections failed", e);
  }
}

// Wire up filter chips exactly once
export function wireExploreFilters() {
  const chips = document.querySelectorAll("#explore-filters .explore-filter");
  if (!chips.length) return;
  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      chips.forEach((c) => c.setAttribute("aria-pressed", c === chip ? "true" : "false"));
      loadExploreCollections(chip.dataset.area || "");
    });
  });
}

export async function loadRecentCollections() {
  const section = document.getElementById("recent-collections");
  const rail = document.getElementById("recent-collections-rail");
  if (!section || !rail) return;
  try {
    const r = await fetch(`${API}/collections/recent?limit=12`);
    if (!r.ok) return;
    const { results } = await r.json();
    if (!Array.isArray(results) || results.length === 0) return;
    section.hidden = false;
    rail.innerHTML = results.map((e) => cardHTML(e, "recent-col")).join("");
  } catch (e) {
    console.warn("recent collections failed", e);
  }
}
