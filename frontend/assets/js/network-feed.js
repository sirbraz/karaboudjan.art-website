/*
 * network-feed.js — "Da sua rede" personalised feed on the Home page.
 * Extracted from index.js (Feb 2026 modularization pass).
 */
import { auth, apiFetch, VERIFIED_SVG, CURATOR_SVG, SHARE_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { AREA_LABEL, fmtDate, esc, stripHtml, setFavState, setFollowBtnState } from "./home-common.js";

export async function loadNetworkFeed() {
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (!auth.currentUser) return;
  const section = document.getElementById("network-feed");
  const wrap    = document.getElementById("network-feed-items");
  if (!section || !wrap) return;

  try {
    const r = await apiFetch("/feed?limit=12");
    if (!r.ok) return;
    const { results } = await r.json();
    if (!results || !results.length) return;

    section.hidden = false;
    wrap.innerHTML = results.map((p) => {
      const av = p.author_image
        ? `<img class="network-post__avatar" src="${p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image,{w:80,q:80})}" alt="" onerror="this.remove()"/>`
        : `<span class="network-post__avatar network-post__avatar--initial">${(p.author_name || p.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
      const badge = p.author_is_curator
        ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
        : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
      const kindLabel = p.kind === "recommendation" ? "Recomendação" : "Publicação";
      const rawPreview = p.blurb ? p.blurb : stripHtml(p.body || "");
      const preview = rawPreview.slice(0, 200);
      const previewTail = rawPreview.length > 200 ? "…" : "";
      const shareUrl = `${window.location.origin}/pages/post.html?id=${encodeURIComponent(p.id)}`;
      const postUrl  = `pages/post.html?id=${encodeURIComponent(p.id)}`;
      const isOwnPost = auth.currentUser && p.author_uid === auth.currentUser.uid;
      return `
        <article class="network-post network-post--clickable" data-testid="network-post-${p.id}" data-post-id="${p.id}" data-post-url="${postUrl}" data-author="${p.author_username || ''}" data-author-uid="${p.author_uid || ''}">
          <header class="network-post__meta">
            <a class="network-post__author" href="pages/profile.html?u=${encodeURIComponent(p.author_username || '')}">
              ${av}
              <span class="network-post__name">${esc(p.author_name || p.author_username)}${badge}</span>
            </a>
            <span class="network-post__area">${AREA_LABEL[p.area] || p.area}</span>
            <span class="network-post__kind">${kindLabel}</span>
            <time class="network-post__time">${fmtDate(p.created_at)}</time>
          </header>
          <a class="network-post__title-link" href="${postUrl}">
            <h3 class="network-post__title">${esc(p.title)}</h3>
          </a>
          <p class="network-post__body">${esc(preview)}${previewTail}</p>
          <div class="network-post__stats" data-testid="network-stats-${p.id}">
            <span class="stat" data-testid="stat-fav-${p.id}" aria-label="${p.favorite_count || 0} favoritos"><span class="stat__icon" aria-hidden="true">❤</span> ${p.favorite_count || 0}</span>
            <span class="stat" data-testid="stat-cmt-${p.id}" aria-label="${p.comment_count || 0} comentários"><span class="stat__icon" aria-hidden="true">💬</span> ${p.comment_count || 0}</span>
            <span class="stat" data-testid="stat-shr-${p.id}" aria-label="${p.share_count || 0} compartilhamentos"><span class="stat__icon" aria-hidden="true">${SHARE_SVG}</span> ${p.share_count || 0}</span>
          </div>
          <footer class="network-post__footer">
            ${isOwnPost ? "" : `
              <button class="follow-btn follow-btn--card" data-follow="${p.author_username || ''}" data-testid="network-follow-${p.id}" hidden>…</button>
            `}
            <button class="favorite-btn" data-post="${p.id}" data-testid="network-favorite-${p.id}" aria-label="Favoritar">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
              <span>Favoritar</span>
            </button>
            <button class="network-post__share" data-share="${shareUrl}" data-testid="network-share-${p.id}" aria-label="Compartilhar">
              ${SHARE_SVG}
              <span>Compartilhar</span>
            </button>
          </footer>
        </article>`;
    }).join("");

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
            stat.innerHTML = `<span class="stat__icon">❤</span> ${next}`;
          }
        } catch {
          setFavState(btn, was);
        } finally { btn.disabled = false; }
      });
    }

    for (const btn of wrap.querySelectorAll(".follow-btn--card")) {
      const uname = btn.dataset.follow;
      if (!uname) continue;
      btn.hidden = false;
      try {
        const r = await apiFetch(`/follow/${encodeURIComponent(uname)}/status`);
        if (r.ok) {
          const { following, self } = await r.json();
          if (self) { btn.hidden = true; continue; }
          setFollowBtnState(btn, !!following);
        }
      } catch { void 0; }
      btn.addEventListener("click", async () => {
        const was = btn.classList.contains("is-following");
        btn.disabled = true;
        setFollowBtnState(btn, !was);
        try {
          const r = await apiFetch(`/follow/${encodeURIComponent(uname)}`, { method: was ? "DELETE" : "POST" });
          if (!r.ok) throw new Error(await r.text());
        } catch {
          setFollowBtnState(btn, was);
        } finally { btn.disabled = false; }
      });
    }

    // Make the whole card clickable — but ignore clicks landing on interactive
    // descendants (links, buttons, form controls). Uses closest() so we don't
    // navigate when the user clicks the author name, follow, favorite, share,
    // title link, or any other actionable element inside the card.
    wrap.querySelectorAll("article.network-post--clickable").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest("a, button, input, textarea, select")) return;
        const url = card.dataset.postUrl;
        if (url) window.location.href = url;
      });
    });
  } catch (e) { console.warn("network feed failed", e); }
}
