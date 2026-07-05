/*
 * stats-badge.js
 *
 * Fetches `/api/img/stats` and renders a small floating badge showing the
 * bandwidth-optimization status of the image proxy (hit ratio + cached
 * files). Silent no-op when the endpoint is unreachable.
 */

const BACKEND_URL =
  (typeof window !== "undefined" && window.__BACKEND_URL__) || "";

function fmtBytes(n) {
  if (!n || n < 1024) return `${n || 0} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${units[u]}`;
}

function renderBadge(stats) {
  if (!stats) return;
  const existing = document.querySelector(".bw-badge");
  if (existing) existing.remove();

  const el = document.createElement("div");
  el.className = "bw-badge";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.title =
    `Proxy de imagens: ${stats.hits} hits / ${stats.misses} misses ` +
    `(${(stats.hit_ratio * 100).toFixed(0)}% hit) · ` +
    `${stats.cached_files} arquivos em cache · ${fmtBytes(stats.cache_bytes)}`;

  const dot = document.createElement("span");
  dot.className = "bw-badge__dot";

  const title = document.createElement("span");
  title.className = "bw-badge__title";
  title.textContent = "Otimização de banda ativa";

  const stat = document.createElement("span");
  stat.className = "bw-badge__stats";
  stat.textContent =
    `${(stats.hit_ratio * 100).toFixed(0)}% cache · ${stats.cached_files} img`;

  el.appendChild(dot);
  el.appendChild(title);
  el.appendChild(stat);

  // Restore collapsed state from session (persists across pages/refresh)
  const startCollapsed = sessionStorage.getItem("bw-badge-collapsed") === "1";
  if (startCollapsed) el.classList.add("is-collapsed");
  el.setAttribute("role", "button");
  el.setAttribute("tabindex", "0");
  const applyA11y = () => {
    const collapsed = el.classList.contains("is-collapsed");
    el.setAttribute(
      "aria-label",
      collapsed
        ? "Otimização de banda ativa — clique para expandir"
        : "Otimização de banda ativa — clique para minimizar"
    );
    el.setAttribute("aria-expanded", collapsed ? "false" : "true");
  };
  applyA11y();
  el.dataset.testid = "bw-badge";

  const toggle = () => {
    el.classList.toggle("is-collapsed");
    sessionStorage.setItem("bw-badge-collapsed", el.classList.contains("is-collapsed") ? "1" : "0");
    applyA11y();
  };
  el.addEventListener("click", toggle);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
  });

  document.body.appendChild(el);
  // trigger transition
  requestAnimationFrame(() => el.classList.add("is-visible"));
}

async function loadStats() {
  try {
    const r = await fetch(`${BACKEND_URL}/api/img/stats`, {
      credentials: "omit",
      cache: "no-store",
    });
    if (!r.ok) return;
    const stats = await r.json();
    renderBadge(stats);
  } catch {
    /* silent */
  }
}

// Refresh a few seconds after page ready so it reflects the current page's
// image loads too.
window.addEventListener("DOMContentLoaded", () => {
  setTimeout(loadStats, 1500);
  setInterval(loadStats, 15000);
});
