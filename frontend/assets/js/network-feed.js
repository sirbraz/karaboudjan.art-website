/*
 * network-feed.js — "Da sua rede" personalised feed on the Home page.
 * Paginated 6 posts per page with prev/next arrows. No follow button on
 * the card (moved to the author profile page).
 */
import { auth, apiFetch, VERIFIED_SVG, CURATOR_SVG, SHARE_SVG, BOOKMARK_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { AREA_LABEL, fmtDate, esc, stripHtml, setFavState } from "./home-common.js";

const PAGE_SIZE = 6;
let allPosts = [];
let filteredPosts = [];
let currentPage = 1;
let currentArea = "all";  // "all" | "books" | "films" | "series"
let wrap = null;
let pagerInfo = null;
let prevBtn = null;
let nextBtn = null;
let pager = null;
let chipsWrap = null;

function applyAreaFilter() {
  filteredPosts = currentArea === "all"
    ? allPosts
    : allPosts.filter((p) => p.area === currentArea);
  currentPage = 1;
}

function renderCard(p) {
  const av = p.author_image
    ? `<img class="network-post__avatar" src="${p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image,{w:80,q:80})}" alt="" onerror="this.remove()"/>`
    : `<span class="network-post__avatar network-post__avatar--initial">${(p.author_name || p.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
  const badge = p.author_is_curator
    ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
    : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
  const kindLabel = p.kind === "recommendation" ? "Recomendação" : "Publicação";
  const editorialSeal = p.is_official
    ? `<span class="post-view__official-seal post-view__official-seal--card" data-testid="feed-official-${p.id}"><span class="post-view__official-seal-icon" aria-hidden="true">◈</span><span class="post-view__official-seal-label">Oficial</span></span>`
    : p.picked_by_uid
      ? `<span class="post-view__pick-seal post-view__pick-seal--card" data-testid="feed-pick-${p.id}" data-popover-type="curator-pick"><span class="post-view__pick-seal-icon" aria-hidden="true">✦</span><span class="post-view__pick-seal-label">Destaque</span></span>`
      : "";
  const rawPreview = p.blurb ? p.blurb : stripHtml(p.body || "");
  const preview = rawPreview.slice(0, 200);
  const previewTail = rawPreview.length > 200 ? "…" : "";
  const shareUrl = `${window.location.origin}/pages/post.html?id=${encodeURIComponent(p.id)}`;
  const postUrl  = `pages/post.html?id=${encodeURIComponent(p.id)}`;
  return `
    <article class="network-post network-post--clickable" data-testid="network-post-${p.id}" data-post-id="${p.id}" data-post-url="${postUrl}">
      <header class="network-post__meta">
        <a class="network-post__author" href="pages/profile.html?u=${encodeURIComponent(p.author_username || '')}">
          ${av}
          <span class="network-post__name">${esc(p.author_name || p.author_username)}${badge}</span>
        </a>
        <span class="network-post__area">${AREA_LABEL[p.area] || p.area}</span>
        ${editorialSeal}
        <span class="network-post__kind${p.kind === "recommendation" ? " network-post__kind--recommendation" : ""}" data-testid="network-kind-${p.id}">${p.kind === "recommendation" ? "Recomendações" : kindLabel}</span>
        <time class="network-post__time">${fmtDate(p.created_at)}</time>
      </header>
      <a class="network-post__title-link" href="${postUrl}">
        <h3 class="network-post__title">${esc(p.title)}</h3>
      </a>
      <p class="network-post__body">${esc(preview)}${previewTail}</p>
      <div class="network-post__stats" data-testid="network-stats-${p.id}">
        <span class="stat" data-testid="stat-fav-${p.id}" aria-label="${p.favorite_count || 0} salvos"><span class="stat__icon" aria-hidden="true">${BOOKMARK_SVG}</span> ${p.favorite_count || 0}</span>
        <span class="stat" data-testid="stat-cmt-${p.id}" aria-label="${p.comment_count || 0} comentários"><span class="stat__icon" aria-hidden="true">💬</span> ${p.comment_count || 0}</span>
        <span class="stat" data-testid="stat-shr-${p.id}" aria-label="${p.share_count || 0} compartilhamentos"><span class="stat__icon" aria-hidden="true">${SHARE_SVG}</span> ${p.share_count || 0}</span>
      </div>
      <footer class="network-post__footer">
        <button class="favorite-btn" data-post="${p.id}" data-testid="network-favorite-${p.id}" aria-label="Salvar">
          ${BOOKMARK_SVG}
          <span>Salvar</span>
        </button>
        <button class="network-post__share" data-share="${shareUrl}" data-testid="network-share-${p.id}" aria-label="Compartilhar">
          ${SHARE_SVG}
          <span>Compartilhar</span>
        </button>
      </footer>
    </article>`;
}

async function renderPage() {
  const totalPages = Math.max(1, Math.ceil(filteredPosts.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  const start = (currentPage - 1) * PAGE_SIZE;
  const items = filteredPosts.slice(start, start + PAGE_SIZE);
  if (!items.length) {
    wrap.innerHTML = `<div class="network-feed__empty" data-testid="network-feed-empty">Nenhuma publicação nessa categoria ainda.</div>`;
  } else {
    wrap.innerHTML = items.map(renderCard).join("");
  }
  if (pagerInfo) pagerInfo.textContent = `Página ${currentPage} de ${totalPages}`;
  if (prevBtn) prevBtn.disabled = currentPage === 1;
  if (nextBtn) nextBtn.disabled = currentPage === totalPages || filteredPosts.length === 0;
  if (pager) pager.hidden = filteredPosts.length <= PAGE_SIZE;
  await wireCardInteractions();
}

async function wireCardInteractions() {
  wrap.querySelectorAll(".network-post__share").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const url = btn.dataset.share;
      try { await navigator.clipboard.writeText(url); }
      catch { window.prompt("Copie o link:", url); }
      const span = btn.querySelector("span");
      const original = span.textContent;
      span.textContent = "Copiado!";
      btn.classList.add("is-copied");
      setTimeout(() => { span.textContent = original; btn.classList.remove("is-copied"); }, 1600);
      const card = btn.closest("article.network-post");
      const postId = card?.dataset.postId;
      if (postId && auth.currentUser) {
        try {
          const r = await apiFetch(`/posts/${postId}/share`, { method: "POST" });
          if (r.ok) {
            const shr = card?.querySelector(`[data-testid="stat-shr-${postId}"]`);
            if (shr) shr.innerHTML = `<span class="stat__icon">${SHARE_SVG}</span> ${(await r.json()).share_count}`;
          }
        } catch { void 0; }
      }
    });
  });

  for (const btn of wrap.querySelectorAll(".favorite-btn")) {
    const postId = btn.dataset.post;
    try {
      const r = await apiFetch(`/favorites/${postId}/status`);
      if (r.ok) {
        const { favorited } = await r.json();
        setFavState(btn, !!favorited);
      }
    } catch { void 0; }
    btn.addEventListener("click", async () => {
      const was = btn.classList.contains("is-favorited");
      btn.disabled = true;
      setFavState(btn, !was);
      try {
        const r = await apiFetch(`/favorites/${postId}`, { method: was ? "DELETE" : "POST" });
        if (!r.ok) throw new Error(await r.text());
        const card = btn.closest("article.network-post");
        const stat = card?.querySelector(`[data-testid="stat-fav-${postId}"]`);
        if (stat) {
          const cur = parseInt(stat.textContent.replace(/\D/g, ""), 10) || 0;
          const next = Math.max(0, cur + (was ? -1 : 1));
          stat.innerHTML = `<span class="stat__icon">${BOOKMARK_SVG}</span> ${next}`;
        }
      } catch {
        setFavState(btn, was);
      } finally { btn.disabled = false; }
    });
  }

  // Whole-card clickable — ignore interactive descendants
  wrap.querySelectorAll("article.network-post--clickable").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.closest("a, button, input, textarea, select")) return;
      const url = card.dataset.postUrl;
      if (url) window.location.href = url;
    });
  });
}

export async function loadNetworkFeed() {
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (!auth.currentUser) return;
  const section = document.getElementById("network-feed");
  wrap = document.getElementById("network-feed-items");
  if (!section || !wrap) return;

  try {
    // Ask for up to 60 posts so the pager can page through what the user follows.
    // Reviews (kind=recommendation) belong on the book page + author profile,
    // never on the personalised home feed — filter server-side.
    const r = await apiFetch("/feed?limit=60&kind=publication");
    if (!r.ok) return;
    const { results } = await r.json();
    if (!results || !results.length) return;

    allPosts = results;
    section.hidden = false;
    applyAreaFilter();

    // Insert area filter chips at the top of the section (once).
    const header = section.querySelector(".network-feed__header");
    chipsWrap = section.querySelector(".network-feed__chips");
    if (!chipsWrap && header) {
      chipsWrap = document.createElement("div");
      chipsWrap.className = "network-feed__chips";
      chipsWrap.setAttribute("role", "tablist");
      chipsWrap.setAttribute("aria-label", "Filtrar por área");
      chipsWrap.setAttribute("data-testid", "network-feed-chips");
      const AREAS = [
        { key: "all",    label: "Todas" },
        { key: "books",  label: "Livros" },
        { key: "films",  label: "Filmes" },
        { key: "series", label: "Séries" },
        { key: "people", label: "Pessoas" },
      ];
      chipsWrap.innerHTML = AREAS.map((a) => `
        <button type="button" class="network-feed__chip ${a.key === "all" ? "is-active" : ""}" data-area="${a.key}" data-testid="network-feed-chip-${a.key}" role="tab" aria-selected="${a.key === "all" ? "true" : "false"}">${a.label}</button>
      `).join("");
      header.after(chipsWrap);
      chipsWrap.querySelectorAll(".network-feed__chip").forEach((btn) => {
        btn.addEventListener("click", () => {
          const area = btn.dataset.area;
          if (area === currentArea) return;
          currentArea = area;
          chipsWrap.querySelectorAll(".network-feed__chip").forEach((b) => {
            const active = b.dataset.area === currentArea;
            b.classList.toggle("is-active", active);
            b.setAttribute("aria-selected", active ? "true" : "false");
          });
          applyAreaFilter();
          renderPage();
        });
      });
    }

    // Ensure a pager exists inside the section (below the items grid).
    pager = section.querySelector(".network-feed__pager");
    if (!pager) {
      pager = document.createElement("nav");
      pager.className = "network-feed__pager";
      pager.setAttribute("data-testid", "network-feed-pager");
      pager.innerHTML = `
        <button type="button" class="network-feed__pager-btn" data-role="prev" data-testid="network-feed-prev" aria-label="Página anterior">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <span class="network-feed__pager-info" data-testid="network-feed-info">Página 1 de 1</span>
        <button type="button" class="network-feed__pager-btn" data-role="next" data-testid="network-feed-next" aria-label="Próxima página">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        </button>`;
      wrap.after(pager);
    }
    prevBtn = pager.querySelector('[data-role="prev"]');
    nextBtn = pager.querySelector('[data-role="next"]');
    pagerInfo = pager.querySelector(".network-feed__pager-info");
    prevBtn.addEventListener("click", () => { if (currentPage > 1) { currentPage--; renderPage(); wrap.scrollIntoView({ block: "start", behavior: "smooth" }); } });
    nextBtn.addEventListener("click", () => { const totalPages = Math.ceil(filteredPosts.length / PAGE_SIZE); if (currentPage < totalPages) { currentPage++; renderPage(); wrap.scrollIntoView({ block: "start", behavior: "smooth" }); } });

    await renderPage();
  } catch (e) { console.warn("network feed failed", e); }
}
