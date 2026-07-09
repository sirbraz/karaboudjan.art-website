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
  wireTabs();
  loadReportsBadge();
}

// ---------- Tabs ----------
function wireTabs() {
  const tabs = document.querySelectorAll(".admin-tab");
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.tab;
      tabs.forEach((t) => {
        const on = t === tab;
        t.classList.toggle("is-active", on);
        t.setAttribute("aria-selected", on ? "true" : "false");
      });
      document.querySelectorAll("[data-tab-panel]").forEach((p) => {
        p.hidden = p.dataset.tabPanel !== target;
      });
      if (target === "reports") loadReports();
    });
  });
  document.getElementById("reports-refresh").addEventListener("click", loadReports);
  document.getElementById("reports-status-filter").addEventListener("change", loadReports);
}

async function loadReportsBadge() {
  try {
    const r = await apiFetch("/moderation/reports?status=open&limit=100");
    if (!r.ok) return;
    const { results } = await r.json();
    const count = (results || []).length;
    const badge = document.getElementById("reports-badge");
    if (count > 0) {
      badge.hidden = false;
      badge.textContent = count > 99 ? "99+" : String(count);
    } else {
      badge.hidden = true;
    }
  } catch { /* silent */ }
}

const REASON_LABEL = {
  spam: "Spam", harassment: "Assédio", hate: "Ódio", porn: "Sexual",
  illegal: "Ilegal", misinfo: "Fake news", off_topic: "Fora do escopo", other: "Outro",
};
const KIND_LABEL = { post: "Publicação", comment: "Comentário", user: "Perfil" };

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

function targetLink(r) {
  if (r.target_kind === "post") return `/pages/post.html?id=${encodeURIComponent(r.target_id)}`;
  if (r.target_kind === "user") return `/pages/profile.html?u=${encodeURIComponent(r.target_id)}`;
  if (r.target_kind === "comment") {
    // target_id vem no formato "<post_id>:<comment_id>". Passamos o comment_id
    // no hash para o post.js rolar direto até ele + aplicar highlight.
    const parts = String(r.target_id).split(":");
    const pid = parts[0];
    const cid = parts[1];
    if (!pid) return "#";
    return `/pages/post.html?id=${encodeURIComponent(pid)}${cid ? `#comment-${encodeURIComponent(cid)}` : "#comments"}`;
  }
  return "#";
}

function targetLabel(r) {
  const raw = String(r.target_id || "");
  // For long opaque IDs (hashes / composite ids) show a compact ellipsis form
  // so it never blows out mobile layouts. The full id stays in the title tooltip.
  if (raw.length > 22) {
    return raw.slice(0, 10) + "…" + raw.slice(-6);
  }
  return raw;
}

function reportRow(r) {
  const created = r.created_at ? new Date(r.created_at).toLocaleString("pt-BR") : "";
  const isOpen = r.status === "open";
  const actions = isOpen ? `
    <div class="report-item__actions">
      <button class="settings-action-btn settings-action-btn--secondary" data-role="dismiss" data-id="${r.id}" data-testid="report-dismiss-${r.id}">Dispensar</button>
      <button class="settings-action-btn" data-role="strike" data-id="${r.id}" data-testid="report-strike-${r.id}">Aplicar strike</button>
      ${r.target_kind === "post" ? `<button class="settings-action-btn danger-btn--solid" data-role="purge" data-id="${r.id}" data-testid="report-purge-${r.id}">Strike + apagar</button>` : ""}
    </div>` : `<div class="report-item__resolved">Resolvida: ${esc(r.status.replace("resolved_", ""))} · ${r.resolved_at ? new Date(r.resolved_at).toLocaleString("pt-BR") : ""}</div>`;
  return `
    <article class="report-item" data-testid="report-item-${r.id}">
      <div class="report-item__head">
        <span class="report-item__kind">${esc(KIND_LABEL[r.target_kind] || r.target_kind)}</span>
        <span class="report-item__reason report-item__reason--${esc(r.reason)}">${esc(REASON_LABEL[r.reason] || r.reason)}</span>
        <span class="report-item__date">${esc(created)}</span>
      </div>
      <div class="report-item__body">
        <div class="report-item__field">
          <strong>Denunciante:</strong> @${esc(r.reporter_username || r.reporter_uid)}
        </div>
        <div class="report-item__field">
          <strong>Alvo:</strong>
          <a href="${targetLink(r)}" target="_blank" rel="noopener" class="report-item__target" title="${esc(r.target_id)}">${esc(targetLabel(r))}</a>
        </div>
        ${r.details ? `<div class="report-item__notes"><em>${esc(r.details)}</em></div>` : ""}
      </div>
      ${actions}
    </article>
  `;
}

async function loadReports() {
  const listEl = document.getElementById("reports-list");
  const status = document.getElementById("reports-status-filter").value;
  listEl.innerHTML = '<div class="admin-loading">Carregando…</div>';
  try {
    const r = await apiFetch(`/moderation/reports?status=${encodeURIComponent(status)}&limit=50`);
    if (!r.ok) throw new Error(await r.text());
    const { results } = await r.json();
    if (!results || results.length === 0) {
      listEl.innerHTML = '<div class="admin-loading" data-testid="admin-reports-empty">Nenhuma denúncia neste filtro.</div>';
      return;
    }
    listEl.innerHTML = results.map(reportRow).join("");
    wireReportActions(listEl);
  } catch (e) {
    listEl.innerHTML = `<div class="admin-loading">Erro: ${e.message}</div>`;
  }
}

function wireReportActions(scope) {
  scope.querySelectorAll("[data-role]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const action = btn.dataset.role; // "dismiss" | "strike" | "purge"
      const id = btn.dataset.id;
      const { confirmDialog } = await import("./ui-modal.js");
      const map = {
        dismiss: { title: "Dispensar denúncia", msg: "A denúncia será marcada como sem ação.", confirmLabel: "Dispensar", danger: false },
        strike:  { title: "Aplicar strike", msg: "Um strike vai ser adicionado ao autor. O sistema aplica automaticamente aviso→7d→30d→banimento conforme o histórico.", confirmLabel: "Aplicar strike", danger: true },
        purge:   { title: "Strike + apagar publicação", msg: "Além do strike, esta publicação será apagada em definitivo. Ação irreversível.", confirmLabel: "Confirmar", danger: true },
      };
      const cfg = map[action];
      const ok = await confirmDialog({ title: cfg.title, message: cfg.msg, confirmLabel: cfg.confirmLabel, cancelLabel: "Cancelar", danger: cfg.danger });
      if (!ok) return;
      btn.disabled = true;
      try {
        const r = await apiFetch(`/moderation/reports/${encodeURIComponent(id)}/resolve`, {
          method: "POST",
          body: JSON.stringify({ action }),
        });
        if (!r.ok) throw new Error(await r.text());
        say(`Denúncia resolvida (${action}).`);
        loadReports();
        loadReportsBadge();
      } catch (e) {
        say(`Erro: ${e.message}`, true);
        btn.disabled = false;
      }
    });
  });
}

init();
