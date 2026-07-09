/*
 * my-publications.js — Página "Minhas publicações"
 *
 * Espelha o comportamento da Fiscalização (na Escrivaninha) mas escopo:
 * cada usuário vê APENAS suas próprias publicações — via `GET /posts/me`.
 * Barra flutuante estilo Estante para ações em lote.
 */
import { API, apiFetch, onAuthReady, getIdToken } from "./auth-lib.js";

// Use onAuthReady to guarantee auth has hydrated before we call the API.
// Top-level await requireAuth() can deadlock the module in some browsers
// when the auth state observer attaches after the promise has settled.

const state = {
  filter: "all",         // all | published | archived | pending_delete
  posts: [],
  selectionMode: false,
  selected: new Set(),
};

const listEl = document.getElementById("my-pub-list");
const bar = document.getElementById("my-pub-bulk-bar");
const actionsEl = document.querySelector('[data-role="mp-bulk-actions"]');
const toggleBtn = document.querySelector('[data-role="mp-toggle-select"]');
const countEl = document.querySelector('[data-testid="mp-bulk-count"]');

// ---- Load ----
async function load() {
  listEl.innerHTML = '<div class="fisc-loading">Carregando…</div>';
  // Give Firebase auth a chance to hydrate `currentUser` before we hit
  // the API (module can load before onAuthStateChanged has fired even
  // when a valid session exists in IndexedDB). 250ms is plenty in practice.
  await new Promise((res) => setTimeout(res, 250));
  try {
    const r = await apiFetch(`/posts/me?limit=200`);
    if (r.status === 401) {
      listEl.innerHTML = '<div class="fisc-loading">Faça login para gerenciar suas publicações. <a href="login.html">Entrar →</a></div>';
      return;
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    state.posts = (data.results) || [];
    state.selected.clear();
    render();
  } catch (e) {
    console.warn("my-publications load failed:", e);
    listEl.innerHTML = '<div class="fisc-loading">Erro ao carregar. Tente novamente.</div>';
  }
}

function esc(s) {
  return String(s || "").replace(/[<>&"']/g, (m) => ({"<":"&lt;",">":"&gt;","&":"&amp;",'"':"&quot;","'":"&#39;"}[m]));
}

function statusOf(p) {
  if (p.pending_delete_at) return { label: "🗑 Lixeira", cls: "is-pending" };
  if (p.archived)          return { label: "📦 Arquivada", cls: "is-archived" };
  return { label: "✓ Publicada", cls: "is-published" };
}

function visible() {
  return state.posts.filter((p) => {
    if (state.filter === "all") return true;
    if (state.filter === "pending_delete") return !!p.pending_delete_at;
    if (state.filter === "archived")       return p.archived && !p.pending_delete_at;
    if (state.filter === "published")      return !p.archived && !p.pending_delete_at;
    return true;
  });
}

function render() {
  const items = visible();
  if (!items.length) {
    listEl.innerHTML = '<div class="fisc-loading">Nenhuma publicação nesta categoria.</div>';
    updateBar();
    return;
  }
  listEl.innerHTML = items.map((p) => {
    const st = statusOf(p);
    const checked = state.selected.has(p.id) ? "checked" : "";
    const showCheck = state.selectionMode || state.selected.size > 0;
    return `
      <article class="fisc-row ${st.cls} ${state.selected.has(p.id) ? "is-selected" : ""}" data-id="${esc(p.id)}" data-testid="mp-row-${esc(p.id)}">
        ${showCheck ? `<label class="fisc-row__check"><input type="checkbox" data-role="mp-item-check" data-id="${esc(p.id)}" ${checked}></label>` : ""}
        <div class="fisc-row__main">
          <div class="fisc-row__title"><a href="post.html?id=${encodeURIComponent(p.id)}">${esc(p.title || "(sem título)")}</a></div>
          <div class="fisc-row__meta">${st.label} · ${esc((p.area || "").toUpperCase())} · ${new Date(p.created_at).toLocaleDateString("pt-BR")}</div>
        </div>
      </article>`;
  }).join("");
  updateBar();
}

function updateBar() {
  const active = state.selectionMode || state.selected.size > 0;
  if (actionsEl) actionsEl.hidden = !active;
  const lbl = toggleBtn?.querySelector("[data-toggle-label]");
  if (lbl) lbl.textContent = active ? "✕ Sair da seleção" : "◻ Selecionar";
  if (countEl) {
    const n = state.selected.size;
    countEl.textContent = n === 1 ? "1 selecionado" : `${n} selecionados`;
  }
  if (!active) {
    const p = document.querySelector('[data-role="mp-actions-panel"]');
    if (p) p.hidden = true;
  }
}

// ---- Wire events ----
document.querySelectorAll('[data-testid^="mp-filter-"]').forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll('[data-testid^="mp-filter-"]').forEach((b) =>
      b.classList.toggle("is-active", b === btn));
    state.filter = btn.dataset.filter;
    state.selected.clear();
    render();
  });
});

