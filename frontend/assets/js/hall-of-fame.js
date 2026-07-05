/*
 * hall-of-fame.js — /pages/hall-of-fame.html
 * Top curators by all-time best `posts_streak_best`.
 */
import { API, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

const MEDAL = ["🥇", "🥈", "🥉"];

async function load() {
  const list = document.getElementById("hof-list");
  try {
    const r = await fetch(`${API}/curators/hall-of-fame?limit=10`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { results } = await r.json();
    if (!Array.isArray(results) || results.length === 0) {
      list.innerHTML = `<li class="hof-empty" data-testid="hof-empty">Ainda ninguém aqui — os primeiros streaks estão começando agora.</li>`;
      return;
    }
    list.innerHTML = results.map((entry, i) => {
      const c = entry.curator || {};
      const av = c.image
        ? `<img class="hof-item__avatar" src="${c.image.startsWith('/api/') ? c.image : proxied(c.image, { w: 128, q: 80 })}" alt="" onerror="this.remove()"/>`
        : `<span class="hof-item__avatar hof-item__avatar--initial">${(c.name || c.username || '?').trim().slice(0,1).toUpperCase()}</span>`;
      const badge = c.is_curator
        ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
        : (c.verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
      const rankMark = i < 3
        ? `<span class="hof-item__medal" aria-label="Posição ${i+1}">${MEDAL[i]}</span>`
        : `<span class="hof-item__rank">#${i + 1}</span>`;
      return `
        <li class="hof-item" data-testid="hof-item-${c.username}">
          ${rankMark}
          ${av}
          <a class="hof-item__name" href="profile.html?u=${encodeURIComponent(c.username || '')}">
            ${esc(c.name || c.username || "Anônimo")}${badge}
            <span class="hof-item__handle">@${esc(c.username || "")}</span>
          </a>
          <div class="hof-item__stats">
            <a class="hof-item__best" href="curator.html?u=${encodeURIComponent(c.username || '')}" data-testid="hof-best-${c.username}" title="Ver histórico semanal">🔥 <strong>${entry.streak_best}</strong> ${entry.streak_best === 1 ? "semana" : "semanas"}</a>
            ${entry.streak_current > 0 ? `<span class="hof-item__current">atual · ${entry.streak_current}</span>` : ""}
          </div>
        </li>`;
    }).join("");
  } catch (e) {
    console.warn("hall of fame failed", e);
    list.innerHTML = `<li class="hof-empty">Erro ao carregar o Hall of Fame.</li>`;
  }
}

window.addEventListener("DOMContentLoaded", load);
