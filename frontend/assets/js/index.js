/*
 * index.js — Home-page orchestrator. All big feature logic lives in dedicated
 * modules (home-search.js, network-feed.js, explore-collections.js). This
 * file only wires them up and renders the classic book grid.
 */
import { collection, query, orderBy, limit, getDocs } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { applyCover } from "./cover-fallback.js";
import { autoResumePush } from "./push-lib.js";

import { db } from "./home-search.js";
import { loadNetworkFeed } from "./network-feed.js";
import { loadExploreCollections, loadRecentCollections, wireExploreFilters } from "./explore-collections.js";
import { loadTrendingHero } from "./trending-hero.js";

autoResumePush();

async function loadFeed() {
  const feedContainer = document.getElementById("feed");
  const AREA_LABELS = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };
  try {
    const resp = await fetch("/api/posts?limit=9");
    const data = resp.ok ? await resp.json() : { results: [] };
    const posts = data.results || [];
    feedContainer.innerHTML = "";
    if (posts.length === 0) {
      feedContainer.innerHTML = `<p style="grid-column:1/-1;text-align:center;color:#6b7280;padding:40px;">Ainda não há publicações — os curadores estão preparando as primeiras.</p>`;
      return;
    }
    posts.forEach((p) => {
      const link = document.createElement("a");
      link.className = "curator-post-card";
      link.href = `/pages/post.html?id=${encodeURIComponent(p.id)}`;
      link.dataset.testid = `home-post-${p.id}`;
      // Only real article covers — never fall back to the author avatar,
      // which would put the same face on every card by the same curator.
      const cover = p.cover_image || p.book_cover;
      if (cover) {
        applyCover(link, cover, p.title, { w: 800, q: 82 });
      } else {
        applyCover(link, "", p.title);
      }
      const title = (p.title || "Sem título");
      const shortTitle = title.length > 60 ? title.slice(0, 60).trim() + "…" : title;
      const author = p.author_name || p.author_username || "Anônimo";
      const areaLabel = AREA_LABELS[p.area] || p.area || "";
      const kindBadge = p.kind === "recommendation"
        ? `<span class="curator-post-card__kind curator-post-card__kind--recommendation" data-testid="home-kind-rec-${p.id}">Recomendações</span>`
        : "";
      link.innerHTML = `
        <div class="curator-post-card__meta">
          <span class="curator-post-card__area curator-post-card__area--${p.area || 'books'}">${areaLabel}</span>
          ${kindBadge}
          ${p.is_trending ? `<span class="curator-post-card__trending" data-testid="home-trending-${p.id}" aria-label="Em alta">🔥 Em alta</span>` : ""}
        </div>
        <h3 class="curator-post-card__title">${shortTitle.replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]))}</h3>
        <p class="curator-post-card__author">${author.replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]))}</p>`;
      feedContainer.appendChild(link);
    });
    setTimeout(() => {
      feedContainer.querySelectorAll(".curator-post-card").forEach((card, index) => {
        card.style.opacity = "0";
        card.style.animation = `fadeInUp 0.4s ease ${index * 0.06}s forwards`;
      });
    }, 50);
  } catch (error) {
    console.error("Erro ao buscar posts:", error);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  loadFeed();
  loadTrendingHero();
  loadNetworkFeed();
  loadExploreCollections();
  loadRecentCollections();
  wireExploreFilters();
});
