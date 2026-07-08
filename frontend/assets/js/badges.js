/*
 * badges.js — Karaboudjan badge helpers.
 *
 * - BADGE_ICONS: id → inline SVG (Feather-style, monochrome, ~14×14).
 * - badgeInlineHTML(badgeId, opts): tiny badge chip shown next to a user's
 *   name (matches the verified/curator badge visual language).
 * - mountBadgesSection(container, username, isSelf): renders the badges
 *   grid + "display next to my name" picker for /pages/profile.html.
 */
import { apiFetch, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";

// SVG catalog — kept as constants so we can preload them. All icons use
// stroke=currentColor and stay monochrome — the chip color comes from the
// wrapper class (see minha-estante.css / style.css).
const SVG = {
  "pen":         `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="M2 2l7.586 7.586"/><circle cx="11" cy="11" r="2"/></svg>`,
  "quill":       `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20l-8-8"/><path d="M4 20c2-8 6-14 16-16-2 12-8 16-16 16z"/></svg>`,
  "book-open":   `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`,
  "bookmark":    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`,
  "library":     `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v16"/><path d="M8 4v16"/><rect x="12" y="4" width="8" height="16" rx="1"/></svg>`,
  "folder-plus": `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`,
  "folder-heart":`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><path d="M12 17l-2.5-2.5a2 2 0 1 1 2.5-3 2 2 0 1 1 2.5 3z"/></svg>`,
  "users":       `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  "megaphone":   `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l18-8v18l-18-8z"/><path d="M11 15v6H7v-6"/></svg>`,
  "heart-book":  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v16h14"/><path d="M18 8l-2 2 2 2 2-2z"/><path d="M12 12l-1.5-1.5a1.5 1.5 0 1 1 1.5-2 1.5 1.5 0 1 1 1.5 2z"/></svg>`,
  "trophy":      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21h8"/><path d="M12 17v4"/><path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 4h3v3a3 3 0 0 1-3 3"/><path d="M7 4H4v3a3 3 0 0 0 3 3"/></svg>`,
};

export const BADGE_ICONS = SVG;

/**
 * Render an inline badge chip. Used inline next to display name.
 * Returns "" for unknown ids so callers can safely concat.
 */
export function badgeInlineHTML(badgeId, opts = {}) {
  if (!badgeId) return "";
  if (badgeId === "verified") return `<span class="verified-badge verified-badge--inline" title="${opts.title || 'Verificado'}">${VERIFIED_SVG}</span>`;
  if (badgeId === "curator")  return `<span class="curator-badge curator-badge--inline" title="${opts.title || 'Curador oficial'}">${CURATOR_SVG}</span>`;
  const svg = SVG[BADGE_ICON_BY_ID[badgeId] || ""];
  if (!svg) return "";
  const label = BADGE_LABEL_BY_ID[badgeId] || "";
  const title = opts.title || label;
  return `<span class="karaboudjan-badge karaboudjan-badge--inline" title="${title}" data-badge-id="${badgeId}">${svg}</span>`;
}

// Populated after catalog fetch — falls back to hardcoded map for offline
// scenarios. Kept in sync with backend/badges.py::BADGES.
const BADGE_ICON_BY_ID = {
  first_post: "pen", creator_5: "quill", creator_25: "book-open",
  saver_10: "bookmark", saver_50: "library",
  collector_1: "folder-plus", collector_5: "folder-heart",
  follower_10: "users", follower_100: "megaphone",
  book_lover: "heart-book",
  streak_hunter: "trophy",
};
const BADGE_LABEL_BY_ID = {
  first_post: "Estreante", creator_5: "Escritor(a)", creator_25: "Voz da casa",
  saver_10: "Colecionador(a)", saver_50: "Bibliomaníaco(a)",
  collector_1: "Primeira coleção", collector_5: "Organizador(a)",
  follower_10: "Comunidade", follower_100: "Influente",
  book_lover: "Amante de livros",
  streak_hunter: "Colecionador de Conquistas",
  verified: "Verificado", curator: "Curador oficial",
};

// Module-level render state so collapse/expand/pagination don't re-fetch.
const PAGE_SIZE = 12;
const PREVIEW_COUNT = 4;   // shown when collapsed
const MAX_DISPLAYED = 2;   // matches backend MAX_DISPLAYED_BADGES
let _state = {
  container: null,
  username: null,
  isSelf: false,
  catalog: [],
  unlocked: new Set(),
  displayed: new Set(),   // multi-select: up to MAX_DISPLAYED badge ids
  displayedOrder: [],     // insertion order for FIFO drop when at cap
  counts: {},
  expanded: false,
  page: 1,
};

function badgeCardHTML(b, state) {
  const isUnlocked = state.unlocked.has(b.id);
  const isSelected = state.displayed.has(b.id);
  const isRare = !!b.rare;
  const cur = state.counts[b.kind] || 0;
  const thr = b.threshold || 0;
  // Previous snapshot lets us render the OLD number first and animate it
  // up to `cur` — creates the Duolingo/Reddit dopamine moment when the
  // number ticks upward. Missing prev (first visit) → start at cur.
  const prev = state.prevCounts && state.prevCounts[b.kind];
  const startVal = Number.isFinite(prev) && prev < cur ? prev : cur;
  const shouldAnimate = state.isSelf && startVal < cur;
  const wasUnlocked = state.prevUnlocked && state.prevUnlocked.has(b.id);
  const isNewlyUnlocked = state.isSelf && isUnlocked && !wasUnlocked;
  const iconSvg = b.id === "verified" ? VERIFIED_SVG
                : b.id === "curator" ? CURATOR_SVG
                : (SVG[b.icon] || SVG.bookmark);
  const progress = thr > 0
    ? `<div class="kb-badge__progress"><span data-count-up${shouldAnimate ? ` data-from="${startVal}" data-to="${Math.min(cur, thr)}"` : ""}>${Math.min(startVal, thr)}</span> / ${thr}</div>`
    : "";
  const actionBtn = state.isSelf && isUnlocked
    ? `<button type="button" class="kb-badge__action ${isSelected ? 'is-selected' : ''}" data-badge-id="${b.id}" data-testid="badge-display-${b.id}">${isSelected ? "Exibindo" : "Exibir"}</button>`
    : "";
  // "Compartilhar" só aparece em conquistas próprias E desbloqueadas. Fica
  // sutil ao lado do "Exibir" — a conquista já é o herói do card.
  const shareBtn = state.isSelf && isUnlocked
    ? `<button type="button" class="kb-badge__share" data-badge-id="${b.id}" data-testid="badge-share-${b.id}" aria-label="Compartilhar conquista ${escapeHTML(b.name)}" title="Compartilhar">
         <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.59 13.51l6.83 3.98"/><path d="M15.41 6.51L8.59 10.49"/></svg>
       </button>`
    : "";
  // Confete: renderizado como camada absoluta sobre o card recém-desbloqueado.
  // 8 partículas douradas em ângulos distintos — CSS-only via keyframes com
  // delay staggered. Some após 1.6s. `aria-hidden` porque é puro efeito visual.
  const confetti = isNewlyUnlocked
    ? `<span class="kb-badge__confetti" aria-hidden="true">
         ${Array.from({ length: 8 }, (_, i) => `<i style="--i:${i}"></i>`).join("")}
       </span>`
    : "";
  // Rare pill — only shown when unlocked so it's a reward reveal, not a spoiler.
  const rarePill = isRare && isUnlocked
    ? `<span class="kb-badge__rare-pill" data-testid="badge-rare-pill-${b.id}" aria-label="Conquista rara">RARO</span>`
    : "";
  const rareShine = isRare && isUnlocked
    ? `<span class="kb-badge__shine" aria-hidden="true"></span>`
    : "";
  return `
    <article class="kb-badge ${isUnlocked ? 'is-unlocked' : 'is-locked'} ${isSelected ? 'is-displayed' : ''} ${isRare ? 'is-rare' : ''} ${isNewlyUnlocked ? 'is-newly-unlocked' : ''}" data-testid="badge-card-${b.id}" data-badge-name="${escapeHTML(b.name)}" data-badge-desc="${escapeHTML(b.desc)}">
      ${confetti}
      ${rareShine}
      ${rarePill}
      <div class="kb-badge__icon" aria-hidden="true">${iconSvg}</div>
      <div class="kb-badge__body">
        <h4 class="kb-badge__name">${escapeHTML(b.name)}</h4>
        <p class="kb-badge__desc">${escapeHTML(b.desc)}</p>
        ${progress}
      </div>
      <div class="kb-badge__actions">
        ${actionBtn}
        ${shareBtn}
      </div>
    </article>`;
}


/**
 * Ease-out cubic count-up animation. Reads `data-from` / `data-to` from
 * a `<span>` element and interpolates its textContent over `duration` ms.
 *
 * Respects `prefers-reduced-motion` — sets the final value instantly and
 * skips the interpolation so users with motion sensitivity still get the
 * correct final count.
 */
function animateCountUp(el, duration = 900) {
  const from = Number(el.dataset.from);
  const to = Number(el.dataset.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return;
  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) { el.textContent = String(to); return; }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    const val = Math.round(from + (to - from) * eased);
    el.textContent = String(val);
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}


/**
 * Kick off the count-up animation for every `[data-count-up]` element
 * currently inside `_state.container`. Staggers by DOM order so multiple
 * badges going up at once feel like a cascade, not a stampede.
 */
function runCountUps() {
  if (!_state.container) return;
  const targets = _state.container.querySelectorAll("[data-count-up][data-to]");
  targets.forEach((el, idx) => {
    el.classList.add("is-counting");
    setTimeout(() => animateCountUp(el, 900), 120 * idx);
    // Clean up the counting class shortly after the animation finishes so
    // subsequent renders don't re-trigger the flash effect.
    setTimeout(() => el.classList.remove("is-counting"), 900 + 120 * idx + 200);
  });
}


// ---- Local snapshot persistence ----
// We store the last-seen counts + unlocked set per user so the next render
// can diff and animate. localStorage is the right layer here — it's per
// browser, per user (via key namespace), and never round-trips to the
// backend. If localStorage is unavailable (private mode / disabled) we
// silently fall back to no animation.
const SNAPSHOT_KEY_PREFIX = "kb_badges_snap:";

function loadSnapshot(username) {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY_PREFIX + username);
    if (!raw) return null;
    const s = JSON.parse(raw);
    return {
      counts: s.counts || {},
      unlocked: new Set(s.unlocked || []),
    };
  } catch { return null; }
}

function saveSnapshot(username, counts, unlockedSet) {
  try {
    localStorage.setItem(
      SNAPSHOT_KEY_PREFIX + username,
      JSON.stringify({ counts, unlocked: Array.from(unlockedSet) })
    );
  } catch { /* quota / private mode — ignore */ }
}


function renderPanel() {
  const { container, catalog, unlocked, expanded, page, isSelf } = _state;
  if (!container) return;

  // Preview: prefer unlocked (freshly earned first) then padded with locked.
  const unlockedList = catalog.filter((b) => unlocked.has(b.id));
  const lockedList = catalog.filter((b) => !unlocked.has(b.id));
  const orderedAll = [...unlockedList, ...lockedList];

  let visible;
  let pageInfo = "";
  const totalPages = Math.max(1, Math.ceil(orderedAll.length / PAGE_SIZE));
  if (!expanded) {
    visible = orderedAll.slice(0, PREVIEW_COUNT);
  } else {
    const p = Math.min(Math.max(1, page), totalPages);
    _state.page = p;
    const start = (p - 1) * PAGE_SIZE;
    visible = orderedAll.slice(start, start + PAGE_SIZE);
    if (totalPages > 1) {
      pageInfo = `
        <div class="karaboudjan-badges__pager" data-testid="badges-pager">
          <button type="button" class="kb-pager-btn" data-role="prev-page" ${p <= 1 ? "disabled" : ""} data-testid="badges-prev">←</button>
          <span class="kb-pager-info" data-testid="badges-page-info">${p} / ${totalPages}</span>
          <button type="button" class="kb-pager-btn" data-role="next-page" ${p >= totalPages ? "disabled" : ""} data-testid="badges-next">→</button>
        </div>`;
    }
  }

  const cards = visible.map((b) => badgeCardHTML(b, _state)).join("");

  const displayNote = isSelf && expanded
    ? `<p class="karaboudjan-badges__note" data-testid="badges-note">Você pode escolher até <strong>2 conquistas</strong> para exibir junto do seu nome. Clique em <strong>Exibir</strong> em qualquer conquista desbloqueada.</p>`
    : "";

  // Reorder tray — only when self, expanded, and >=2 badges are on display.
  // Lets the user drag-swap the order the chips appear next to @username.
  const orderTray = (isSelf && expanded && _state.displayedOrder.length >= 2)
    ? renderOrderTray(_state.displayedOrder, catalog)
    : "";

  const arrowSvg = expanded
    ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 15l-6-6-6 6"/></svg>`
    : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;

  container.innerHTML = `
    <div class="karaboudjan-badges ${expanded ? "is-expanded" : "is-collapsed"}" data-testid="badges-panel">
      <button type="button" class="karaboudjan-badges__head" data-role="toggle-expand" data-testid="badges-toggle" aria-expanded="${expanded}">
        <div class="karaboudjan-badges__head-text">
          <h3>Conquistas</h3>
          <span class="karaboudjan-badges__count" data-testid="badges-count">${unlocked.size} de ${catalog.length}</span>
        </div>
        <span class="karaboudjan-badges__chevron" aria-hidden="true">${arrowSvg}</span>
      </button>
      ${displayNote}
      ${orderTray}
      <div class="karaboudjan-badges__grid" data-testid="badges-grid">${cards}</div>
      ${pageInfo}
    </div>`;

  wireInteractions();
}

function renderOrderTray(displayedOrder, catalog) {
  const catalogById = Object.fromEntries(catalog.map((b) => [b.id, b]));
  const items = displayedOrder.map((bid, idx) => {
    const b = catalogById[bid];
    if (!b) return "";
    const iconSvg = bid === "verified" ? VERIFIED_SVG
                  : bid === "curator"  ? CURATOR_SVG
                  : (SVG[b.icon] || SVG.bookmark);
    return `
      <div class="kb-order-tray__item" draggable="true" data-bid="${bid}" data-idx="${idx}" data-testid="badge-order-item-${bid}">
        <span class="kb-order-tray__handle" aria-hidden="true">☰</span>
        <span class="kb-order-tray__icon" aria-hidden="true">${iconSvg}</span>
        <span class="kb-order-tray__name">${escapeHTML(b.name)}</span>
      </div>`;
  }).join("");
  return `
    <div class="kb-order-tray" data-testid="badge-order-tray">
      <span class="kb-order-tray__label">Ordem de exibição:</span>
      <div class="kb-order-tray__items">${items}</div>
      <span class="kb-order-tray__hint" aria-hidden="true">arraste para reordenar</span>
    </div>`;
}

function wireOrderTray() {
  const { container, isSelf } = _state;
  if (!isSelf) return;
  const tray = container.querySelector('[data-testid="badge-order-tray"]');
  if (!tray) return;
  const items = tray.querySelectorAll(".kb-order-tray__item");
  let draggedBid = null;

  items.forEach((item) => {
    item.addEventListener("dragstart", (e) => {
      draggedBid = item.dataset.bid;
      item.classList.add("is-dragging");
      try {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", draggedBid);
      } catch { /* noop */ }
    });
    item.addEventListener("dragend", () => {
      item.classList.remove("is-dragging");
      items.forEach((t) => t.classList.remove("is-drop-target"));
      draggedBid = null;
    });
    item.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (!draggedBid || item.dataset.bid === draggedBid) return;
      item.classList.add("is-drop-target");
    });
    item.addEventListener("dragleave", () => item.classList.remove("is-drop-target"));
    item.addEventListener("drop", async (e) => {
      e.preventDefault();
      item.classList.remove("is-drop-target");
      const targetBid = item.dataset.bid;
      if (!draggedBid || targetBid === draggedBid) return;

      const order = [..._state.displayedOrder];
      const from = order.indexOf(draggedBid);
      const to = order.indexOf(targetBid);
      if (from < 0 || to < 0) return;
      order.splice(from, 1);
      order.splice(to, 0, draggedBid);

      // Optimistic update
      const prev = _state.displayedOrder;
      _state.displayed = new Set(order);
      _state.displayedOrder = order;
      renderPanel();

      const r = await apiFetch("/badges/display", {
        method: "POST",
        body: JSON.stringify({ mode: "set", badge_ids: order }),
      });
      if (!r.ok) {
        _state.displayed = new Set(prev);
        _state.displayedOrder = prev;
        renderPanel();
      }
    });
  });
}

