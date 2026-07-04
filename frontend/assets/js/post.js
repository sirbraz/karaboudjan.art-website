/*
 * post.js — Full render of a single publication or recommendation
 * via /api/posts/{id}. Includes share-to-clipboard button.
 */
import { API, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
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
  } catch {
    showNotFound();
  }
}

function showNotFound() {
  document.getElementById("loading").hidden = true;
  document.getElementById("notfound").hidden = false;
}

render();
