/*
 * moderation-report.js
 * Renders the public moderation report page from GET /api/moderation/report.
 * All data is anonymised — no titles, uids, or admin names ever appear.
 */
import { API, mountAuthNav } from "./auth-lib.js";

mountAuthNav();

const MONTH_LABELS_PT = [
  "jan.", "fev.", "mar.", "abr.", "mai.", "jun.",
  "jul.", "ago.", "set.", "out.", "nov.", "dez.",
];

function formatMonth(iso) {
  // Input: "YYYY-MM"
  const [y, m] = iso.split("-");
  const mi = Math.max(0, Math.min(11, parseInt(m, 10) - 1));
  return `${MONTH_LABELS_PT[mi]} ${y}`;
}

function fmt(n) {
  return typeof n === "number" ? n.toLocaleString("pt-BR") : "0";
}

async function loadReport() {
  const tableEl = document.getElementById("mod-report-table");
  const genEl = document.getElementById("mod-report-generated");
  try {
    const r = await fetch(`${API}/moderation/report?months=12`);
    if (!r.ok) throw new Error(`http_${r.status}`);
    const data = await r.json();

    // Fill totals into hero cards
    const t = data.totals || {};
    setNum("mod-total-purged", (t.posts_purged || 0) + (t.posts_purged_expired || 0));
    setNum("mod-total-archived", t.posts_archived || 0);
    setNum("mod-total-restored", (t.posts_restored || 0) + (t.posts_unarchived || 0));
    setNum("mod-total-edited", t.posts_edited_by_admin || 0);

    // Generated at
    try {
      const dt = new Date(data.generated_at);
      genEl.textContent = `Atualizado em ${dt.toLocaleString("pt-BR", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}.`;
    } catch { /* ignore */ }

    // Build the monthly table
    const rows = (data.months || []).map((b) => `
      <div class="mod-row" data-testid="mod-row-${b.month}">
        <div class="mod-row__month">${formatMonth(b.month)}</div>
        <div class="mod-row__cell" title="Purgadas + purgas expiradas">
          <span class="mod-row__pill mod-row__pill--danger">${fmt((b.posts_purged || 0) + (b.posts_purged_expired || 0))}</span>
          <span class="mod-row__cap">purgadas</span>
        </div>
        <div class="mod-row__cell">
          <span class="mod-row__pill mod-row__pill--warning">${fmt(b.posts_archived || 0)}</span>
          <span class="mod-row__cap">arquivadas</span>
        </div>
        <div class="mod-row__cell">
          <span class="mod-row__pill mod-row__pill--info">${fmt((b.posts_restored || 0) + (b.posts_unarchived || 0))}</span>
          <span class="mod-row__cap">restauradas</span>
        </div>
        <div class="mod-row__cell">
          <span class="mod-row__pill mod-row__pill--neutral">${fmt(b.posts_edited_by_admin || 0)}</span>
          <span class="mod-row__cap">editadas</span>
        </div>
      </div>`).join("");

    tableEl.innerHTML = `
      <div class="mod-row mod-row--head" aria-hidden="true">
        <div class="mod-row__month">Mês</div>
        <div class="mod-row__cell">Purgadas</div>
        <div class="mod-row__cell">Arquivadas</div>
        <div class="mod-row__cell">Restauradas</div>
        <div class="mod-row__cell">Editadas</div>
      </div>
      ${rows || `<div class="mod-report-table__empty" data-testid="mod-report-empty">Nenhum registro ainda. A moderação por aqui é discreta.</div>`}`;
  } catch (e) {
    console.warn("moderation report load failed", e);
    tableEl.innerHTML = `<div class="mod-report-table__error">Não foi possível carregar o relatório agora. Tente novamente em alguns instantes.</div>`;
  }
}

function setNum(id, n) {
  const el = document.getElementById(id);
  if (el) el.textContent = fmt(n);
}

loadReport();