function wireInteractions() {
  const { container, isSelf } = _state;
  const toggle = container.querySelector('[data-role="toggle-expand"]');
  if (toggle) {
    toggle.addEventListener("click", () => {
      _state.expanded = !_state.expanded;
      _state.page = 1;
      renderPanel();
    });
  }
  container.querySelectorAll('[data-role="prev-page"]').forEach((b) => b.addEventListener("click", () => {
    _state.page = Math.max(1, _state.page - 1);
    renderPanel();
  }));
  container.querySelectorAll('[data-role="next-page"]').forEach((b) => b.addEventListener("click", () => {
    _state.page = _state.page + 1;
    renderPanel();
  }));
  if (isSelf) {
    wireDisplayButtons();
    wireOrderTray();
    wireShareButtons();
  }
}

function wireShareButtons() {
  const { container, username } = _state;
  container.querySelectorAll(".kb-badge__share").forEach((btn) => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const bid = btn.dataset.badgeId;
      const card = btn.closest(".kb-badge");
      const badgeName = card?.dataset.badgeName || bid;
      const badgeDesc = card?.dataset.badgeDesc || "";
      btn.disabled = true;
      try {
        const { openShareBadgeModal } = await import("./share-badge-modal.js");
        await openShareBadgeModal({ username, badgeId: bid, badgeName, badgeDesc });
      } finally {
        btn.disabled = false;
      }
    });
  });
}

