/*
 * index.js — Home-page orchestrator. All big feature logic lives in dedicated
 * modules (home-search.js, network-feed.js, explore-collections.js). This
 * file only wires them up and renders the classic book grid.
 */
import { applyCover } from "./cover-fallback.js";
import { autoResumePush } from "./push-lib.js";

import { loadNetworkFeed } from "./network-feed.js";
import { loadExploreCollections, loadRecentCollections, wireExploreFilters } from "./explore-collections.js";
import { loadTrendingHero } from "./trending-hero.js";
import { auth, apiFetch, onAuthReady } from "./auth-lib.js";
import { mountMasonry, relayoutMasonry } from "./masonry.js";

autoResumePush();

const ESC = (s) => (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));

async function loadFeed() {
  const feedContainer = document.getElementById("feed");
  const AREA_LABELS = { books: "Livros", people: "Pessoas" };
  try {
    // Home shows only articles/publications — book reviews live on the
    // book detail page and on the author's profile (not in this feed).
    const resp = await fetch("/api/posts?limit=12&kind=publication");
    const data = resp.ok ? await resp.json() : { results: [] };
    const posts = data.results || [];
    feedContainer.innerHTML = "";
    if (posts.length === 0) {
      feedContainer.innerHTML = `<p style="text-align:center;color:#6b7280;padding:40px;">Ainda não há publicações — os curadores estão preparando as primeiras.</p>`;
      return;
    }

    // Pre-load caller votes + reading list state for these posts in parallel
    // so we can paint the active states on first render without extra DOM churn.
    const [voteMap, savedMap] = await Promise.all([
      preloadVotes(posts),
      preloadSaved(posts),
    ]);

    posts.forEach((p) => {
      const card = document.createElement("article");
      card.className = "curator-post-card";
      card.dataset.testid = `home-post-${p.id}`;

      const link = document.createElement("a");
      link.className = "curator-post-card__link";
      link.href = `/pages/post.html?id=${encodeURIComponent(p.id)}`;
      const cover = p.cover_image || p.book_cover;
      applyCover(link, cover || "", p.title, cover ? { w: 800, q: 82 } : undefined);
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
        <h3 class="curator-post-card__title">${ESC(shortTitle)}</h3>
        <p class="curator-post-card__author">${ESC(author)}</p>`;
      card.appendChild(link);

      // Upvote + Save action row (Reddit-style)
      const actionsRow = renderActionsRow(p, voteMap.get(p.id) || 0, savedMap.get(p.id) || false);
      card.appendChild(actionsRow);
      wireActions(actionsRow, p);

      feedContainer.appendChild(card);
    });

    setTimeout(() => {
      feedContainer.querySelectorAll(".curator-post-card").forEach((card, index) => {
        card.style.opacity = "0";
        card.style.animation = `fadeInUp 0.4s ease ${index * 0.06}s forwards`;
      });
    }, 50);

    // Kick off masonry after DOM + fadeIn are stamped — the lib measures
    // heights so it must run after cards + covers are laid out.
    setTimeout(() => mountMasonry(feedContainer), 220);
    // Re-layout whenever a cover image finishes decoding
    feedContainer.querySelectorAll("img").forEach((img) => {
      if (img.complete) return;
      img.addEventListener("load", () => relayoutMasonry(feedContainer), { once: true });
    });
  } catch (error) {
    console.error("Erro ao buscar posts:", error);
  }
}

// ---------- Actions row: upvote + save ----------
function renderActionsRow(p, myVote, isSaved) {
  const row = document.createElement("div");
  row.className = "curator-post-card__actions";
  const score = Number(p.vote_score || 0);
  const bookId = p.book_id || null;
  const upActive = myVote === 1 ? "is-active" : "";
  const saveActive = isSaved ? "is-active" : "";
  row.innerHTML = `
    <button type="button" class="curator-post-card__upvote ${upActive}" data-role="upvote" data-post-id="${p.id}" data-testid="home-upvote-${p.id}" aria-label="Upvote">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5l0 14M5 12l7-7 7 7"/></svg>
      <span class="curator-post-card__upvote-count" data-role="count">${score}</span>
    </button>
    <button type="button" class="curator-post-card__save ${saveActive}"
            data-role="save"
            data-post-id="${p.id}"
            data-book-id="${bookId || ''}"
            data-testid="home-save-${p.id}"
            aria-label="${bookId ? 'Salvar livro em Quero ler' : 'Salvar publicação'}"
            title="${bookId ? 'Adicionar o livro à sua lista Quero ler' : 'Salvar esta publicação'}">
      <svg viewBox="0 0 24 24" fill="${isSaved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
      <span>${isSaved ? 'Salvo' : 'Salvar'}</span>
    </button>
  `;
  return row;
}

async function preloadVotes(posts) {
  // Anonymous callers still get 200 back from /vote endpoint. We batch these
  // one-by-one because there's no bulk endpoint; parallelism keeps it fast.
  const out = new Map();
  await Promise.all(posts.map(async (p) => {
    try {
      const r = await apiFetch(`/posts/${encodeURIComponent(p.id)}/vote`, { silent403: true });
      if (r.ok) {
        const d = await r.json();
        out.set(p.id, d.my_vote || 0);
      }
    } catch { /* silent */ }
  }));
  return out;
}

async function preloadSaved(posts) {
  const out = new Map();
  if (!auth.currentUser) return out;
  await Promise.all(posts.map(async (p) => {
    try {
      if (p.book_id) {
        // Reading list status endpoint returns {list: "want"|"reading"|...|null}
        const r = await apiFetch(`/books/${encodeURIComponent(p.book_id)}/status`, { silent403: true });
        if (r.ok) {
          const d = await r.json();
          out.set(p.id, !!(d && d.list));
        }
      } else {
        const r = await apiFetch(`/favorites/${encodeURIComponent(p.id)}/status`, { silent403: true });
        if (r.ok) {
          const d = await r.json();
          out.set(p.id, !!(d && d.favorited));
        }
      }
    } catch { /* silent */ }
  }));
  return out;
}

function wireActions(row, p) {
  const upBtn = row.querySelector('[data-role="upvote"]');
  const saveBtn = row.querySelector('[data-role="save"]');
  const countEl = row.querySelector('[data-role="count"]');

  upBtn.addEventListener("click", async (e) => {
    e.preventDefault(); e.stopPropagation();
    const willActivate = !upBtn.classList.contains("is-active");
    upBtn.classList.toggle("is-active", willActivate);
    const r = await apiFetch(`/posts/${encodeURIComponent(p.id)}/vote`, {
      method: "POST",
      body: JSON.stringify({ value: willActivate ? 1 : 0 }),
    });
    if (r.ok) {
      const d = await r.json();
      countEl.textContent = String(d.vote_score || 0);
      upBtn.classList.toggle("is-active", (d.my_vote || 0) === 1);
    } else {
      upBtn.classList.toggle("is-active", !willActivate); // revert
    }
  });

  saveBtn.addEventListener("click", async (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!auth.currentUser) {
      window.location.href = "/pages/login.html";
      return;
    }
    const isSaved = saveBtn.classList.contains("is-active");
    saveBtn.classList.toggle("is-active", !isSaved);
    // Contextual save: book → reading list "want"; otherwise favorites toggle.
    if (p.book_id) {
      if (isSaved) {
        // Backend expects the list_type + book_id path.
        // We don't know the current list_type without a fetch; DELETE any of
        // the four is safe because the doc key is `${uid}_${book_id}` and
        // Firestore idempotently deletes.
        await apiFetch(`/lists/want/${encodeURIComponent(p.book_id)}`, { method: "DELETE" });
      } else {
        await apiFetch(`/lists/want`, { method: "POST", body: JSON.stringify({ book_id: p.book_id }) });
      }
    } else {
      await apiFetch(`/favorites/${encodeURIComponent(p.id)}`, {
        method: isSaved ? "DELETE" : "POST",
      });
    }
    // Update label
    const svg = saveBtn.querySelector("svg");
    const now = !isSaved;
    if (svg) svg.setAttribute("fill", now ? "currentColor" : "none");
    saveBtn.querySelector("span").textContent = now ? "Salvo" : "Salvar";
  });
}

window.addEventListener("DOMContentLoaded", () => {
  loadFeed();
  loadTrendingHero();
  loadNetworkFeed();
  loadExploreCollections();
  loadRecentCollections();
  wireExploreFilters();
});
