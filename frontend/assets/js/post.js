/*
 * post.js — Full render of a single publication or recommendation
 * via /api/posts/{id}. Includes share-to-clipboard button.
 */
import { API, VERIFIED_SVG, CURATOR_SVG, auth, apiFetch } from "./auth-lib.js";
import { proxied } from "./proxied.js";

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries" };

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
function fmtDate(iso) {
  try { return new Date(iso).toLocaleString("pt-BR", { day: "numeric", month: "long", year: "numeric" }); }
  catch { return ""; }
}

async function render() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get("id");
  if (!id) { showNotFound(); return; }

  try {
    const r = await fetch(`${API}/posts/${encodeURIComponent(id)}`);
    if (!r.ok) { showNotFound(); return; }
    const p = await r.json();

    document.getElementById("loading").hidden = true;
    document.getElementById("post-view").hidden = false;

    // Author
    const authorHref = `profile.html?u=${encodeURIComponent(p.author_username || "")}`;
    document.getElementById("post-author").setAttribute("href", authorHref);
    const av = document.getElementById("post-avatar");
    if (p.author_image) {
      const src = p.author_image.startsWith("/api/") ? p.author_image : proxied(p.author_image, { w: 80, q: 82 });
      av.innerHTML = `<img src="${src}" alt="" onerror="this.remove()"/>`;
    } else {
      av.textContent = (p.author_name || p.author_username || "?").trim().slice(0,1).toUpperCase();
    }
    const badge = p.author_is_curator
      ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
      : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
    document.getElementById("post-author-name").innerHTML = `${esc(p.author_name || p.author_username)}${badge}`;

    document.getElementById("post-area").textContent = AREA_LABEL[p.area] || p.area;
    document.getElementById("post-kind").textContent = p.kind === "recommendation" ? "Recomendação" : "Publicação";
    document.getElementById("post-time").textContent = fmtDate(p.created_at);
    document.getElementById("post-title").textContent = p.title || "";

    // Body / blurb
    if (p.kind === "recommendation") {
      const blurb = document.getElementById("post-blurb");
      blurb.hidden = false;
      blurb.textContent = p.blurb || "";
    }
    document.getElementById("post-body").innerHTML = esc(p.body || "").replace(/\n/g, "<br/>");

    // Stats
    document.getElementById("post-fav-count").textContent = p.favorite_count || 0;
    document.getElementById("post-cmt-count").textContent = p.comment_count || 0;
    document.getElementById("post-shr-count").textContent = p.share_count || 0;

    // Share
    document.title = `${p.title} — Karaboudjan.art`;
    document.getElementById("post-share-btn").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const url = window.location.href;
      try { await navigator.clipboard.writeText(url); }
      catch { window.prompt("Copie o link:", url); }
      const span = btn.querySelector("span");
      const original = span.textContent;
      span.textContent = "Copiado!";
      btn.classList.add("is-copied");
      setTimeout(() => { span.textContent = original; btn.classList.remove("is-copied"); }, 1600);
      if (auth.currentUser) {
        try {
          const r = await apiFetch(`/posts/${encodeURIComponent(p.id)}/share`, { method: "POST" });
          if (r.ok) {
            const { share_count } = await r.json();
            document.getElementById("post-shr-count").textContent = share_count;
          }
        } catch { void 0; }
      }
    });

    await renderFollowAndFav(p);
    await renderComments(p);
  } catch {
    showNotFound();
  }
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

let currentPost = null;
let isAdmin = false;
let myUid = null;

function esc2(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
function fmtRel(iso) {
  try {
    const then = new Date(iso).getTime();
    const now = Date.now();
    const s = Math.max(1, Math.floor((now - then) / 1000));
    if (s < 60)   return `há ${s}s`;
    if (s < 3600) return `há ${Math.floor(s / 60)}min`;
    if (s < 86400) return `há ${Math.floor(s / 3600)}h`;
    if (s < 86400 * 7) return `há ${Math.floor(s / 86400)}d`;
    return new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "short" });
  } catch { return ""; }
}

