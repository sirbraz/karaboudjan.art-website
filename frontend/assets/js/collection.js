/*
 * collection.js — Public collection page. Renders a 2×2 cover from the
 * first four post authors + a network-feed grid of every post.
 */
import { API, apiFetch, auth, onAuthReady, VERIFIED_SVG, CURATOR_SVG, SHARE_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { stripHtml } from "./home-common.js";

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };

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
    // Wait for Firebase auth to hydrate so private collections can be
    // viewed by their owner (apiFetch attaches the Bearer token).
    await new Promise((resolve) => { const un = onAuthReady((u) => { un(); resolve(u); }); });
    const r = await apiFetch(`/collections/${encodeURIComponent(id)}`);
    if (!r.ok) { showNotFound(); return; }
    const { collection, posts, owner } = await r.json();

    document.getElementById("col-loading").hidden = true;
    document.getElementById("col-view").hidden = false;

    document.title = `${collection.name} — Karaboudjan.art`;
    const nameEl = document.getElementById("col-name");
    nameEl.textContent = collection.name || "";
    if (collection.is_private) {
      const badge = document.createElement("span");
      badge.className = "col-private-badge";
      badge.setAttribute("data-testid", "collection-private-badge");
      badge.title = "Coleção privada — só você vê";
      badge.innerHTML = `<span aria-hidden="true">🔒</span> Privada`;
      nameEl.appendChild(badge);
    }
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

    // Owner controls (share/follow/pin/private) — wire BEFORE early-return
    // so an empty collection still shows the owner toggles.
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
    wireFollowButton(id);
    loadFollowersStrip(id);
    wirePinButton(id, collection, owner);
    wirePrivateButton(id, collection, owner);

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
      const rawPreview = p.blurb ? p.blurb : stripHtml(p.body || "");
      const preview = rawPreview.slice(0, 200);
      const previewTail = rawPreview.length > 200 ? "…" : "";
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
          <p class="network-post__body">${esc(preview)}${previewTail}</p>
          <div class="network-post__stats">
            <span class="stat" aria-label="favoritos"><span class="stat__icon" aria-hidden="true">❤</span> ${p.favorite_count || 0}</span>
            <span class="stat" aria-label="comentários"><span class="stat__icon" aria-hidden="true">💬</span> ${p.comment_count || 0}</span>
            <span class="stat" aria-label="compartilhamentos"><span class="stat__icon" aria-hidden="true">${SHARE_SVG}</span> ${p.share_count || 0}</span>
          </div>
        </article>`;
    }).join("");
  } catch { showNotFound(); }
}

async function wirePrivateButton(colId, collection, owner) {
  const btn = document.getElementById("col-private-btn");
  if (!btn) return;
  await new Promise((resolve) => { const un = onAuthReady((u) => { un(); resolve(u); }); });
  const me = auth.currentUser;
  if (!me || !owner || me.uid !== owner.uid) { btn.hidden = true; return; }
  btn.hidden = false;
  const setState = (isPrivate) => {
    btn.setAttribute("aria-pressed", isPrivate ? "true" : "false");
    btn.classList.toggle("is-private", isPrivate);
    const label = btn.querySelector("[data-private-label]");
    if (label) label.textContent = isPrivate ? "Privada — só você vê" : "Tornar privada";
    const icon = btn.querySelector(".col-private-btn__icon");
    if (icon) icon.textContent = isPrivate ? "🔒" : "🔓";
  };
  setState(!!collection.is_private);
  btn.addEventListener("click", async () => {
    const wasPrivate = btn.classList.contains("is-private");
    btn.disabled = true;
    setState(!wasPrivate);
    try {
      const r = await apiFetch(`/collections/${encodeURIComponent(colId)}`, {
        method: "PATCH",
        body: JSON.stringify({ is_private: !wasPrivate }),
      });
      if (!r.ok) throw new Error(await r.text());
      // Toggle the badge next to the title
      let badge = document.querySelector('[data-testid="collection-private-badge"]');
      if (!wasPrivate) {
        if (!badge) {
          badge = document.createElement("span");
          badge.className = "col-private-badge";
          badge.setAttribute("data-testid", "collection-private-badge");
          badge.title = "Coleção privada — só você vê";
          badge.innerHTML = `<span aria-hidden="true">🔒</span> Privada`;
          document.getElementById("col-name").appendChild(badge);
        }
      } else if (badge) {
        badge.remove();
      }
      // If it just went private, un-pin visually as well (server also un-pins)
      if (!wasPrivate) {
        const pinBtn = document.getElementById("col-pin-btn");
        if (pinBtn && pinBtn.classList.contains("is-pinned")) {
          pinBtn.classList.remove("is-pinned");
          pinBtn.setAttribute("aria-pressed", "false");
          const label = pinBtn.querySelector("[data-pin-label]");
          if (label) label.textContent = "Fixar como destaque";
        }
      }
    } catch (e) {
      setState(wasPrivate);
      console.warn("private toggle failed", e);
    } finally {
      btn.disabled = false;
    }
  });
}

async function wirePinButton(colId, collection, owner) {
  const btn = document.getElementById("col-pin-btn");
  if (!btn) return;
  await new Promise((resolve) => { const un = onAuthReady((u) => { un(); resolve(u); }); });
  const me = auth.currentUser;
  if (!me || !owner || me.uid !== owner.uid) { btn.hidden = true; return; }
  // Only curators benefit from a "featured" pin (it's what shows in the
  // Curators page card). Show the button anyway for owners so they can pin
  // ahead of being promoted to curator.
  btn.hidden = false;
  const setState = (pinned) => {
    btn.setAttribute("aria-pressed", pinned ? "true" : "false");
    btn.classList.toggle("is-pinned", pinned);
    const label = btn.querySelector("[data-pin-label]");
    if (label) label.textContent = pinned ? "Fixada como destaque" : "Fixar como destaque";
  };
  setState(!!collection.pinned_as_featured);
  btn.addEventListener("click", async () => {
    const wasPinned = btn.classList.contains("is-pinned");
    btn.disabled = true;
    setState(!wasPinned);
    try {
      const r = await apiFetch(`/collections/${encodeURIComponent(colId)}/pin`, {
        method: wasPinned ? "DELETE" : "POST",
      });
      if (!r.ok) throw new Error(await r.text());
    } catch (e) {
      setState(wasPinned);
      console.warn("pin toggle failed", e);
    } finally {
      btn.disabled = false;
    }
  });
}

async function loadFollowersStrip(colId) {
  const strip = document.getElementById("col-followers");
  const avatars = document.getElementById("col-followers-avatars");
  const more = document.getElementById("col-followers-more");
  if (!strip || !avatars) return;
  try {
    const r = await fetch(`${API}/collections/${encodeURIComponent(colId)}/followers?limit=8`);
    if (!r.ok) return;
    const { results, follower_count } = await r.json();
    if (!results || results.length === 0) return;
    avatars.innerHTML = results.map((u) => {
      const img = u.image
        ? `<img src="${u.image.startsWith('/api/') ? u.image : proxied(u.image, { w: 72, q: 80 })}" alt="${(u.name || u.username || '?')}" onerror="this.remove()"/>`
        : `<span class="col-followers__initial">${(u.name || u.username || '?').trim().slice(0,1).toUpperCase()}</span>`;
      return `<a class="col-followers__avatar" href="profile.html?u=${encodeURIComponent(u.username)}" title="${(u.name || u.username)}" data-testid="collection-follower-${u.username}">${img}</a>`;
    }).join("");
    const extra = (follower_count || 0) - results.length;
    // Always set the href — even when hidden — so devs can inspect the DOM.
    more.href = `collection-followers.html?id=${encodeURIComponent(colId)}`;
    if (extra > 0) {
      more.hidden = false;
      more.textContent = `+${extra}`;
      more.setAttribute("aria-label", `Ver todos os ${follower_count} seguidores`);
    } else {
      more.hidden = true;
    }
    strip.hidden = false;
  } catch (e) {
    console.warn("followers strip failed", e);
  }
}

async function wireFollowButton(colId) {
  // Wait for Firebase auth to resolve the persisted session so we don't
  // flash "anon" UI to logged-in users.
  await new Promise((resolve) => { const un = onAuthReady((u) => { un(); resolve(u); }); });

  const btn = document.getElementById("col-follow-btn");
  const label = btn.querySelector("[data-follow-label]");
  const countEl = btn.querySelector("[data-testid='collection-follower-count']");
  try {
    const r = await apiFetch(`/collections/${encodeURIComponent(colId)}/follow/status`);
    if (!r.ok) throw new Error("status fetch failed");
    const st = await r.json();
    if (st.follower_count > 0) {
      countEl.textContent = st.follower_count;
      countEl.hidden = false;
    }
    // Owners see nothing (they can already manage the collection).
    if (st.self) return;
    btn.hidden = false;

    // Anon users: keep the button but redirect to login on click.
    if (!auth.currentUser) {
      label.textContent = "Seguir coleção";
      btn.addEventListener("click", () => {
        const next = encodeURIComponent(window.location.pathname + window.location.search);
        window.location.href = `login.html?next=${next}`;
      });
      return;
    }

    setFollowState(btn, label, !!st.following);
    btn.addEventListener("click", async () => {
      const following = btn.getAttribute("aria-pressed") === "true";
      btn.disabled = true;
      setFollowState(btn, label, !following);
      try {
        const method = following ? "DELETE" : "POST";
        const resp = await apiFetch(`/collections/${encodeURIComponent(colId)}/follow`, { method });
        if (!resp.ok) throw new Error(await resp.text());
        const data = await resp.json();
        countEl.textContent = data.follower_count || 0;
        countEl.hidden = !data.follower_count;
        // Refresh social-proof strip
        loadFollowersStrip(colId);
      } catch {
        setFollowState(btn, label, following);
      } finally {
        btn.disabled = false;
      }
    });
  } catch (e) {
    console.warn("follow status failed", e);
  }
}

function setFollowState(btn, label, following) {
  btn.classList.toggle("is-following", following);
  btn.setAttribute("aria-pressed", following ? "true" : "false");
  label.textContent = following ? "Seguindo" : "Seguir coleção";
}

function showNotFound() {
  document.getElementById("col-loading").hidden = true;
  document.getElementById("col-notfound").hidden = false;
}

render();
