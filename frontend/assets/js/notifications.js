/*
 * notifications.js — universal notification bell.
 * Auto-mounts inside every `<header>` on every page.
 *
 * Behaviour:
 *   - Hidden while user is anonymous.
 *   - Polls unread count every 30s.
 *   - Clicking the bell opens a dropdown with latest 20 notifications.
 *   - Clicking a notification marks it read + navigates.
 */
import { auth, apiFetch, API } from "./auth-lib.js";
import { proxied } from "./proxied.js";
// Side-effect import: mounts the global badge popover (works via event
// delegation on every page that ships notifications.js — i.e. every page
// that has a <header>).
import "./badge-popover.js";
// Side-effect import: mounts the global back-nav click handler. Any page
// that renders [data-back-nav] anchors gets smart history.back() with a
// safe fallback URL.
import "./back-nav.js";

const BELL_SVG = `
<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
  stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/>
  <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>
</svg>`;

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}

function fmtRelative(iso) {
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

function ensureContainer() {
  const header = document.querySelector("header");
  if (!header) return null;
  let box = header.querySelector("[data-testid='notif-root']");
  if (box) return box;
  box = document.createElement("div");
  box.className = "notif-root";
  box.setAttribute("data-testid", "notif-root");
  box.hidden = true;
  box.innerHTML = `
    <button class="notif-bell" data-testid="notif-bell" aria-label="Notificações">
      ${BELL_SVG}
      <span class="notif-badge" data-testid="notif-badge" hidden>0</span>
    </button>
    <div class="notif-panel" data-testid="notif-panel" hidden>
      <header class="notif-panel__head">
        <strong>Notificações</strong>
        <button class="notif-mark-all" data-testid="notif-mark-all">Marcar todas como lidas</button>
      </header>
      <div class="notif-panel__list" data-testid="notif-list">
        <div class="notif-empty">Carregando…</div>
      </div>
    </div>
  `;
  const authNav = header.querySelector("[data-auth-nav], .nav-auth-area");
  if (authNav) header.insertBefore(box, authNav);
  else header.appendChild(box);
  return box;
}

function renderItem(n) {
  const av = n.actor_image
    ? `<img class="notif-avatar" src="${n.actor_image.startsWith('/api/') ? n.actor_image : proxied(n.actor_image,{w:64,q:80})}" alt="" onerror="this.remove()"/>`
    : `<span class="notif-avatar notif-avatar--initial">${(n.actor_name || n.actor_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
  let text = "";
  let href = "";
  if (n.kind === "follow") {
    text = `<strong>${esc(n.actor_name || n.actor_username)}</strong> começou a te seguir.`;
    href = `/pages/profile.html?u=${encodeURIComponent(n.actor_username || "")}`;
  } else if (n.kind === "new_post") {
    const kindLabel = n.post_kind === "recommendation" ? "recomendou" : "publicou";
    text = `<strong>${esc(n.actor_name || n.actor_username)}</strong> ${kindLabel}: <em>${esc(n.post_title || "")}</em>`;
    href = `/pages/post.html?id=${encodeURIComponent(n.post_id || "")}`;
  } else if (n.kind === "post_favorited") {
    text = `<strong>${esc(n.actor_name || n.actor_username)}</strong> salvou <em>${esc(n.post_title || "")}</em>`;
    href = `/pages/post.html?id=${encodeURIComponent(n.post_id || "")}`;
  } else if (n.kind === "post_shared") {
    text = `<strong>${esc(n.actor_name || n.actor_username)}</strong> compartilhou <em>${esc(n.post_title || "")}</em>`;
    href = `/pages/post.html?id=${encodeURIComponent(n.post_id || "")}`;
  } else if (n.kind === "post_commented") {
    const preview = n.comment_preview ? `: "${esc(n.comment_preview)}"` : "";
    text = `<strong>${esc(n.actor_name || n.actor_username)}</strong> comentou em <em>${esc(n.post_title || "")}</em>${preview}`;
    href = `/pages/post.html?id=${encodeURIComponent(n.post_id || "")}`;
  } else if (n.kind === "collection_new_item") {
    text = `<strong>${esc(n.actor_name || n.actor_username)}</strong> adicionou <em>${esc(n.post_title || "")}</em> em <em>${esc(n.col_name || "coleção")}</em>`;
    href = `/pages/collection.html?id=${encodeURIComponent(n.col_id || "")}`;
  } else if (n.kind === "streak_at_risk") {
    text = `🔥 Sua sequência de <strong>${Number(n.streak_weeks) || 0} semanas</strong> termina hoje. Publique antes das 23:59 para manter o streak.`;
    href = n.url || "/pages/office.html";
  } else if (n.kind === "curator_archive_watch") {
    const cname = esc(n.curator_name || n.curator_username || "curador");
    const count = Number(n.archive_count_24h) || 0;
    text = `🛡️ <strong>Plantão</strong>: <em>${cname}</em> arquivou <strong>${count}</strong> posts em 24h. Revise no painel de Fiscalização.`;
    href = n.url || "/pages/office.html";
  } else if (n.kind === "badge_unlocked") {
    const bname = esc(n.badge_name || "");
    text = `🏆 Você desbloqueou a conquista <strong>'${bname}'</strong>! Vá até seu perfil para exibi-la ao lado do seu nome.`;
    href = "/pages/profile.html";
  } else {
    text = "Nova notificação.";
    href = "#";
  }
  return `
    <a class="notif-item ${n.read ? '' : 'is-unread'}" href="${href}" data-id="${n.id}" data-testid="notif-item-${n.id}">
      ${av}
      <div class="notif-item__body">
        <p class="notif-item__text">${text}</p>
        <span class="notif-item__time">${fmtRelative(n.created_at)}</span>
      </div>
      ${!n.read ? '<span class="notif-item__dot"></span>' : ''}
    </a>
  `;
}

async function fetchUnread(box) {
  try {
    const r = await apiFetch("/notifications/me/unread-count");
    if (!r.ok) return;
    const { count } = await r.json();
    const badge = box.querySelector("[data-testid='notif-badge']");
    if (count > 0) {
      badge.textContent = count > 99 ? "99+" : String(count);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  } catch { void 0; }
}

async function fetchList(box) {
  const listEl = box.querySelector("[data-testid='notif-list']");
  try {
    const r = await apiFetch("/notifications/me?limit=20");
    if (!r.ok) throw new Error("fail");
    const { results } = await r.json();
    if (!results.length) {
      listEl.innerHTML = `<div class="notif-empty">Sem notificações por aqui.</div>`;
      return;
    }
    listEl.innerHTML = results.map(renderItem).join("");
    // Mark clicked notifications as read
    listEl.querySelectorAll(".notif-item").forEach((a) => {
      a.addEventListener("click", async () => {
        if (a.classList.contains("is-unread")) {
          try {
            await apiFetch("/notifications/mark-read", {
              method: "POST",
              body: JSON.stringify({ ids: [a.dataset.id] }),
            });
          } catch { void 0; }
        }
      });
    });
  } catch {
    listEl.innerHTML = `<div class="notif-empty">Não foi possível carregar.</div>`;
  }
}

function wire(box) {
  const bell  = box.querySelector("[data-testid='notif-bell']");
  const panel = box.querySelector("[data-testid='notif-panel']");
  const markAll = box.querySelector("[data-testid='notif-mark-all']");

  bell.addEventListener("click", async (e) => {
    e.stopPropagation();
    panel.hidden = !panel.hidden;
    if (!panel.hidden) await fetchList(box);
  });
  markAll.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await apiFetch("/notifications/mark-read", {
        method: "POST", body: JSON.stringify({ all: true }),
      });
      await fetchUnread(box);
      await fetchList(box);
    } catch { void 0; }
  });
  document.addEventListener("click", (e) => {
    if (!box.contains(e.target)) panel.hidden = true;
  });
}

async function mount() {
  const box = ensureContainer();
  if (!box) return;
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (!auth.currentUser) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  wire(box);
  await fetchUnread(box);
  setInterval(() => fetchUnread(box), 30_000);
}

mount();
