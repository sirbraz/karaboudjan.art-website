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


/* -----------------------------------------------------------------
 * Community counters — "Comunidade em números"
 * -----------------------------------------------------------------
 * Fetches /api/community/stats (server-cached 5min) and animates each
 * count from 0 to the target with a cubic ease-out. Same visual
 * language of the badge count-up (staggered gold flash) so the site
 * feels coherent as the user scrolls between pages.
 */
const STAT_TO_TESTID = {
  curators:    "ccnt-curators",
  posts:       "ccnt-posts",
  collections: "ccnt-collections",
  comments:    "ccnt-comments",
};

function animateNum(el, from, to, duration = 1100) {
  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced || from === to) {
    el.textContent = to.toLocaleString("pt-BR");
    return;
  }
  el.classList.add("is-counting");
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    const val = Math.round(from + (to - from) * eased);
    el.textContent = val.toLocaleString("pt-BR");
    if (t < 1) requestAnimationFrame(step);
    else setTimeout(() => el.classList.remove("is-counting"), 260);
  };
  requestAnimationFrame(step);
}

async function loadCommunityStats() {
  const updated = document.querySelector('[data-role="ccnt-updated"]');
  try {
    const r = await fetch(`${API}/community/stats`);
    if (!r.ok) throw new Error(String(r.status));
    const data = await r.json();
    // Start animation only when the section scrolls into view so users
    // arriving from a deep link actually see the count-up (otherwise it
    // finishes before they scroll down).
    const runOnceMap = new Map();
    Object.entries(STAT_TO_TESTID).forEach(([key, testid], i) => {
      const wrap = document.querySelector(`[data-testid="${testid}"]`);
      if (!wrap) return;
      const num = wrap.querySelector('[data-role="num"]');
      if (!num) return;
      const target = Number(data[key] || 0);
      num.dataset.to = String(target);
      // Stagger 140ms between cards for a cascade — same as badge burst.
      runOnceMap.set(num, { target, delay: 140 * i });
    });
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const num = entry.target;
        const meta = runOnceMap.get(num);
        if (!meta) return;
        io.unobserve(num);
        setTimeout(() => animateNum(num, 0, meta.target), meta.delay);
      });
    }, { threshold: 0.35 });
    runOnceMap.forEach((_, num) => io.observe(num));

    if (updated && data.generated_at) {
      // "Atualizado há X minutos"-ish label — cheap and honest.
      const ts = new Date(data.generated_at);
      const diffSec = Math.max(0, (Date.now() - ts.getTime()) / 1000);
      const label = diffSec < 60
        ? "Atualizado agora"
        : diffSec < 300
          ? `Atualizado há ${Math.round(diffSec / 60)} min`
          : "Atualizado nos últimos 5 min";
      updated.textContent = label;
    }
  } catch (e) {
    // Silent fallback — cards keep their "—" placeholder.
    console.warn("community stats load failed", e);
    if (updated) updated.textContent = "Não foi possível carregar os contadores agora.";
  }
}

loadCommunityStats();
