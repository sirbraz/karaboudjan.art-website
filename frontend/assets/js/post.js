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
    });

    await renderFollowAndFav(p);
  } catch {
    showNotFound();
  }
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