toggleBtn?.addEventListener("click", () => {
  state.selectionMode = !state.selectionMode;
  if (!state.selectionMode) state.selected.clear();
  render();
});

listEl.addEventListener("click", (e) => {
  const cb = e.target.closest('input[data-role="mp-item-check"]');
  if (cb) {
    const id = cb.dataset.id;
    if (cb.checked) state.selected.add(id); else state.selected.delete(id);
    const row = cb.closest(".fisc-row");
    if (row) row.classList.toggle("is-selected", cb.checked);
    updateBar();
    return;
  }
  // Clique na row (fora do link do título) alterna seleção quando modo ativo.
  const row = e.target.closest(".fisc-row");
  if (row && state.selectionMode && !e.target.closest("a")) {
    const id = row.dataset.id;
    if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
    render();
  }
});

// Dropdown Ações
document.addEventListener("click", (e) => {
  const t = e.target.closest('[data-role="mp-actions-toggle"]');
  const p = document.querySelector('[data-role="mp-actions-panel"]');
  if (t) { if (p) p.hidden = !p.hidden; return; }
  if (p && !p.hidden && !e.target.closest('[data-role="mp-actions-panel"]')) p.hidden = true;
});

// Select all page
document.querySelector('[data-role="mp-select-all"]')?.addEventListener("click", () => {
  visible().forEach((p) => state.selected.add(p.id));
  render();
});

// Clear selection
document.querySelector('[data-role="mp-clear-selection"]')?.addEventListener("click", () => {
  state.selected.clear();
  state.selectionMode = false;
  render();
});

async function bulkPatch(endpoint, method = "POST") {
  const ids = [...state.selected];
  if (!ids.length) return;
  const results = await Promise.allSettled(
    ids.map((id) => apiFetch(`/posts/${encodeURIComponent(id)}${endpoint}`, { method }))
  );
  const ok = results.filter((r) => r.status === "fulfilled" && r.value.ok).length;
  const fail = ids.length - ok;
  const { openShareModal } = await import("./ui-toast.js").catch(() => ({ openShareModal: null }));
  // Fallback simple toast:
  const msg = fail ? `${ok} sucesso · ${fail} falha(s)` : `${ok} processado(s)`;
  showToast(msg);
  await load();
}

function showToast(msg) {
  const t = document.createElement("div");
  t.textContent = msg;
  t.style.cssText = "position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:#24252A;color:#F1D48A;padding:10px 20px;border-radius:22px;font-family:'Libre Baskerville',Georgia,serif;font-size:0.88rem;z-index:5100;box-shadow:0 8px 24px rgba(0,0,0,0.35)";
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

document.querySelector('[data-role="mp-bulk-archive"]')?.addEventListener("click", async () => {
  await bulkPatch("/archive", "POST");
});
document.querySelector('[data-role="mp-bulk-unarchive"]')?.addEventListener("click", async () => {
  await bulkPatch("/unarchive", "POST");
});
document.querySelector('[data-role="mp-bulk-delete"]')?.addEventListener("click", async () => {
  const { promptModal } = await import("./ui-prompt.js");
  const confirmed = await promptModal({
    title:        "Excluir publicações selecionadas?",
    description:  `Isso move ${state.selected.size} publicação(ões) para a lixeira por 7 dias antes da exclusão definitiva. Digite CONFIRMAR para prosseguir.`,
    placeholder:  "CONFIRMAR",
    confirmLabel: "Excluir",
    validate: (v) => v === "CONFIRMAR" ? null : "Digite CONFIRMAR para prosseguir.",
  });
  if (!confirmed) return;
  await bulkPatch("", "DELETE");
});

load();
