/*
 * followers.js — /pages/followers.html?u=<username>&mode=followers|following
 * Paginated 20/page in-place. Only the profile owner sees "Remover" buttons.
 */
import { API, apiFetch, auth, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { confirmDialog, alertDialog } from "./ui-modal.js";

const PAGE_SIZE = 20;
const state = { username: "", mode: "followers", page: 1, results: [], has_more: false, viewer_uid: "" };

function esc(s) { return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m])); }
function readParam(n) { return (new URLSearchParams(window.location.search)).get(n) || ""; }

async function bootstrap() {
  state.username = (readParam("u") || readParam("username")).trim();
  state.mode = readParam("mode") === "following" ? "following" : "followers";
  if (!state.username) { window.location.replace("/"); return; }

  document.getElementById("followers-back").href = `profile.html?u=${encodeURIComponent(state.username)}`;
  document.getElementById("followers-title").textContent = `${state.mode === "followers" ? "Seguidores" : "Seguindo"} de @${state.username}`;

  // Wire tabs
  document.querySelectorAll(".followers-tab").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.mode === state.mode);
    btn.setAttribute("aria-selected", btn.dataset.mode === state.mode ? "true" : "false");
    btn.addEventListener("click", () => {
      if (btn.dataset.mode === state.mode) return;
      state.mode = btn.dataset.mode;
      state.page = 1;
      const url = new URL(window.location.href);
      url.searchParams.set("mode", state.mode);
      window.history.replaceState({}, "", url);
      document.querySelectorAll(".followers-tab").forEach((b) => {
        b.classList.toggle("is-active", b.dataset.mode === state.mode);
        b.setAttribute("aria-selected", b.dataset.mode === state.mode ? "true" : "false");
      });
      document.getElementById("followers-title").textContent = `${state.mode === "followers" ? "Seguidores" : "Seguindo"} de @${state.username}`;
      load();
    });
  });
  document.getElementById("followers-prev").addEventListener("click", () => { state.page = Math.max(1, state.page - 1); load(); });
  document.getElementById("followers-next").addEventListener("click", () => { state.page += 1; load(); });

  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  state.viewer_uid = auth.currentUser ? auth.currentUser.uid : "";

  load();
}

async function load() {
  const listEl = document.getElementById("followers-list");
  const emptyEl = document.getElementById("followers-empty");
  const privateEl = document.getElementById("followers-private");
  const info = document.getElementById("followers-info");
  const prev = document.getElementById("followers-prev");
  const next = document.getElementById("followers-next");
  listEl.innerHTML = `<div class="office-empty">Carregando…</div>`;
  emptyEl.hidden = true; privateEl.hidden = true;

  const offset = (state.page - 1) * PAGE_SIZE;
  const path = `/users/${encodeURIComponent(state.username)}/${state.mode}?limit=${PAGE_SIZE}&offset=${offset}`;
  const r = await apiFetch(path);
  if (r.status === 403) {
    listEl.innerHTML = "";
    privateEl.hidden = false;
    info.textContent = "1 / 1"; prev.disabled = true; next.disabled = true;
    return;
  }
  if (!r.ok) {
    listEl.innerHTML = `<div class="office-empty">Erro ao carregar.</div>`;
    return;
  }
  const data = await r.json();
  state.results = data.results || [];
  state.has_more = !!data.has_more;

  if (!state.results.length && state.page === 1) {
    listEl.innerHTML = ""; emptyEl.hidden = false;
  } else {
    listEl.innerHTML = state.results.map(renderRow).join("");
    wireRowActions();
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
  const canRemove = state.mode === "followers" && state.viewer_uid && state.viewer_uid === u.uid_owner_can_remove;
  // The API doesn't expose the profile owner's uid — rely on username match instead.
  const isOwner = state.viewer_uid && auth.currentUser && auth.currentUser.uid && state.username === (auth.currentUser.displayName || "");
  const showRemove = state.mode === "followers" && isOwner; // simplistic — refined below via /users/me
  return `
    <div class="followers-row" data-username="${esc(u.username)}" data-testid="followers-row-${esc(u.username)}">
      <a class="followers-row__link" href="profile.html?u=${encodeURIComponent(u.username)}">
        ${av}
        <div class="followers-row__meta">
          <span class="followers-row__name">${esc(u.name || u.username)} ${badges}</span>
          <span class="followers-row__handle">@${esc(u.username)}</span>
          ${u.userbio ? `<span class="followers-row__bio">${esc(u.userbio.slice(0, 80))}${u.userbio.length > 80 ? "…" : ""}</span>` : ""}
        </div>
      </a>
      <div class="followers-row__actions">
        <button type="button" class="office-item__btn" data-action="block" data-username="${esc(u.username)}" data-testid="follow-block-${esc(u.username)}" title="Bloquear">Bloquear</button>
        ${state.mode === "followers" ? `<button type="button" class="office-item__btn office-item__btn--danger" data-action="remove" data-username="${esc(u.username)}" data-testid="follow-remove-${esc(u.username)}" hidden>Remover</button>` : ""}
      </div>
    </div>
  `;
}

async function wireRowActions() {
  // Reveal Remove button only if the viewer IS the profile owner
  let me = null;
  try {
    const r = await apiFetch("/users/me");
    if (r.ok) me = await r.json();
  } catch { /* ignore */ }
  const iAmOwner = me && me.username && me.username.toLowerCase() === state.username.toLowerCase();

  document.querySelectorAll(".followers-row").forEach((row) => {
    const removeBtn = row.querySelector('button[data-action="remove"]');
    if (removeBtn && iAmOwner) removeBtn.hidden = false;

    const blockBtn  = row.querySelector('button[data-action="block"]');
    if (blockBtn) {
      const username = blockBtn.dataset.username;
      // Never let a user block themselves
      if (me && me.username === username) blockBtn.hidden = true;
      blockBtn.addEventListener("click", async () => {
        const ok = await confirmDialog({
          title: `Bloquear @${username}?`,
          message: "Ao bloquear, vocês não se verão mais na plataforma. As pessoas que vocês seguiam mutuamente permanecem — ao desbloquear, tudo volta ao normal.",
          confirmLabel: "Bloquear",
          cancelLabel: "Cancelar",
          danger: true,
        });
        if (!ok) return;
        blockBtn.disabled = true;
        const r = await apiFetch(`/users/${encodeURIComponent(username)}/block`, { method: "POST" });
        if (r.ok) {
          row.remove();
        } else {
          await alertDialog({ title: "Erro ao bloquear", message: "Tente novamente em instantes." });
          blockBtn.disabled = false;
        }
      });
    }
    if (removeBtn) {
      removeBtn.addEventListener("click", async () => {
        const username = removeBtn.dataset.username;
        const ok = await confirmDialog({
          title: `Remover @${username}?`,
          message: `@${username} deixará de te seguir. Você não precisa avisá-lo — a remoção é silenciosa.`,
          confirmLabel: "Remover",
          cancelLabel: "Cancelar",
        });
        if (!ok) return;
        removeBtn.disabled = true;
        const r = await apiFetch(`/users/${encodeURIComponent(state.username)}/followers/${encodeURIComponent(username)}`, { method: "DELETE" });
        if (r.ok) row.remove();
        else {
          await alertDialog({ title: "Não foi possível remover", message: "Tente novamente em instantes." });
          removeBtn.disabled = false;
        }
      });
    }
  });
}

bootstrap();
