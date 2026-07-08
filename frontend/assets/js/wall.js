/*
 * wall.js — Public message wall on the Contact page.
 *
 * - Paginated: 10 cards per page, 2-column grid on desktop.
 * - Anonymous emoji reactions (👏 ❤️ 💡 🤔) — no login needed, rate-limited.
 * - Compose form only visible when signed in.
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

const PAGE_SIZE = 10;
// Match the article-comment reactions bar (post.js::REACTION_EMOJIS) so the
// visual language is consistent across the site.
const REACTIONS = [
  { key: "heart",  label: "Adorar",     emoji: "❤️" },
  { key: "clap",   label: "Aplaudir",   emoji: "👏" },
  { key: "wow",    label: "Uau",        emoji: "😮" },
  { key: "think",  label: "Pensativo",  emoji: "🤔" },
  { key: "laugh",  label: "Rir",        emoji: "😂" },
  { key: "target", label: "Certeiro",   emoji: "🎯" },
];

let myUid = null;
let isAdmin = false;
let currentPage = 1;
let totalCount = 0;
// LocalStorage tracks which (msg_id, kind) the browser has already reacted
// to — client-side dedupe. Server dedupe still runs via rate-limit only.
const KB_REACT_KEY = "kb_wall_reacts";
function readMyReacts() {
  try { return JSON.parse(localStorage.getItem(KB_REACT_KEY) || "{}"); } catch { return {}; }
}
function writeMyReacts(obj) {
  try { localStorage.setItem(KB_REACT_KEY, JSON.stringify(obj)); } catch { /* quota */ }
}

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

function reactionsHTML(m, myReacts) {
  return REACTIONS.map(({ key, label, emoji }) => {
    const count = (m.reactions && m.reactions[key]) || 0;
    const mine = !!(myReacts[m.id] && myReacts[m.id][key]);
    return `<button type="button"
              class="wall-react-btn ${mine ? 'is-active' : ''}"
              data-msg="${m.id}" data-kind="${key}"
              data-testid="wall-react-${key}-${m.id}"
              aria-label="${label}" aria-pressed="${mine}">
              <span class="wall-react-btn__emoji" aria-hidden="true">${emoji}</span>
              <span class="wall-react-btn__count" data-testid="wall-react-count-${key}-${m.id}">${count}</span>
            </button>`;
  }).join("");
}

function renderItem(m, myReacts) {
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
        <footer class="wall-item__reactions" data-testid="wall-reactions-${m.id}">
          ${reactionsHTML(m, myReacts)}
        </footer>
      </div>
    </article>
  `;
}

function pagerHTML(page, total) {
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (totalPages <= 1) return "";
  return `
    <div class="wall-pager" data-testid="wall-pager">
      <button type="button" class="wall-pager__btn" data-role="prev-page" ${page <= 1 ? "disabled" : ""} data-testid="wall-prev" aria-label="Anterior">←</button>
      <span class="wall-pager__info" data-testid="wall-page-info">${page} / ${totalPages}</span>
      <button type="button" class="wall-pager__btn" data-role="next-page" ${page >= totalPages ? "disabled" : ""} data-testid="wall-next" aria-label="Próxima">→</button>
    </div>`;
}

async function loadFeed() {
  try {
    const offset = (currentPage - 1) * PAGE_SIZE;
    const r = await fetch(`${API}/wall/messages?limit=${PAGE_SIZE}&offset=${offset}`);
    if (!r.ok) throw new Error("load_failed");
    const data = await r.json();
    totalCount = data.total || 0;
    const hot = data.hot_this_week || 0;
    if (!data.results || !data.results.length) {
      feed.innerHTML = `<div class="wall__empty" data-testid="wall-empty">Ainda nenhum recado por aqui. Seja o primeiro.</div>`;
      return;
    }
    const myReacts = readMyReacts();
    const cards = data.results.map((m) => renderItem(m, myReacts)).join("");
    const hotPill = hot > 0
      ? `<span class="wall-hot-pill" data-testid="wall-hot-pill" title="Recados que receberam reações nos últimos 7 dias">
           🔥 <strong>${hot}</strong> ${hot === 1 ? "recado quente esta semana" : "recados quentes esta semana"}
         </span>`
      : "";
    const meta = (totalCount > 0 || hot > 0)
      ? `<div class="wall__meta" data-testid="wall-meta">
           <span class="wall__meta-total">${totalCount} recado${totalCount === 1 ? "" : "s"} no total</span>
           ${hotPill}
         </div>`
      : "";
    feed.innerHTML = `
      ${meta}
      <div class="wall__grid" data-testid="wall-grid">${cards}</div>
      ${pagerHTML(currentPage, totalCount)}`;

    // Wire delete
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

    // Wire pager
    feed.querySelectorAll('[data-role="prev-page"]').forEach((b) => b.addEventListener("click", () => {
      currentPage = Math.max(1, currentPage - 1);
      loadFeed().then(() => document.querySelector('.wall__feed')?.scrollIntoView({ block: "start", behavior: "smooth" }));
    }));
    feed.querySelectorAll('[data-role="next-page"]').forEach((b) => b.addEventListener("click", () => {
      currentPage = currentPage + 1;
      loadFeed().then(() => document.querySelector('.wall__feed')?.scrollIntoView({ block: "start", behavior: "smooth" }));
    }));

    // Wire reactions (anonymous!)
    feed.querySelectorAll(".wall-react-btn").forEach((btn) => {
      btn.addEventListener("click", () => handleReact(btn));
    });
  } catch {
    feed.innerHTML = `<div class="wall__empty">Não foi possível carregar os recados.</div>`;
  }
}

async function handleReact(btn) {
  const msgId = btn.dataset.msg;
  const kind = btn.dataset.kind;
  const myReacts = readMyReacts();
  const already = !!(myReacts[msgId] && myReacts[msgId][kind]);
  // Optimistic increment — server enforces its own rate-limit if abused.
  if (already) {
    // Already reacted from this browser — visual toggle without extra POST
    // (avoids spamming the counter). Local state only.
    return;
  }
  btn.disabled = true;
  const countEl = btn.querySelector(".wall-react-btn__count");
  const prevCount = parseInt(countEl.textContent, 10) || 0;
  countEl.textContent = String(prevCount + 1);
  btn.classList.add("is-active");
  btn.setAttribute("aria-pressed", "true");
  try {
    const r = await fetch(`${API}/wall/messages/${encodeURIComponent(msgId)}/react?kind=${encodeURIComponent(kind)}`, {
      method: "POST",
    });
    if (!r.ok) throw new Error("react_failed_" + r.status);
    const data = await r.json();
    // Sync count with server-authoritative value.
    if (typeof data.count === "number") countEl.textContent = String(data.count);
    myReacts[msgId] = { ...(myReacts[msgId] || {}), [kind]: true };
    writeMyReacts(myReacts);
  } catch (e) {
    // Rollback UI
    countEl.textContent = String(prevCount);
    btn.classList.remove("is-active");
    btn.setAttribute("aria-pressed", "false");
    console.warn("react failed", e);
  } finally {
    btn.disabled = false;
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
    currentPage = 1;   // jump to the freshest page containing the new msg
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
