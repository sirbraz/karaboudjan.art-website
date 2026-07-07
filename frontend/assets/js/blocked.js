/*
 * blocked.js — /pages/blocked.html
 * Paginated list of users the current user has blocked. Supports name/username
 * substring search via the `q` param. 20/page, in-place pagination.
 */
import { apiFetch, auth, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { confirmDialog, alertDialog } from "./ui-modal.js";

const PAGE_SIZE = 20;
const state = { page: 1, q: "", results: [], has_more: false };

function esc(s) { return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m])); }

async function bootstrap() {
  // Require login
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (!auth.currentUser) { window.location.replace(`login.html?next=${encodeURIComponent("/pages/blocked.html")}`); return; }

  document.getElementById("blocked-prev").addEventListener("click", () => { state.page = Math.max(1, state.page - 1); load(); });
  document.getElementById("blocked-next").addEventListener("click", () => { state.page += 1; load(); });
  let timer;
  document.getElementById("blocked-search").addEventListener("input", (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.q = e.target.value.trim(); state.page = 1; load(); }, 250);
  });
  load();
}

async function load() {
  const listEl = document.getElementById("blocked-list");
  const emptyEl = document.getElementById("blocked-empty");
  const info = document.getElementById("blocked-info");
  const prev = document.getElementById("blocked-prev");
  const next = document.getElementById("blocked-next");
  listEl.innerHTML = `<div class="office-empty">Carregando…</div>`;
  emptyEl.hidden = true;

  const offset = (state.page - 1) * PAGE_SIZE;
  const qs = `limit=${PAGE_SIZE}&offset=${offset}${state.q ? `&q=${encodeURIComponent(state.q)}` : ""}`;
  const r = await apiFetch(`/me/blocked?${qs}`);
  if (!r.ok) { listEl.innerHTML = `<div class="office-empty">Erro ao carregar.</div>`; return; }
  const data = await r.json();
  state.results = data.results || [];
  state.has_more = !!data.has_more;

  if (!state.results.length && state.page === 1 && !state.q) {
    listEl.innerHTML = ""; emptyEl.hidden = false;
  } else if (!state.results.length) {
    listEl.innerHTML = `<div class="office-empty">Nenhum usuário encontrado para "${esc(state.q)}".</div>`;
  } else {
    listEl.innerHTML = state.results.map(renderRow).join("");
    wireActions();
  }
  info.textContent = `${state.page}${state.has_more ? " / +" : ""}`;
  prev.disabled = state.page <= 1;
  next.disabled = !state.has_more;
}

function renderRow(u) {
  const av = u.image
    ? `<img class="followers-row__avatar" src="${u.image.startsWith('/api/') ? u.image : proxied(u.image, { w: 96, q: 82 })}" alt=""/>`
    : `<span class="followers-row__avatar followers-row__avatar--initial">${esc((u.name || u.username || "?").trim().slice(0,1).toUpperCase())}</span>`;
  const badges = [
    u.verified   ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "",
    u.is_curator ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`    : "",
  ].filter(Boolean).join("");
  const when = u.blocked_at ? new Date(u.blocked_at).toLocaleDateString("pt-BR") : "";
  return `
    <div class="followers-row" data-username="${esc(u.username)}" data-testid="blocked-row-${esc(u.username)}">
      <div class="followers-row__link" style="cursor:default">
        ${av}
        <div class="followers-row__meta">
          <span class="followers-row__name">${esc(u.name || u.username)} ${badges}</span>
          <span class="followers-row__handle">@${esc(u.username)} · bloqueado em ${esc(when)}</span>
        </div>
      </div>
      <div class="followers-row__actions">
        <button type="button" class="office-item__btn" data-action="unblock" data-username="${esc(u.username)}" data-testid="blocked-unblock-${esc(u.username)}">Desbloquear</button>
      </div>
    </div>
  `;
}

function wireActions() {
  document.querySelectorAll('button[data-action="unblock"]').forEach((btn) => {
    btn.addEventListener("click", async () => {
      const username = btn.dataset.username;
      const ok = await confirmDialog({
        title: `Desbloquear @${username}?`,
        message: "Vocês voltam a se ver na plataforma. Se vocês se seguiam antes de bloquear, essa relação será restaurada automaticamente.",
        confirmLabel: "Desbloquear",
        cancelLabel: "Cancelar",
      });
      if (!ok) return;
      btn.disabled = true;
      const r = await apiFetch(`/users/${encodeURIComponent(username)}/block`, { method: "DELETE" });
      if (r.ok) load();
      else {
        await alertDialog({ title: "Não foi possível desbloquear", message: "Tente novamente em instantes." });
        btn.disabled = false;
      }
    });
  });
}

bootstrap();
