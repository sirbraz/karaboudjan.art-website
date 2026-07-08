/*
 * hall-of-fame.js — /pages/hall-of-fame.html
 * Two ranking columns:
 *   - "Mais votados" — top curators by total author_vote_score (`/curators/hall-of-fame-votes`)
 *   - "Maior ofensiva" — top curators by best posts_streak_best  (`/curators/hall-of-fame`)
 */
import { API, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

const MEDAL = ["🥇", "🥈", "🥉"];

function renderRow(entry, i, mode) {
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

  let statsHtml;
  if (mode === "votes") {
    const score = Number(entry.vote_score || 0);
    const arrow = score < 0 ? "▼" : "▲";
    const secondary = Number(entry.streak_best || 0) > 0
      ? `<span class="hof-item__current">🔥 ${entry.streak_best} sem.</span>` : "";
    statsHtml = `
      <span class="hof-item__best hof-item__best--votes ${score < 0 ? 'is-negative' : ''}" data-testid="hof-votes-${c.username}" title="Soma de votos recebidos (upvotes − downvotes)"><span class="hof-item__vote-arrow" aria-hidden="true">${arrow}</span> <strong>${score}</strong> ${Math.abs(score) === 1 ? "voto" : "votos"}</span>
      ${secondary}
    `;
  } else {
    const best = Number(entry.streak_best || 0);
    const current = Number(entry.streak_current || 0);
    statsHtml = `
      <a class="hof-item__best" href="profile.html?u=${encodeURIComponent(c.username || '')}" data-testid="hof-best-${c.username}" title="Sequência de acesso — recorde: ${best} ${best === 1 ? 'dia' : 'dias'}">🔥 <strong>${best}</strong> ${best === 1 ? "dia" : "dias"}</a>
      ${current > 0 ? `<span class="hof-item__current">atual · ${current}</span>` : ""}
    `;
  }

  return `
    <li class="hof-item" data-testid="hof-${mode}-item-${c.username}">
      ${rankMark}
      ${av}
      <a class="hof-item__name" href="profile.html?u=${encodeURIComponent(c.username || '')}">
        ${esc(c.name || c.username || "Anônimo")}${badge}
        <span class="hof-item__handle">@${esc(c.username || "")}</span>
      </a>
      <div class="hof-item__stats">
        ${statsHtml}
      </div>
    </li>`;
}

async function loadColumn(endpoint, listId, mode, emptyMsg) {
  const list = document.getElementById(listId);
  try {
    const r = await fetch(`${API}${endpoint}?limit=10`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { results } = await r.json();
    if (!Array.isArray(results) || results.length === 0) {
      list.innerHTML = `<li class="hof-empty" data-testid="hof-${mode}-empty">${emptyMsg}</li>`;
      return;
    }
    list.innerHTML = results.map((entry, i) => renderRow(entry, i, mode)).join("");
  } catch (e) {
    console.warn(`hall of fame (${mode}) failed`, e);
    list.innerHTML = `<li class="hof-empty">Erro ao carregar.</li>`;
  }
}

async function load() {
  await Promise.all([
    loadColumn("/curators/hall-of-fame-votes", "hof-list-votes",  "votes",  "Ainda ninguém aqui — os primeiros votos estão chegando."),
    loadColumn("/curators/hall-of-fame",       "hof-list-streak", "streak", "Ainda ninguém aqui — as primeiras ofensivas estão começando agora."),
  ]);
}

window.addEventListener("DOMContentLoaded", load);