async function renderComments(p) {
  currentPost = p;
  const feed = document.getElementById("comments-feed");
  const form = document.getElementById("comment-form");
  const cta  = document.getElementById("comment-cta");
  const errEl = document.getElementById("comment-err");
  const bodyEl = document.getElementById("comment-body");
  const rem = document.getElementById("comment-remaining");

  bodyEl.addEventListener("input", () => {
    rem.textContent = `${800 - bodyEl.value.length} caracteres`;
  });

  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (auth.currentUser) {
    myUid = auth.currentUser.uid;
    form.hidden = false;
    cta.hidden = true;
    try {
      const r = await apiFetch("/users/me");
      if (r.ok) isAdmin = !!(await r.json()).is_admin;
    } catch { void 0; }
  } else {
    form.hidden = true;
    cta.hidden = false;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.textContent = "";
    const body = bodyEl.value.trim();
    if (body.length < 2) { errEl.textContent = "Escreva algo (mín 2 caracteres)."; return; }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = "Publicando…";
    try {
      const r = await apiFetch(`/posts/${encodeURIComponent(p.id)}/comments`, {
        method: "POST", body: JSON.stringify({ body }),
      });
      if (!r.ok) throw new Error(await r.text());
      bodyEl.value = "";
      rem.textContent = "800 caracteres";
      await loadComments(p.id);
      // bump counter
      const el = document.getElementById("post-cmt-count");
      el.textContent = (parseInt(el.textContent, 10) || 0) + 1;
    } catch (e) {
      errEl.textContent = `Erro: ${e.message}`;
    } finally {
      btn.disabled = false; btn.textContent = "Publicar";
    }
  });

  await loadComments(p.id);
}

async function loadComments(postId) {
  const feed = document.getElementById("comments-feed");
  try {
    const r = await fetch(`${API}/posts/${encodeURIComponent(postId)}/comments?limit=200`);
    if (!r.ok) throw new Error("fail");
    const { results } = await r.json();
    if (!results.length) {
      feed.innerHTML = `<div class="comments__empty" data-testid="comments-empty">Seja o primeiro a comentar.</div>`;
      return;
    }
    // Group by parent
    const byParent = new Map();
    for (const c of results) {
      const key = c.parent_id || "root";
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(c);
    }
    const roots = byParent.get("root") || [];

    feed.innerHTML = roots.map((c) => renderComment(c, byParent, 0)).join("");
    wireCommentActions(postId);
  } catch {
    feed.innerHTML = `<div class="comments__empty">Não foi possível carregar os comentários.</div>`;
  }
}

