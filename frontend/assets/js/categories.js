/*
 * categories.js — Categorias em desenvolvimento (voting).
 * Fetches GET /api/categories/proposals with counts + my_voted.
 * Toggles vote via POST /api/categories/proposals/{id}/vote — requires
 * authenticated user with email_verified.
 */
import { API, apiFetch, auth, onAuthReady, mountAuthNav } from "./auth-lib.js";

mountAuthNav();

// Simple lucide-style SVGs keyed by icon slug. Kept inline so we don't ship
// yet another dependency for a single page.
const ICONS = {
  podcast: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a5 5 0 0 0-5 5v6a5 5 0 0 0 10 0V7a5 5 0 0 0-5-5z"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/></svg>`,
  music:   `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
  gamepad: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 12h4M8 10v4"/><circle cx="15" cy="12" r="1.5" fill="currentColor"/><circle cx="18" cy="10" r="1.5" fill="currentColor"/><rect x="2" y="6" width="20" height="12" rx="4"/></svg>`,
  comics:  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 12h18M12 3v18"/></svg>`,
  poem:    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h14v16H5z"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="13" y2="16"/></svg>`,
  essay:   `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v16H4z"/><line x1="7" y1="8" x2="17" y2="8"/><line x1="7" y1="12" x2="17" y2="12"/><line x1="7" y1="16" x2="13" y2="16"/></svg>`,
  brush:   `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3l4 4-8 8-4-4z"/><path d="M9 11l-6 6a2 2 0 0 0 3 3l6-6"/><path d="M6 20l-2 2"/></svg>`,
  spray:   `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="8" height="12" rx="1"/><path d="M12 8V4h4v2"/><circle cx="6" cy="4" r="1"/><circle cx="4" cy="8" r="1"/><circle cx="20" cy="6" r="1"/></svg>`,
  mask:    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4c8 0 16 0 16 0v10a6 6 0 0 1-12 0V6"/><circle cx="9" cy="10" r="1.2" fill="currentColor"/><circle cx="15" cy="10" r="1.2" fill="currentColor"/><path d="M9 14c1 1.5 4 1.5 6 0"/></svg>`,
  statue:  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="3"/><path d="M8 20l1-8h6l1 8"/><line x1="6" y1="20" x2="18" y2="20"/></svg>`,
};

function esc(s) { return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m])); }

function fmt(n) { return typeof n === "number" ? n.toLocaleString("pt-BR") : "0"; }

let _state = { proposals: [], myVoted: new Set(), me: null, emailVerified: false };

async function loadProposals() {
  const grid = document.getElementById("cat-grid-soon");
  if (!grid) return;
  try {
    const r = await apiFetch("/categories/proposals");
    if (!r.ok) throw new Error("http_" + r.status);
    const data = await r.json();
    _state.proposals = data.results || [];
    _state.myVoted = new Set(data.my_voted || []);
    render();
  } catch (e) {
    console.warn("proposals load failed", e);
    grid.innerHTML = `<div class="cat-grid__error">Não foi possível carregar as categorias. Tente novamente em alguns instantes.</div>`;
  }
}

function render() {
  const grid = document.getElementById("cat-grid-soon");
  if (!grid) return;
  grid.innerHTML = _state.proposals.map((p) => {
    const voted = _state.myVoted.has(p.id);
    const icon = ICONS[p.icon] || ICONS.essay;
    return `
      <div class="cat-card cat-card--soon" data-testid="cat-card-${p.id}">
        <div class="cat-card__art cat-card__art--soon" aria-hidden="true">${icon}</div>
        <div class="cat-card__body">
          <span class="cat-card__badge">Em breve</span>
          <h3>${esc(p.name)}</h3>
          <p>${esc(p.blurb)}</p>
          <div class="cat-vote" data-testid="cat-vote-row-${p.id}">
            <button type="button" class="cat-vote-btn ${voted ? 'is-voted' : ''}" data-proposal="${p.id}" data-testid="cat-vote-btn-${p.id}" aria-pressed="${voted}">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="${voted ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
              <span>${voted ? "Votado" : "Votar"}</span>
            </button>
            <span class="cat-vote-count" data-testid="cat-vote-count-${p.id}">${fmt(p.votes || 0)} voto${(p.votes === 1) ? "" : "s"}</span>
          </div>
        </div>
      </div>`;
  }).join("");

  // Wire up buttons — behavior depends on auth state.
  grid.querySelectorAll("[data-proposal]").forEach((btn) => {
    btn.addEventListener("click", () => handleVote(btn));
  });
}

async function handleVote(btn) {
  const pid = btn.dataset.proposal;
  if (!_state.me) {
    toast("Entre com sua conta para votar. As decisões da Karaboudjan são democráticas.", { danger: false });
    return;
  }
  if (!_state.emailVerified) {
    toast("Confirme seu email antes de votar em novas categorias.", { danger: true });
    return;
  }
  btn.disabled = true;
  try {
    const r = await apiFetch(`/categories/proposals/${encodeURIComponent(pid)}/vote`, { method: "POST" });
    if (!r.ok) {
      if (r.status === 403) toast("Confirme seu email antes de votar.", { danger: true });
      else toast("Não foi possível registrar seu voto.", { danger: true });
      return;
    }
    const data = await r.json();
    // Update local state
    if (data.voted) _state.myVoted.add(pid); else _state.myVoted.delete(pid);
    const p = _state.proposals.find((x) => x.id === pid);
    if (p) p.votes = data.votes;
    render();
  } catch (e) {
    console.warn("vote toggle failed", e);
    toast("Erro de rede — tente novamente.", { danger: true });
  } finally {
    btn.disabled = false;
  }
}

function toast(msg, { danger = false } = {}) {
  let el = document.getElementById("cat-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "cat-toast";
    el.className = "cat-toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.toggle("cat-toast--danger", danger);
  el.classList.add("cat-toast--show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("cat-toast--show"), 3800);
}

// Wait for auth to resolve before rendering — so we know if we should show
// the votes as active or dimmed.
onAuthReady(async (u) => {
  _state.me = u;
  if (u) {
    try {
      _state.emailVerified = !!u.emailVerified;
    } catch { _state.emailVerified = false; }
  }
  await loadProposals();
});
