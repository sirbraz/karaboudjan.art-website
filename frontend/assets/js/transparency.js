/*
 * transparency.js — Fetches /api/transparency/monthly and renders summary
 * cards + monthly breakdown table. Read-only public page.
 */
import { API, mountAuthNav } from "./auth-lib.js";
mountAuthNav();

const summaryIds = {
  posts: "tsum-total-posts",
  bans: "tsum-total-bans",
  reports: "tsum-total-reports",
  hours: "tsum-avg-hours",
};

const monthLabelPt = (ym) => {
  const [y, m] = (ym || "").split("-");
  const names = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  const idx = Math.max(1, Math.min(12, parseInt(m || "1", 10))) - 1;
  return `${names[idx]} · ${y}`;
};

function setText(id, v) {
  const el = document.getElementById(id);
  if (el) el.textContent = v;
}

async function load() {
  const table = document.getElementById("transparency-table");
  try {
    const r = await fetch(`${API}/transparency/monthly?months=12`);
    if (!r.ok) throw new Error(String(r.status));
    const data = await r.json();
    const months = data.months || [];

    let totalPosts = 0, totalBans = 0, totalReports = 0;
    months.forEach((m) => {
      totalPosts   += (m.posts_removed || 0) + (m.comments_removed || 0);
      totalBans    += (m.bans_temporary || 0) + (m.bans_permanent || 0);
      totalReports += (m.reports_resolved || 0);
    });
    setText(summaryIds.posts,   totalPosts.toLocaleString("pt-BR"));
    setText(summaryIds.bans,    totalBans.toLocaleString("pt-BR"));
    setText(summaryIds.reports, totalReports.toLocaleString("pt-BR"));
    setText(summaryIds.hours,   data.avg_report_resolution_hours != null ? String(data.avg_report_resolution_hours) : "—");

    const meta = document.getElementById("transparency-meta");
    if (meta && data.generated_at) {
      const dt = new Date(data.generated_at);
      meta.textContent = `Atualizado em ${dt.toLocaleString("pt-BR", { day: "numeric", month: "short", year: "numeric" })}.`;
    }

    if (!months.length) {
      table.innerHTML = `<div class="transparency-table__empty">Sem dados agregados ainda.</div>`;
      return;
    }
    table.innerHTML = `
      <div class="transparency-table__grid transparency-table__grid--head">
        <div>Mês</div>
        <div>Posts</div>
        <div>Comentários</div>
        <div>Bans temp.</div>
        <div>Bans perm.</div>
        <div>Denúncias</div>
        <div>Avisos</div>
      </div>
      ${months.map((m) => `
        <div class="transparency-table__grid" data-testid="tr-row-${m.month}">
          <div class="tr-cell tr-cell--label">${monthLabelPt(m.month)}</div>
          <div class="tr-cell">${m.posts_removed || 0}</div>
          <div class="tr-cell">${m.comments_removed || 0}</div>
          <div class="tr-cell">${m.bans_temporary || 0}</div>
          <div class="tr-cell">${m.bans_permanent || 0}</div>
          <div class="tr-cell">${m.reports_resolved || 0}</div>
          <div class="tr-cell">${m.warnings_issued || 0}</div>
        </div>
      `).join("")}
    `;
  } catch (e) {
    table.innerHTML = `<div class="transparency-table__empty">Não foi possível carregar os dados agora. Tente novamente em instantes.</div>`;
    console.warn("transparency load failed", e);
  }
}

load();