function renderComment(c, byParent, depth) {
  const canDelete = myUid && (
    c.author_uid === myUid ||
    isAdmin ||
    (currentPost && currentPost.author_uid === myUid)
  );
  const av = c.author_image
    ? `<img class="wall-avatar" src="${c.author_image.startsWith('/api/') ? c.author_image : proxied(c.author_image,{w:80,q:80})}" alt="" onerror="this.remove()"/>`
    : `<span class="wall-avatar wall-avatar--initial">${(c.author_name || c.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
  const profileHref = `profile.html?u=${encodeURIComponent(c.author_username || "")}`;
  const replies = (byParent.get(c.id) || []).map((r) => renderComment(r, byParent, depth + 1)).join("");
  const replyBtn = myUid && depth < 2
    ? `<button class="wall-item__reply-btn" data-reply="${c.id}" data-testid="comment-reply-${c.id}">Responder</button>`
    : "";
  return `
    <article class="wall-item ${depth > 0 ? "wall-item--reply" : ""}" data-testid="comment-${c.id}">
      <a class="wall-item__avatar-link" href="${profileHref}">${av}</a>
      <div class="wall-item__body">
        <header class="wall-item__meta">
          <a class="wall-item__name" href="${profileHref}">${esc2(c.author_name || c.author_username)}</a>
          <span class="wall-item__handle">@${esc2(c.author_username || "")}</span>
          <span class="wall-item__dot">·</span>
          <time class="wall-item__time">${fmtRel(c.created_at)}</time>
          ${canDelete ? `<button class="wall-item__delete" data-cid="${c.id}" data-testid="comment-delete-${c.id}" aria-label="Apagar">×</button>` : ""}
        </header>
        <p class="wall-item__text">${esc2(c.body).replace(/\n/g, "<br/>")}</p>
        <div class="wall-item__reply-line">${replyBtn}</div>
        <div class="wall-item__reply-slot" data-slot="${c.id}"></div>
      </div>
    </article>
    ${replies}`;
}

function wireCommentActions(postId) {
  const feed = document.getElementById("comments-feed");
  feed.querySelectorAll(".wall-item__delete").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Apagar este comentário?")) return;
      const r = await apiFetch(`/comments/${btn.dataset.cid}`, { method: "DELETE" });
      if (r.ok) {
        await loadComments(postId);
        const el = document.getElementById("post-cmt-count");
        const cur = parseInt(el.textContent, 10) || 0;
        el.textContent = Math.max(0, cur - 1);
      }
    });
  });
  feed.querySelectorAll(".wall-item__reply-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const parentId = btn.dataset.reply;
      const slot = feed.querySelector(`[data-slot="${parentId}"]`);
      if (!slot || slot.dataset.open === "1") { if (slot) { slot.innerHTML = ""; slot.dataset.open = ""; } return; }
      slot.dataset.open = "1";
      slot.innerHTML = `
        <form class="wall-item__reply-form" data-testid="reply-form-${parentId}">
          <textarea maxlength="800" placeholder="Escreva uma resposta..." required data-testid="reply-body-${parentId}"></textarea>
          <div class="wall-item__reply-form-actions">
            <button type="button" class="secondary" data-cancel data-testid="reply-cancel-${parentId}">Cancelar</button>
            <button type="submit" data-testid="reply-submit-${parentId}">Responder</button>
          </div>
        </form>`;
      const form = slot.querySelector("form");
      const textarea = form.querySelector("textarea");
      form.querySelector("[data-cancel]").addEventListener("click", () => { slot.innerHTML = ""; slot.dataset.open = ""; });
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const body = textarea.value.trim();
        if (body.length < 2) return;
        const submitBtn = form.querySelector('button[type="submit"]');
        submitBtn.disabled = true; submitBtn.textContent = "Enviando…";
        try {
          const r = await apiFetch(`/posts/${encodeURIComponent(postId)}/comments`, {
            method: "POST", body: JSON.stringify({ body, parent_id: parentId }),
          });
          if (r.ok) {
            await loadComments(postId);
            const el = document.getElementById("post-cmt-count");
            el.textContent = (parseInt(el.textContent, 10) || 0) + 1;
          }
        } finally {
          submitBtn.disabled = false; submitBtn.textContent = "Responder";
        }
      });
      textarea.focus();
    });
  });
}

async function renderFollowAndFav(p) {
  // Wait for auth
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  const followBtn = document.getElementById("post-follow-btn");
  const favBtn    = document.getElementById("post-fav-btn");
  if (!auth.currentUser) {
    // Anonymous — show CTAs disabled or hidden entirely
    followBtn.hidden = true;
    favBtn.hidden = true;
    return;
  }
  // Follow button — only if not own post
  if (p.author_uid === auth.currentUser.uid) {
    followBtn.hidden = true;
  } else {
    followBtn.hidden = false;
    followBtn.textContent = "…";
    followBtn.disabled = true;
    try {
      const r = await apiFetch(`/follow/${encodeURIComponent(p.author_username)}/status`);
      if (r.ok) {
        const { following } = await r.json();
        setFollowState(followBtn, !!following);
      } else setFollowState(followBtn, false);
    } catch { setFollowState(followBtn, false); }
    followBtn.addEventListener("click", async () => {
      const was = followBtn.classList.contains("is-following");
      followBtn.disabled = true;
      setFollowState(followBtn, !was);
      try {
        const r = await apiFetch(`/follow/${encodeURIComponent(p.author_username)}`, {
          method: was ? "DELETE" : "POST",
        });
        if (!r.ok) throw new Error(await r.text());
      } catch { setFollowState(followBtn, was); }
      finally { followBtn.disabled = false; }
    });
  }

  // Favorite button
  favBtn.hidden = false;
  try {
    const r = await apiFetch(`/favorites/${encodeURIComponent(p.id)}/status`);
    if (r.ok) {
      const { favorited } = await r.json();
      setFavState(favBtn, !!favorited);
    }
  } catch { void 0; }
  favBtn.addEventListener("click", async () => {
    const was = favBtn.classList.contains("is-favorited");
    favBtn.disabled = true;
    setFavState(favBtn, !was);
    try {
      const r = await apiFetch(`/favorites/${encodeURIComponent(p.id)}`, {
        method: was ? "DELETE" : "POST",
      });
      if (!r.ok) throw new Error(await r.text());
      // update fav counter
      const el = document.getElementById("post-fav-count");
      const cur = parseInt(el.textContent, 10) || 0;
      el.textContent = Math.max(0, cur + (was ? -1 : 1));
    } catch { setFavState(favBtn, was); }
    finally { favBtn.disabled = false; }
  });
}

function setFollowState(btn, following) {
  btn.disabled = false;
  btn.classList.toggle("is-following", following);
  btn.textContent = following ? "Seguindo" : "Seguir autor";
}
function setFavState(btn, favorited) {
  btn.disabled = false;
  btn.classList.toggle("is-favorited", favorited);
  const span = btn.querySelector("span");
  if (span) span.textContent = favorited ? "Favorito" : "Favoritar";
}

function showNotFound() {
  document.getElementById("loading").hidden = true;
  document.getElementById("notfound").hidden = false;
}

render();