/**
 * Renders the full "Conquistas" panel inside `container`. Fetches:
 *   - GET /badges/catalog
 *   - GET /badges/me (if isSelf)
 *   - GET /users/{username}/badges (if !isSelf)
 * When isSelf, adds a "Exibir junto do meu nome" picker.
 */
export async function mountBadgesSection(container, username, isSelf) {
  if (!container) return;
  container.innerHTML = `<div class="karaboudjan-badges__loading" data-testid="badges-loading">Carregando conquistas…</div>`;

  const [catRes, meRes] = await Promise.all([
    apiFetch("/badges/catalog"),
    isSelf ? apiFetch("/badges/me") : apiFetch(`/users/${encodeURIComponent(username)}/badges`),
  ]);
  if (!catRes.ok || !meRes.ok) {
    container.innerHTML = `<div class="karaboudjan-badges__empty">Não foi possível carregar as conquistas.</div>`;
    return;
  }
  const { results: catalog } = await catRes.json();
  const meData = await meRes.json();

  // Normalise displayed → always a list of ≤ MAX_DISPLAYED. Handles both
  // legacy `displayed` (single id) and new `displayed_badges` (list).
  let displayedList = [];
  if (Array.isArray(meData.displayed_badges) && meData.displayed_badges.length) {
    displayedList = meData.displayed_badges.filter(Boolean).slice(0, MAX_DISPLAYED);
  } else if (meData.displayed) {
    displayedList = [meData.displayed];
  }

  // Diff against the last snapshot (same user, same browser) so we can
  // animate counts that went up and highlight badges that just unlocked.
  // Only the owner ("me") sees this — visiting someone else's profile
  // always renders the current snapshot statically.
  const snapshot = isSelf ? loadSnapshot(username) : null;

  _state = {
    container,
    username,
    isSelf,
    catalog,
    unlocked: new Set(meData.unlocked || []),
    displayed: new Set(displayedList),
    displayedOrder: [...displayedList],
    counts: meData.counts || {},
    prevCounts: snapshot ? snapshot.counts : null,
    prevUnlocked: snapshot ? snapshot.unlocked : null,
    expanded: false,
    page: 1,
  };
  renderPanel();
  if (isSelf) {
    runCountUps();
    // Persist the fresh snapshot so the NEXT visit can diff against it.
    saveSnapshot(username, _state.counts, _state.unlocked);
    // Point prev* to the CURRENT state so subsequent renders (pagination /
    // expand-collapse) see nothing changed → confetti + count-up + pop
    // won't re-fire during this session. The animations are a first-render
    // reward event, not perpetual.
    _state.prevCounts = { ..._state.counts };
    _state.prevUnlocked = new Set(_state.unlocked);
  }
}

