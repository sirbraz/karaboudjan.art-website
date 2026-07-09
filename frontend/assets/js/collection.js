/*
 * collection.js — Public collection page. Renders a 2×2 cover from the
 * first four post authors + a network-feed grid of every post.
 */
import { API, apiFetch, auth, onAuthReady, VERIFIED_SVG, CURATOR_SVG, SHARE_SVG, BOOKMARK_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { stripHtml } from "./home-common.js";
import { confirmDialog, alertDialog } from "./ui-modal.js";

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

function _absoluteCover(url) {
  if (!url) return "";
  if (url.startsWith("/api/")) {
    return `${API.replace(/\/api$/, '')}${url}`;
  }
  return url;
}

function renderCover(collection, posts) {
  const cover = document.getElementById("col-cover");
  cover.className = "collection-view__cover";  // reset

  // Custom cover (uploaded image) takes precedence
  if (collection && collection.cover_image) {
    cover.classList.add("collection-cover--custom");
    cover.innerHTML = `<img class="collection-cover__custom" src="${_absoluteCover(collection.cover_image)}" alt="" />`;
    return;
  }

  const cells = posts.slice(0, 4);
  if (cells.length === 0) {
    cover.classList.add("collection-cover--empty");
    cover.innerHTML = "";
    return;
  }
  cover.classList.add(`collection-cover--n${cells.length}`);
  cover.innerHTML = cells.map((p) => {
    // Prefer the article's own cover — that's the visual identity of the
    // item. Only fall back to the initial-letter tile if the article has
    // no cover. (Never leak the author avatar as the tile background —
    // that misleads users into thinking the cover IS the author.)
    const cov = p.cover_image || p.book_cover || "";
    if (cov) {
      const bg = cov.startsWith("/api/") ? cov : proxied(cov, { w: 220, q: 80 });
      return `<div class="collection-cover__cell"><img src="${bg}" alt="" /></div>`;
    }
    const initial = (p.title || p.author_name || p.author_username || "?").trim().slice(0, 1).toUpperCase();
    const areaColor = p.area === "films" ? "#5B21B6"
                     : p.area === "series" ? "#065F46"
                     : p.area === "people" ? "#B45309"
                     : "#0088A9";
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

    renderCover(collection, posts);

    // Owner controls (share/follow/pin/private) — wire BEFORE early-return
    // so an empty collection still shows the owner toggles.
    //
    // The Share button copies the /api/.../share URL (not the raw
    // /pages/collection.html URL). That share URL renders OG meta tags
    // server-side, so pasting it into WhatsApp/Twitter/Slack shows a rich
    // preview with the collection cover + name + item count. Real humans
    // clicking the link are transparently meta-refreshed to the actual
    // collection page.
    // Share — abre modal com preview OG + WhatsApp/X/copy/download.
    // O endpoint `/api/collections/{id}/share` retorna HTML com meta tags
    // OG que crawlers (WhatsApp/Twitter/Slack) parseiam para mostrar um
    // preview rico com mosaico de capas. Humanos são meta-refreshed
    // pra `/pages/collection.html?id=<id>`. Ver `collection_og.py`.
    document.getElementById("col-share-btn").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const origin = window.location.origin.replace(/\/$/, "");
      const shareUrl = `${origin}/api/collections/${encodeURIComponent(id)}/share`;
      const imgUrl   = `${origin}/api/collections/${encodeURIComponent(id)}/og.png?t=${Date.now()}`;
      const colName = collection.name || "Coleção";
      const ownerName = (owner && (owner.name || owner.display_name)) || "um curador";
      const message = `"${colName}" — coleção de ${ownerName} no Karaboudjan.art:`;
      btn.disabled = true;
      try {
        const { openShareModal } = await import("./share-modal.js");
        openShareModal({
          title:       "Compartilhar coleção",
          subtitle:    colName,
          shareUrl,
          imgUrl,
          imgAlt:      `Coleção ${colName} — Karaboudjan.art`,
          imgFilename: `collection-${id}.png`,
          message,
          shareTitle:  `${colName} — Karaboudjan.art`,
          testidPrefix: "share-collection",
        });
      } finally {
        btn.disabled = false;
      }
    });
    wireFollowButton(id);
    loadFollowersStrip(id);
    wirePinButton(id, collection, owner);
    wirePrivateButton(id, collection, owner);
    wireCoverUploader(id, collection, owner, posts);
    wireEditButton(id, collection, owner);

    // Owner-only: item management toolbar (+ Adicionar item)
    await new Promise((res) => { const un = onAuthReady((u) => { un(); res(u); }); });
    const isOwner = auth.currentUser && owner && auth.currentUser.uid === owner.uid;

    // Post grid — reuse the network-post card style
    const grid = document.getElementById("col-posts");

    // Add-item toolbar (owner only)
    if (isOwner) {
      const toolbar = document.createElement("div");
      toolbar.className = "col-owner-toolbar";
      toolbar.dataset.testid = "collection-owner-toolbar";
      toolbar.innerHTML = `
        <span class="col-owner-toolbar__label">Gerenciar itens</span>
        <button type="button" class="col-owner-toolbar__btn" id="col-add-item-btn" data-testid="collection-add-item-btn">
          <span aria-hidden="true">＋</span> Adicionar item
        </button>
      `;
      grid.parentNode.insertBefore(toolbar, grid);
      toolbar.querySelector("#col-add-item-btn")
        .addEventListener("click", () => openAddItemModal(id, collection));
    }

    if (!posts.length) {
      grid.innerHTML = `<div class="post-loading" data-testid="collection-empty">Coleção ainda vazia.${isOwner ? " Clique em Adicionar item para começar." : ""}</div>`;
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
      const removeBtn = isOwner
        ? `<button type="button" class="col-item-remove" data-post="${p.id}" data-testid="col-item-remove-${p.id}" aria-label="Remover da coleção" title="Remover da coleção">×</button>`
        : "";
      return `
        <article class="network-post network-post--clickable ${isOwner ? 'network-post--owner' : ''}" data-testid="collection-post-${p.id}">
          ${removeBtn}
          <header class="network-post__meta">
            <a class="network-post__author" href="profile.html?u=${encodeURIComponent(p.author_username || '')}">
              ${av}
              <span class="network-post__name">${esc(p.author_name || p.author_username)}${badge}</span>
            </a>
            <span class="network-post__area">${AREA_LABEL[p.area] || p.area}</span>
            <span class="network-post__kind${p.kind === "recommendation" ? " network-post__kind--recommendation" : ""}" data-testid="col-kind-${p.id}">${p.kind === "recommendation" ? "Recomendações" : kindLabel}</span>
            <time class="network-post__time">${fmtDate(p.created_at)}</time>
          </header>
          <a class="network-post__title-link" href="post.html?id=${encodeURIComponent(p.id)}" aria-label="Ler ${esc(p.title)}">
            <h3 class="network-post__title">${esc(p.title)}</h3>
          </a>
          <p class="network-post__body">${esc(preview)}${previewTail}</p>
          <div class="network-post__stats">
            <span class="stat" aria-label="salvos"><span class="stat__icon" aria-hidden="true">${BOOKMARK_SVG}</span> ${p.favorite_count || 0}</span>
            <span class="stat" aria-label="comentários"><span class="stat__icon" aria-hidden="true">💬</span> ${p.comment_count || 0}</span>
            <span class="stat" aria-label="compartilhamentos"><span class="stat__icon" aria-hidden="true">${SHARE_SVG}</span> ${p.share_count || 0}</span>
          </div>
        </article>`;
    }).join("");

    // Wire remove buttons
    if (isOwner) {
      grid.querySelectorAll(".col-item-remove").forEach((btn) => {
        btn.addEventListener("click", async (e) => {
          e.stopPropagation();
          e.preventDefault();
          const pid = btn.dataset.post;
          const ok = await confirmDialog({
            title: "Remover da coleção?",
            message: "O item some desta coleção mas continua na plataforma.",
            confirmLabel: "Remover",
            cancelLabel: "Cancelar",
            danger: true,
          });
          if (!ok) return;
          btn.disabled = true;
          const r = await apiFetch(`/collections/${encodeURIComponent(id)}/items/${encodeURIComponent(pid)}`, { method: "DELETE" });
          if (r.ok) {
            btn.closest("article.network-post").remove();
            // Update the post count
            const countEl = document.getElementById("col-count");
            if (countEl) countEl.textContent = Math.max(0, parseInt(countEl.textContent, 10) - 1);
          } else {
            btn.disabled = false;
          }
        });
      });
    }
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
    if (label) label.textContent = isPrivate ? "Privada" : "Tornar privada";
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

// ---------------------------------------------------------------------------
// Owner-only: modal to add items to the collection. Lists the user's
// favorited posts as the fastest source of pickable items, plus a search
// box that queries public posts.
// ---------------------------------------------------------------------------
async function openAddItemModal(colId, collection) {
  document.querySelectorAll(".col-add-item-modal").forEach((m) => m.remove());
  const modal = document.createElement("div");
  modal.className = "col-add-item-modal";
  modal.dataset.testid = "collection-add-item-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal._changed = false;  // set to true when the user adds any item
  modal.innerHTML = `
    <div class="col-add-item-modal__backdrop" data-close></div>
    <div class="col-add-item-modal__panel">
      <button type="button" class="col-add-item-modal__close" data-close aria-label="Fechar">×</button>
      <h3>Adicionar itens</h3>
      <p class="col-add-item-modal__hint">Busque por qualquer post público da plataforma. Já adicionados aparecem marcados.</p>
      <div class="col-add-item-modal__filters">
        <input type="search" id="col-add-item-search" class="input" placeholder="Buscar por título…" data-testid="collection-add-item-search" />
        <div class="col-add-item-modal__scope" role="tablist">
          <button type="button" class="col-add-item-scope-btn is-active" data-scope="all" data-testid="col-add-scope-all">Todos</button>
          <button type="button" class="col-add-item-scope-btn" data-scope="mine" data-testid="col-add-scope-mine">Meus salvos</button>
        </div>
      </div>
      <div class="col-add-item-list" id="col-add-item-list" data-testid="collection-add-item-list">
        <div class="col-add-item-loading">Carregando…</div>
      </div>
      <div class="col-add-item-modal__actions">
        <button type="button" class="col-edit-modal__btn col-edit-modal__btn--secondary" data-close data-testid="collection-add-item-close">Fechar</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  const close = () => {
    // If the user added any item, hard-reload so the grid + count reflect
    // the fresh state (simpler than rebuilding the grid in place).
    const shouldReload = modal._changed;
    modal.remove();
    if (shouldReload) window.location.reload();
  };
  modal.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));

  // State: current scope + cached data per scope
  let scope = "all";
  const cache = { all: null, mine: null };
  const listEl = modal.querySelector("#col-add-item-list");
  const inColSet = new Set((collection.items || []).map((it) => it.post_id));

  async function loadScope(s) {
    if (cache[s]) return cache[s];
    listEl.innerHTML = `<div class="col-add-item-loading">Carregando…</div>`;
    try {
      // "all"  → GET /posts (public, non-archived, sorted DESC by created_at)
      // "mine" → GET /favorites/me (posts the user has personally saved)
      const url = s === "mine" ? "/favorites/me?limit=100" : "/posts?limit=100";
      const r = await apiFetch(url);
      const data = r.ok ? await r.json() : { results: [] };
      cache[s] = data.results || [];
    } catch {
      cache[s] = [];
    }
    return cache[s];
  }

  function renderList(filter = "") {
    const items = cache[scope] || [];
    const q = filter.trim().toLowerCase();
    const filtered = q
      ? items.filter((p) =>
          (p.title || "").toLowerCase().includes(q) ||
          (p.author_username || "").toLowerCase().includes(q))
      : items;
    if (!filtered.length) {
      const emptyMsg = q
        ? "Nenhum post corresponde à busca."
        : (scope === "mine"
            ? "Você ainda não salvou nenhum item."
            : "Nenhum post público encontrado.");
      listEl.innerHTML = `<div class="col-add-item-empty">${esc(emptyMsg)}</div>`;
      return;
    }
    listEl.innerHTML = filtered.map((p) => {
      const inCol = inColSet.has(p.id);
      return `
        <div class="col-add-item-row ${inCol ? 'is-in' : ''}" data-post="${p.id}" data-testid="col-add-row-${p.id}">
          <div class="col-add-item-row__meta">
            <strong>${esc(p.title || "(sem título)")}</strong>
            <span>@${esc(p.author_username || "")} · ${AREA_LABEL[p.area] || p.area}</span>
          </div>
          <button type="button" class="col-add-item-row__btn" data-post="${p.id}"
                  ${inCol ? 'disabled' : ''}
                  data-testid="col-add-item-btn-${p.id}">
            ${inCol ? "✓ Já na coleção" : "＋ Adicionar"}
          </button>
        </div>`;
    }).join("");
    listEl.querySelectorAll(".col-add-item-row__btn:not([disabled])").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pid = btn.dataset.post;
        btn.disabled = true;
        btn.textContent = "Adicionando…";
        try {
          const r = await apiFetch(`/collections/${encodeURIComponent(colId)}/items`, {
            method: "POST",
            body: JSON.stringify({ post_id: pid }),
          });
          if (!r.ok) {
            btn.disabled = false;
            btn.textContent = "＋ Adicionar";
            return;
          }
          inColSet.add(pid);
          btn.textContent = "✓ Adicionado";
          btn.classList.add("is-just-added");
          btn.closest(".col-add-item-row").classList.add("is-in");
          modal._changed = true;
        } catch {
          btn.disabled = false;
          btn.textContent = "＋ Adicionar";
        }
      });
    });
  }

  // Boot: default scope is "all" (public posts) — user asked to allow
  // adding items from other users' public posts.
  await loadScope("all");
  renderList();

  const search = modal.querySelector("#col-add-item-search");
  search.addEventListener("input", (e) => renderList(e.target.value));

  // Scope toggle: "Todos" vs "Meus salvos"
  modal.querySelectorAll(".col-add-item-scope-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const newScope = btn.dataset.scope;
      if (newScope === scope) return;
      scope = newScope;
      modal.querySelectorAll(".col-add-item-scope-btn").forEach((b) =>
        b.classList.toggle("is-active", b.dataset.scope === scope)
      );
      await loadScope(scope);
      renderList(search.value);
    });
  });
}

// ---------------------------------------------------------------------------
// Owner-only: custom cover uploader.
// ---------------------------------------------------------------------------
async function wireCoverUploader(colId, collection, owner, posts) {
  const wrap = document.getElementById("col-cover-edit");
  if (!wrap) return;
  await new Promise((resolve) => { const un = onAuthReady((u) => { un(); resolve(u); }); });
  const me = auth.currentUser;
  if (!me || !owner || me.uid !== owner.uid) { wrap.hidden = true; return; }
  wrap.hidden = false;

  const fileInput   = document.getElementById("col-cover-file");
  const clearBtn    = document.getElementById("col-cover-clear");
  const reorderBtn  = document.getElementById("col-cover-reorder");
  const hintEl      = document.getElementById("col-cover-hint");

  const updateClearVisibility = () => {
    clearBtn.hidden = !collection.cover_image;
    // "Reordenar mosaico" só faz sentido quando o mosaico é usado (sem capa
    // custom) e há pelo menos 2 posts para trocar de ordem.
    reorderBtn.hidden = !!collection.cover_image || (posts?.length || 0) < 2;
  };
  updateClearVisibility();

  reorderBtn.addEventListener("click", () => {
    openCoverReorderModal(colId, collection, posts, () => renderCover(collection, posts));
  });

  fileInput.addEventListener("change", async () => {
    const f = fileInput.files && fileInput.files[0];
    if (!f) return;
    if (!f.type.startsWith("image/")) {
      hintEl.textContent = "Arquivo precisa ser imagem.";
      return;
    }
    if (f.size > 8 * 1024 * 1024) {
      hintEl.textContent = "Máximo 8 MB.";
      return;
    }
    // Open crop modal so the user can frame the cover before upload. The
    // collection cover renders as a 220x220 square, so we lock aspect 1:1
    // and target 1200x1200 to keep it sharp on retina.
    const { openCropModal } = await import("./crop-lib.js");
    hintEl.textContent = "Ajuste o recorte…";
    let uploadBlob;
    try {
      uploadBlob = await openCropModal(f, {
        aspectRatio: 1,
        targetWidth:  1200,
        targetHeight: 1200,
        title: "Recorte a capa da coleção",
        hint:  "Ajuste o quadro. A capa aparece em formato quadrado nas listagens.",
        confirmLabel: "Salvar capa",
      });
    } catch {
      uploadBlob = f;
    }
    if (!uploadBlob) {
      hintEl.textContent = "";
      fileInput.value = "";
      return;
    }
    hintEl.textContent = "Enviando…";
    try {
      const fd = new FormData();
      // The backend accepts any image; give a name so multipart parses fine.
      const name = uploadBlob instanceof Blob && !(uploadBlob instanceof File)
        ? "collection-cover.jpg" : (uploadBlob.name || "collection-cover.jpg");
      fd.append("file", uploadBlob, name);
      const rUp = await apiFetch("/collections/covers/upload", { method: "POST", body: fd });
      if (!rUp.ok) {
        hintEl.textContent = `Erro upload (${rUp.status}).`;
        return;
      }
      const { cover_image } = await rUp.json();
      const rPatch = await apiFetch(`/collections/${encodeURIComponent(colId)}`, {
        method: "PATCH",
        body: JSON.stringify({ cover_image }),
      });
      if (!rPatch.ok) {
        hintEl.textContent = "Não foi possível salvar a capa.";
        return;
      }
      collection.cover_image = cover_image;
      renderCover(collection, posts);
      hintEl.textContent = "Capa atualizada.";
      updateClearVisibility();
    } catch (e) {
      hintEl.textContent = `Erro: ${e.message}`;
    } finally {
      fileInput.value = "";
      setTimeout(() => { hintEl.textContent = ""; }, 3000);
    }
  });

  clearBtn.addEventListener("click", async () => {
    const ok = await confirmDialog({
      title: "Remover capa personalizada?",
      message: "A coleção voltará a exibir um mosaico das capas dos itens.",
      confirmLabel: "Remover",
      cancelLabel: "Cancelar",
      danger: true,
    });
    if (!ok) return;
    hintEl.textContent = "Removendo…";
    try {
      const r = await apiFetch(`/collections/${encodeURIComponent(colId)}`, {
        method: "PATCH",
        body: JSON.stringify({ cover_image: "" }),
      });
      if (!r.ok) { hintEl.textContent = "Erro ao remover."; return; }
      collection.cover_image = null;
      renderCover(collection, posts);
      hintEl.textContent = "Capa removida.";
      updateClearVisibility();
    } finally {
      setTimeout(() => { hintEl.textContent = ""; }, 3000);
    }
  });
}

// ---------------------------------------------------------------------------
// Owner-only: drag-and-drop reorder of the mosaic tiles. The first 4 items
// of the collection form the fallback cover — this modal lets the curator
// pick which posts appear (and in which corner) without having to reorder
// the whole collection by hand.
// ---------------------------------------------------------------------------
function openCoverReorderModal(colId, collection, posts, onSaved) {
  document.querySelectorAll(".col-reorder-modal").forEach((m) => m.remove());

  // Trabalhamos com todos os posts (reordenar move os itens da coleção
  // inteira). Se houver muitos, mostramos até 24 na grade para caber sem
  // scroll excessivo, mas o reorder aplica a lista COMPLETA — leftovers
  // ficam preservados pelo backend.
  const draggable = posts.slice(0, 24);
  const order = draggable.map((p) => p.id);

  const modal = document.createElement("div");
  modal.className = "col-reorder-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.dataset.testid = "collection-reorder-modal";
  modal.innerHTML = `
    <div class="col-reorder-modal__backdrop" data-close></div>
    <div class="col-reorder-modal__panel">
      <button type="button" class="col-reorder-modal__close" data-close aria-label="Fechar">×</button>
      <h3>Reordenar mosaico da capa</h3>
      <p class="col-reorder-modal__hint">
        Arraste para reordenar. Os <strong>4 primeiros</strong> aparecem no mosaico da capa.
      </p>
      <div class="col-reorder-grid" id="col-reorder-grid" data-testid="collection-reorder-grid"></div>
      <span class="auth-error" id="col-reorder-err" data-testid="collection-reorder-err"></span>
      <div class="col-reorder-modal__actions">
        <button type="button" class="col-edit-modal__btn col-edit-modal__btn--secondary" data-close data-testid="collection-reorder-cancel">Cancelar</button>
        <button type="button" class="col-edit-modal__btn col-edit-modal__btn--primary" id="col-reorder-save" data-testid="collection-reorder-save">Salvar ordem</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  const close = () => modal.remove();
  modal.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
  document.addEventListener("keydown", function onEsc(e) {
    if (e.key === "Escape") { close(); document.removeEventListener("keydown", onEsc); }
  });

  const grid = modal.querySelector("#col-reorder-grid");

  function renderTiles() {
    grid.innerHTML = order.map((pid, i) => {
      const p = draggable.find((x) => x.id === pid);
      if (!p) return "";
      const cov = p.cover_image || p.book_cover || "";
      const bg = cov
        ? `<img src="${cov.startsWith('/api/') ? cov : proxied(cov, { w: 160, q: 75 })}" alt="" onerror="this.remove()" />`
        : `<span class="col-reorder-tile__initial">${(p.title || p.author_name || '?').trim().slice(0,1).toUpperCase()}</span>`;
      const badge = i < 4
        ? `<span class="col-reorder-tile__badge">${i + 1}</span>`
        : `<span class="col-reorder-tile__badge col-reorder-tile__badge--off">${i + 1}</span>`;
      return `
        <div class="col-reorder-tile ${i < 4 ? 'col-reorder-tile--onCover' : ''}"
             draggable="true"
             data-pid="${p.id}"
             data-testid="col-reorder-tile-${p.id}">
          ${badge}
          <div class="col-reorder-tile__thumb">${bg}</div>
          <div class="col-reorder-tile__title">${esc((p.title || '').slice(0, 42))}</div>
        </div>`;
    }).join("");
    wireDrag();
  }

  let draggedPid = null;
  function wireDrag() {
    grid.querySelectorAll(".col-reorder-tile").forEach((tile) => {
      tile.addEventListener("dragstart", (e) => {
        draggedPid = tile.dataset.pid;
        tile.classList.add("is-dragging");
        try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", draggedPid); } catch { /* noop */ }
      });
      tile.addEventListener("dragend", () => {
        tile.classList.remove("is-dragging");
        grid.querySelectorAll(".col-reorder-tile").forEach((t) => t.classList.remove("is-drop-target"));
        draggedPid = null;
      });
      tile.addEventListener("dragover", (e) => {
        e.preventDefault();
        if (!draggedPid || tile.dataset.pid === draggedPid) return;
        tile.classList.add("is-drop-target");
      });
      tile.addEventListener("dragleave", () => tile.classList.remove("is-drop-target"));
      tile.addEventListener("drop", (e) => {
        e.preventDefault();
        tile.classList.remove("is-drop-target");
        const targetPid = tile.dataset.pid;
        if (!draggedPid || targetPid === draggedPid) return;
        const from = order.indexOf(draggedPid);
        const to = order.indexOf(targetPid);
        if (from < 0 || to < 0) return;
        order.splice(from, 1);
        order.splice(to, 0, draggedPid);
        renderTiles();
      });
    });
  }

  renderTiles();

  modal.querySelector("#col-reorder-save").addEventListener("click", async () => {
    const err = modal.querySelector("#col-reorder-err");
    const saveBtn = modal.querySelector("#col-reorder-save");
    err.textContent = "";
    saveBtn.disabled = true;
    saveBtn.textContent = "Salvando…";
    try {
      const r = await apiFetch(`/collections/${encodeURIComponent(colId)}/reorder`, {
        method: "POST",
        body: JSON.stringify({ post_ids: order }),
      });
      if (!r.ok) {
        err.textContent = `Erro: ${(await r.text()) || r.status}`;
        saveBtn.disabled = false;
        saveBtn.textContent = "Salvar ordem";
        return;
      }
      // Reflete a nova ordem na cópia local dos posts para o render imediato.
      const byId = new Map(posts.map((p) => [p.id, p]));
      const reordered = [];
      for (const pid of order) {
        if (byId.has(pid)) { reordered.push(byId.get(pid)); byId.delete(pid); }
      }
      // Anexa quaisquer posts não incluídos no reorder (ex: além dos 24 mostrados)
      byId.forEach((p) => reordered.push(p));
      posts.length = 0;
      reordered.forEach((p) => posts.push(p));
      if (typeof onSaved === "function") onSaved();
      close();
      await alertDialog({
        title: "Mosaico atualizado",
        message: "A nova ordem foi salva. Os 4 primeiros aparecem na capa.",
      });
    } catch (e) {
      err.textContent = `Erro: ${e.message}`;
      saveBtn.disabled = false;
      saveBtn.textContent = "Salvar ordem";
    }
  });
}

// ---------------------------------------------------------------------------
// Owner-only: inline editor for name / description / area.
// ---------------------------------------------------------------------------
async function wireEditButton(colId, collection, owner) {
  const btn = document.getElementById("col-edit-btn");
  if (!btn) return;
  await new Promise((resolve) => { const un = onAuthReady((u) => { un(); resolve(u); }); });
  const me = auth.currentUser;
  if (!me || !owner || me.uid !== owner.uid) { btn.hidden = true; return; }
  btn.hidden = false;
  btn.addEventListener("click", () => openEditCollectionModal(colId, collection));
}

function openEditCollectionModal(colId, collection) {
  document.querySelectorAll(".col-edit-modal").forEach((m) => m.remove());
  const modal = document.createElement("div");
  modal.className = "col-edit-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.dataset.testid = "collection-edit-modal";

  const currentArea = collection.dominant_area || "";
  const AREAS = ["books", "films", "series", "people"];
  const areaOptionsHtml = [`<option value="">Sem área</option>`].concat(
    AREAS.map((a) => `<option value="${a}" ${currentArea === a ? "selected" : ""}>${AREA_LABEL[a]}</option>`)
  ).join("");

  modal.innerHTML = `
    <div class="col-edit-modal__backdrop" data-close></div>
    <div class="col-edit-modal__panel">
      <button type="button" class="col-edit-modal__close" data-close aria-label="Fechar">×</button>
      <h3>Editar coleção</h3>
      <div class="col-edit-modal__row">
        <label for="col-edit-name">Nome</label>
        <input type="text" id="col-edit-name" class="input" maxlength="80" value="${esc(collection.name || "")}" data-testid="collection-edit-name" />
      </div>
      <div class="col-edit-modal__row">
        <label for="col-edit-desc">Descrição</label>
        <textarea id="col-edit-desc" class="input" maxlength="280" rows="3" data-testid="collection-edit-desc">${esc(collection.description || "")}</textarea>
      </div>
      <div class="col-edit-modal__row">
        <label for="col-edit-area">Área</label>
        <select id="col-edit-area" class="input" data-testid="collection-edit-area">${areaOptionsHtml}</select>
        <span class="col-edit-modal__hint">A área define onde a coleção aparece nas listagens.</span>
      </div>
      <span class="auth-error" id="col-edit-err" data-testid="collection-edit-err"></span>
      <div class="col-edit-modal__actions">
        <button type="button" class="col-edit-modal__btn col-edit-modal__btn--danger" id="col-edit-delete" data-testid="collection-edit-delete">Excluir coleção</button>
        <button type="button" class="col-edit-modal__btn col-edit-modal__btn--secondary" data-close data-testid="collection-edit-cancel">Cancelar</button>
        <button type="button" class="col-edit-modal__btn col-edit-modal__btn--primary" id="col-edit-save" data-testid="collection-edit-save">Salvar alterações</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const close = () => modal.remove();
  modal.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
  document.addEventListener("keydown", function onEsc(e) {
    if (e.key === "Escape") { close(); document.removeEventListener("keydown", onEsc); }
  });

  modal.querySelector("#col-edit-save").addEventListener("click", async () => {
    const err = modal.querySelector("#col-edit-err");
    err.textContent = "";
    const name = modal.querySelector("#col-edit-name").value.trim();
    const description = modal.querySelector("#col-edit-desc").value.trim();
    const areaSel = modal.querySelector("#col-edit-area").value || "";
    if (!name) { err.textContent = "Nome não pode ficar vazio."; return; }

    const payload = {};
    if (name !== (collection.name || "")) payload.name = name;
    if (description !== (collection.description || "")) payload.description = description;
    if (areaSel !== (collection.dominant_area || "")) {
      // Warn when changing area — existing items may become "off-topic"
      const proceed = await confirmDialog({
        title: "Trocar a área da coleção?",
        message:
          "Ao mudar a área, os itens atuais podem deixar de fazer sentido nesta coleção. " +
          "Recomendamos criar uma nova coleção para a nova área e manter esta como está. " +
          "Continuar mesmo assim?",
        confirmLabel: "Trocar área",
        cancelLabel: "Manter área atual",
        danger: true,
      });
      if (!proceed) return;
      payload.dominant_area = areaSel || null;
    }
    if (!Object.keys(payload).length) { close(); return; }

    try {
      const r = await apiFetch(`/collections/${encodeURIComponent(colId)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      if (!r.ok) {
        err.textContent = `Erro: ${(await r.text()) || r.status}`;
        return;
      }
      const updated = await r.json();
      // Reflect updates in the DOM without reloading
      Object.assign(collection, updated);
      document.title = `${collection.name} — Karaboudjan.art`;
      const nameEl = document.getElementById("col-name");
      // Preserve the private badge (if any) while replacing text
      const badge = nameEl.querySelector('[data-testid="collection-private-badge"]');
      nameEl.textContent = collection.name || "";
      if (badge) nameEl.appendChild(badge);
      document.getElementById("col-desc").textContent = collection.description || "";
      close();
      await alertDialog({
        title: "Coleção atualizada",
        message: "As alterações foram salvas com sucesso.",
      });
    } catch (e) {
      err.textContent = `Erro: ${e.message}`;
    }
  });

  modal.querySelector("#col-edit-delete").addEventListener("click", async () => {
    const proceed = await confirmDialog({
      title: "Excluir esta coleção?",
      message: `A coleção "${collection.name || ''}" e todos os itens dentro dela serão removidos. Você terá 10 segundos para desfazer.`,
      confirmLabel: "Excluir",
      cancelLabel: "Cancelar",
      danger: true,
    });
    if (!proceed) return;
    close();

    // Deferred hard-delete pattern (à la Gmail undo-send): the toast holds
    // the intention for 10s. If the user clicks "Desfazer" we simply cancel
    // — nothing was ever sent to the backend. If the timer expires we fire
    // the real DELETE and redirect to the user's collections listing.
    const { showUndoToast } = await import("./undo-toast.js");
    showUndoToast({
      message: "Coleção excluída",
      seconds: 10,
      onUndo: async () => { /* nothing was sent — just dismiss */ },
      onExpire: async () => {
        try {
          const r = await apiFetch(`/collections/${encodeURIComponent(colId)}`, { method: "DELETE" });
          if (!r.ok) return;
        } catch { return; }
        window.location.href = "/pages/favorites.html";
      },
    });
  });
}

render();
