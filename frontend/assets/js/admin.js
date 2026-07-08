/*
 * admin.js — Users management. Requires Users/{uid}.admin == "true".
 */
import { auth, apiFetch, mountAuthNav } from "./auth-lib.js";
import { proxied } from "./proxied.js";

mountAuthNav();

const shell = document.getElementById("admin-shell");
const loading = document.getElementById("loading");
const denied = document.getElementById("denied");
const listEl = document.getElementById("user-list");
const err = document.getElementById("err");
const info = document.getElementById("info");
const qInput = document.getElementById("q");

const AREAS = [
  { id: "books",  label: "Livros" },
  { id: "films",  label: "Filmes" },
  { id: "series", label: "Séries" },
  { id: "people", label: "Pessoas" },
];

function say(m, isError = false) {
  if (isError) { err.textContent = m; info.hidden = true; }
  else { info.hidden = false; info.textContent = m; err.textContent = ""; }
}

function userRow(u) {
  const areas = new Set(u.curator_areas || []);
  const initial = (u.name || u.username || "?").trim().slice(0, 1).toUpperCase();
  return `
    <div class="admin-user" data-testid="admin-user-${u.username || u.uid}" data-uid="${u.uid}">
      <div class="admin-user__id">
        ${u.image
          ? `<img class="admin-user__avatar" src="${proxied(u.image, { w: 96, q: 80 })}" alt="" />`
          : `<span class="admin-user__initial">${initial}</span>`}
        <div>
          <div class="admin-user__name">${u.name || u.username}</div>
          <div class="admin-user__handle">
            @${u.username || "—"}
            ${u.verified ? '<span class="pill pill--verified">verificado</span>' : ""}
            ${u.is_admin ? '<span class="pill pill--admin">admin</span>' : ""}
          </div>
        </div>
      </div>
      <div class="admin-user__ctrl">
        <label class="toggle toggle--curator">
          <input type="checkbox" data-role="curator-toggle" ${u.is_curator ? "checked" : ""}
                 data-testid="admin-toggle-curator-${u.username || u.uid}" />
          <span class="toggle__slider"></span>
        </label>
        <span class="admin-user__label">Curador</span>
      </div>
      <div class="admin-user__areas" data-role="areas-block" ${!u.is_curator ? "hidden" : ""}>
        ${AREAS.map(a => `
          <label class="area-chip">
            <input type="checkbox" data-role="area" data-area="${a.id}" ${areas.has(a.id) ? "checked" : ""}
                   data-testid="admin-area-${a.id}-${u.username || u.uid}" />
            <span>${a.label}</span>
          </label>
        `).join("")}
      </div>
    </div>
  `;
}

async function saveUser(row) {
  const uid = row.dataset.uid;
  const curator = row.querySelector('[data-role="curator-toggle"]').checked;
  const areas = Array.from(row.querySelectorAll('[data-role="area"]'))
    .filter((el) => el.checked)
    .map((el) => el.dataset.area);
  const r = await apiFetch(`/admin/users/${encodeURIComponent(uid)}/curator`, {
    method: "PATCH",
    body: JSON.stringify({ curator, areas }),
  });
  if (!r.ok) {
    say(`Erro ao salvar: ${await r.text()}`, true);
    return false;
  }
  return true;
}

const PAGE_SIZE = 10;
let allUsers = [];
let currentPage = 1;

function renderUsersPage() {
  const totalPages = Math.max(1, Math.ceil(allUsers.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;
  const start = (currentPage - 1) * PAGE_SIZE;
  const slice = allUsers.slice(start, start + PAGE_SIZE);
  listEl.innerHTML = slice.length ? slice.map(userRow).join("") : '<div class="admin-loading">Nenhum usuário.</div>';
  wireEvents();
  const info = document.getElementById("admin-pager-info");
  const prev = document.getElementById("admin-prev");
  const next = document.getElementById("admin-next");
  if (info) info.textContent = `${currentPage} / ${totalPages}`;
  if (prev) prev.disabled = currentPage <= 1;
  if (next) next.disabled = currentPage >= totalPages;
}

async function loadUsers(q = "") {
  listEl.innerHTML = '<div class="admin-loading">Carregando usuários…</div>';
  const r = await apiFetch(`/admin/users?limit=500${q ? `&q=${encodeURIComponent(q)}` : ""}`);
  if (!r.ok) {
    say(`Erro: ${await r.text()}`, true);
    listEl.innerHTML = "";
    return;
  }
  const { results } = await r.json();
  allUsers = results || [];
  currentPage = 1;
  renderUsersPage();
}

function wireEvents() {
  listEl.querySelectorAll(".admin-user").forEach((row) => {
    const curatorToggle = row.querySelector('[data-role="curator-toggle"]');
    const areasBlock = row.querySelector('[data-role="areas-block"]');
    curatorToggle.addEventListener("change", async () => {
      areasBlock.hidden = !curatorToggle.checked;
      const ok = await saveUser(row);
      if (ok) say(`Atualizado.`);
    });
    row.querySelectorAll('[data-role="area"]').forEach((el) => {
      el.addEventListener("change", async () => {
        const ok = await saveUser(row);
        if (ok) say(`Atualizado.`);
      });
    });
  });
}

let qTimer = null;
qInput.addEventListener("input", () => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => loadUsers(qInput.value.trim()), 300);
});

document.addEventListener("DOMContentLoaded", () => {
  const prev = document.getElementById("admin-prev");
  const next = document.getElementById("admin-next");
  if (prev) prev.addEventListener("click", () => { currentPage -= 1; renderUsersPage(); });
  if (next) next.addEventListener("click", () => { currentPage += 1; renderUsersPage(); });
});

async function init() {
  await new Promise((r) => {
    const un = auth.onAuthStateChanged((u) => { un(); r(u); });
  });
  if (!auth.currentUser) { window.location.replace("/pages/login.html"); return; }
  try { await auth.currentUser.reload(); } catch { void 0; }
  try { await auth.currentUser.getIdToken(true); } catch { void 0; }

  const r = await apiFetch("/users/me");
  if (!r.ok) { loading.hidden = true; denied.hidden = false; return; }
  const me = await r.json();
  if (!me.is_admin) { loading.hidden = true; denied.hidden = false; return; }

  loading.hidden = true;
  shell.hidden = false;
  loadUsers();
}

init();