function wireDisplayButtons() {
  const { container } = _state;
  container.querySelectorAll(".kb-badge__action").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const bid = btn.dataset.badgeId;
      const wasSelected = _state.displayed.has(bid);

      // Optimistic UI update. Local state mirrors the FIFO cap logic on
      // the backend so what the user sees is exactly what will persist.
      let optimistic = [..._state.displayedOrder];
      if (wasSelected) {
        optimistic = optimistic.filter((id) => id !== bid);
      } else {
        optimistic.push(bid);
        if (optimistic.length > MAX_DISPLAYED) {
          optimistic = optimistic.slice(-MAX_DISPLAYED);
        }
      }
      _state.displayed = new Set(optimistic);
      _state.displayedOrder = optimistic;

      // Reflect in DOM without a full re-render (snappier). We update ALL
      // action buttons (not just the clicked one) because a FIFO drop may
      // have deselected a previously-selected badge on another card.
      container.querySelectorAll(".kb-badge__action").forEach((b) => {
        const id = b.dataset.badgeId;
        const nowSel = _state.displayed.has(id);
        b.classList.toggle("is-selected", nowSel);
        b.textContent = nowSel ? "Exibindo" : "Exibir";
        b.closest(".kb-badge")?.classList.toggle("is-displayed", nowSel);
      });

      btn.disabled = true;
      // Backend supports "toggle" mode natively for a single badge_id.
      const r = await apiFetch("/badges/display", {
        method: "POST",
        body: JSON.stringify({ mode: "toggle", badge_id: bid }),
      });
      btn.disabled = false;
      if (!r.ok) {
        // Roll back on failure and re-render authoritative state.
        renderPanel();
        return;
      }
      // Sync with server's authoritative response (handles edge cases like
      // stale unlocked state or concurrent requests from another tab).
      try {
        const data = await r.json();
        const server = Array.isArray(data.displayed_badges) ? data.displayed_badges : [];
        _state.displayed = new Set(server);
        _state.displayedOrder = server;
      } catch {
        /* ignore parse errors; optimistic view already applied */
      }
    });
  });
}

function escapeHTML(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]));
}
