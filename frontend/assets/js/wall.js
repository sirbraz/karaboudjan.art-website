/*
 * wall.js — Public message wall for the Contact page.
 */
import { auth, apiFetch, API } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { confirmDialog } from "./ui-modal.js";

const form   = document.getElementById("wall-form");
const cta    = document.getElementById("wall-cta");
const feed   = document.getElementById("wall-feed");
const topic  = document.getElementById("wall-topic");
const body   = document.getElementById("wall-body");
const errEl  = document.getElementById("wall-err");
const rem    = document.getElementById("wall-remaining");

let myUid = null;
let isAdmin = false;

body.addEventListener("input", () => {
  rem.textContent = `${500 - body.value.length} caracteres`;
});

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}

function fmtDate(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleString("pt-BR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  } catch { return ""; }
}

function renderItem(m) {
  const canDelete = myUid && (m.author_uid === myUid || isAdmin);
  const av = m.author_image
    ? `<img class="wall-avatar" src="${m.author_image.startsWith('/api/') ? m.author_image : proxied(m.author_image, {w:80,q:80})}" alt="" onerror="this.remove()"/>`
    : `<span class="wall-avatar wall-avatar--initial">${(m.author_name || m.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
  const profileHref = `profile.html?u=${encodeURIComponent(m.author_username || "")}`;
  return `
    <article class="wall-item" data-testid="wall-item-${m.id}">
      <a class="wall-item__avatar-link" href="${profileHref}">${av}</a>
      <div class="wall-item__body">
        <header class="wall-item__meta">
          <a class="wall-item__name" href="${profileHref}">${esc(m.author_name || m.author_username)}</a>
          <span class="wall-item__handle">@${esc(m.author_username || "")}</span>
          <span class="wall-item__dot">·</span>
          <time class="wall-item__time">${fmtDate(m.created_at)}</time>
          ${canDelete ? `<button class="wall-item__delete" data-id="${m.id}" data-testid="wall-delete-${m.id}" aria-label="Apagar recado">×</button>` : ""}
        </header>
        <h3 class="wall-item__topic">${esc(m.topic)}</h3>
        <p class="wall-item__text">${esc(m.body).replace(/\n/g, "<br/>")}</p>
      </div>
    </article>
  `;
}

async function loadFeed() {
  try {
    const r = await fetch(`${API}/wall/messages?limit=50`);
    if (!r.ok) throw new Error("load_failed");
    const data = await r.json();
    if (!data.results || !data.results.length) {
      feed.innerHTML = `<div class="wall__empty" data-testid="wall-empty">Ainda nenhum recado por aqui. Seja o primeiro.</div>`;
      return;
    }
    feed.innerHTML = data.results.map(renderItem).join("");
    // Wire delete buttons
    feed.querySelectorAll(".wall-item__delete").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ok = await confirmDialog({
          title: "Apagar recado",
          message: "Este recado será removido permanentemente da sua parede.",
          confirmLabel: "Apagar",
          cancelLabel: "Cancelar",
          danger: true,
        });
        if (!ok) return;
        const r = await apiFetch(`/wall/messages/${btn.dataset.id}`, { method: "DELETE" });
        if (r.ok) await loadFeed();
        else errEl.textContent = "Não foi possível apagar.";
      });
    });
  } catch {
    feed.innerHTML = `<div class="wall__empty">Não foi possível carregar os recados.</div>`;
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  errEl.textContent = "";
  const t = topic.value.trim();
  const b = body.value.trim();
  if (t.length < 2 || b.length < 4) {
    errEl.textContent = "Escreva um assunto (≥2) e uma mensagem (≥4 caracteres).";
    return;
  }
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true; btn.textContent = "Publicando…";
  try {
    const r = await apiFetch("/wall/messages", {
      method: "POST",
      body: JSON.stringify({ topic: t, body: b }),
    });
    if (!r.ok) {
      const txt = await r.text();
      throw new Error(txt || "publish_failed");
    }
    topic.value = ""; body.value = "";
    rem.textContent = "500 caracteres";
    await loadFeed();
  } catch (e) {
    errEl.textContent = `Erro ao publicar: ${e.message}`;
  } finally {
    btn.disabled = false; btn.textContent = "Publicar recado";
  }
});

// Show form or CTA based on auth state
auth.onAuthStateChanged(async (u) => {
  if (u) {
    myUid = u.uid;
    form.hidden = false;
    cta.hidden = true;
    try {
      const r = await apiFetch("/users/me");
      if (r.ok) {
        const me = await r.json();
        isAdmin = !!me.is_admin;
      }
    } catch { void 0; }
  } else {
    myUid = null;
    form.hidden = true;
    cta.hidden = false;
  }
  loadFeed();
});
