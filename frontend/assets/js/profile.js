/*
 * profile.js — public user profile with reading lists (Phase C).
 */
import { auth, apiFetch, API, mountAuthNav, VERIFIED_SVG, CURATOR_SVG, actionCodeSettings } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { badgeInlineHTML, mountBadgesSection } from "./badges.js";
import {
  getFirestore, doc, getDoc,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { app as fbApp } from "./auth-lib.js";

mountAuthNav();

const db = getFirestore(fbApp);

const params = new URLSearchParams(window.location.search);
let username = params.get("u");

const container = document.getElementById("profile-container");
const loading = document.getElementById("loading");
const notfound = document.getElementById("notfound");
const empty = document.getElementById("profile-empty");
const tabsEl = document.getElementById("lists-tabs");
const contentEl = document.getElementById("lists-content");

const LIST_META = [
  { key: "read",    label: "Já li" },
  { key: "reading", label: "Lendo" },
  { key: "want",    label: "Quero ler" },
  { key: "dropped", label: "Parei" },
];

async function fetchBook(bookId) {
  try {
    const snap = await getDoc(doc(db, "books", bookId));
    if (snap.exists()) return { id: snap.id, ...snap.data() };
  } catch { /* fall through to OL fallback */ }
  return null;
}

// Batch-fetch book metadata (with Open Library fallback) for the shelf grid.
// The `/books/snapshots` endpoint already merges local Firestore data with
// OL details for OL-native ids that were never posted on Karaboudjan.
async function fetchBooksBatch(bookIds) {
  if (!bookIds || !bookIds.length) return {};
  const chunk = bookIds.slice(0, 60);
  try {
    const r = await fetch(`${API}/books/snapshots?ids=${encodeURIComponent(chunk.join(","))}`);
    if (!r.ok) return {};
    const data = await r.json();
    return data.books || {};
  } catch { return {}; }
}

const SHELF_PAGE_SIZE = 8;
const shelfPage = {}; // { read: 1, reading: 1, ... }

async function renderLists(lists) {
  const anyVisible = Object.values(lists).some((v) => Array.isArray(v));
  if (!anyVisible) { tabsEl.hidden = true; contentEl.innerHTML = ""; return; }
  empty.hidden = true;

  // Compute counts and pick first available list as default active
  let activeKey = null;
  const buttons = LIST_META.map((m) => {
    const val = lists[m.key];
    if (val == null) return null;
    if (activeKey === null) activeKey = m.key;
    return `<button class="profile-lists-tab" data-list="${m.key}" data-testid="profile-tab-${m.key}">${m.label}<span class="profile-lists-tab__count">${val.length}</span></button>`;
  }).filter(Boolean).join("");
  tabsEl.innerHTML = buttons;
  tabsEl.hidden = false;

  async function showList(listKey) {
    tabsEl.querySelectorAll(".profile-lists-tab").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.list === listKey);
    });
    const val = lists[listKey];
    if (val == null) {
      contentEl.innerHTML = `<div class="profile-list-private" data-testid="list-private">Esta lista está privada.</div>`;
      return;
    }
    if (val.length === 0) {
      contentEl.innerHTML = `<div class="profile-list-private">Nada por aqui ainda.</div>`;
      return;
    }
    if (!shelfPage[listKey]) shelfPage[listKey] = 1;
    const totalPages = Math.max(1, Math.ceil(val.length / SHELF_PAGE_SIZE));
    if (shelfPage[listKey] > totalPages) shelfPage[listKey] = totalPages;
    const currentPage = shelfPage[listKey];
    const start = (currentPage - 1) * SHELF_PAGE_SIZE;
    const pageItems = val.slice(start, start + SHELF_PAGE_SIZE);

    contentEl.innerHTML = `
      <div class="profile-books" data-testid="profile-books"></div>
      ${val.length > SHELF_PAGE_SIZE ? `
        <nav class="profile-books__pager" data-testid="shelf-pager-${listKey}" aria-label="Paginação da estante">
          <button class="pager-btn" data-role="prev" ${currentPage === 1 ? "disabled" : ""} data-testid="shelf-prev-${listKey}">← Anterior</button>
          <span class="pager-info" data-testid="shelf-info-${listKey}">Página ${currentPage} de ${totalPages}</span>
          <button class="pager-btn" data-role="next" ${currentPage === totalPages ? "disabled" : ""} data-testid="shelf-next-${listKey}">Próxima →</button>
        </nav>
      ` : ""}
    `;
    const grid = contentEl.querySelector(".profile-books");
    // Batch snapshot fetch (falls back to Open Library for OL-native ids
    // that aren't in the local Firestore `books` collection).
    const snapshots = await fetchBooksBatch(pageItems.map((b) => b.book_id));
    for (const b of pageItems) {
      const snap = snapshots[b.book_id];
      const book = snap
        ? {
            id: b.book_id,
            name: snap.name || "",
            cover: snap.cover_image || "",
          }
        : await fetchBook(b.book_id); // legacy fallback (local Firestore only)
      if (!book) continue;
      const bookHref = window.location.pathname.startsWith("/pages/")
        ? `book.html?id=${encodeURIComponent(book.id)}`
        : `pages/book.html?id=${encodeURIComponent(book.id)}`;
      const cover = book.cover
        ? `background-image:url('${book.cover.startsWith('/api/') ? book.cover : proxied(book.cover, {w:300,q:80})}')`
        : "";
      const item = document.createElement("a");
      item.className = "profile-book";
      item.href = bookHref;
      item.setAttribute("data-testid", `profile-book-${book.id}`);
      item.innerHTML = `
        <div class="profile-book__cover" style="${cover}"></div>
        <div class="profile-book__title">${book.name || "Sem título"}</div>
      `;
      grid.appendChild(item);
    }
    // Wire pager buttons
    contentEl.querySelectorAll(".profile-books__pager .pager-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.role === "prev") shelfPage[listKey] = Math.max(1, currentPage - 1);
        else                             shelfPage[listKey] = Math.min(totalPages, currentPage + 1);
        showList(listKey);
        contentEl.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  tabsEl.querySelectorAll(".profile-lists-tab").forEach((b) => {
    b.addEventListener("click", () => showList(b.dataset.list));
  });
  await showList(activeKey);
}

function renderMilestone(p) {
  const el = document.getElementById("profile-milestone");
  if (!el) return;
  const c = Number(p.follower_count || 0);
  const tiers = [
    { min: 10000, label: "10 mil seguidores", emoji: "🚀" },
    { min: 1000,  label: "1000 seguidores",   emoji: "🏆" },
    { min: 500,   label: "500 seguidores",    emoji: "✨" },
    { min: 100,   label: "100 seguidores",    emoji: "🌟" },
    { min: 10,    label: "10 seguidores",     emoji: "🌱" },
  ];
  const t = tiers.find((x) => c >= x.min);
  const parts = [];
  if (t) {
    const year = new Date().getFullYear();
    parts.push(`${t.emoji} ${t.label} desde ${year}`);
  }
  // Publication streak now lives in the profile-stats row (renderProfileStats),
  // so we don't duplicate it here.
  if (parts.length === 0) { el.hidden = true; return; }
  el.innerHTML = parts.join(" &nbsp;·&nbsp; ");
  el.hidden = false;
}

/**
 * Render the three public stat pills at the top of the profile:
 *   🔥 streak de acesso · ❤ votos totais · 📝 semanas publicando (curador)
 * Empty stats stay hidden so brand-new profiles look clean instead of
 * a row of zeros.
 */
function renderProfileStats(p) {
  const wrap = document.getElementById("profile-stats");
  if (!wrap) return;
  const streakEl = document.getElementById("profile-stat-streak");
  const votesEl  = document.getElementById("profile-stat-votes");
  const postsEl  = document.getElementById("profile-stat-posts-streak");

  const streak = Number(p.access_streak_current || 0);
  if (streak > 0) {
    document.getElementById("profile-stat-streak-value").textContent = streak;
    document.getElementById("profile-stat-streak-label").textContent = streak === 1 ? "dia" : "dias";
    const best = Number(p.access_streak_longest || streak);
    streakEl.title = `Sequência de acesso · recorde: ${best} ${best === 1 ? "dia" : "dias"}.`;
    streakEl.hidden = false;
  } else {
    streakEl.hidden = true;
  }

  const votes = Number(p.author_vote_score || 0);
  if (votes !== 0) {
    const arrow = votes < 0 ? "▼" : "▲";
    const iconEl = votesEl.querySelector(".profile-stat__icon");
    if (iconEl) iconEl.textContent = arrow;
    votesEl.classList.toggle("profile-stat--negative", votes < 0);
    document.getElementById("profile-stat-votes-value").textContent = votes;
    votesEl.hidden = false;
  } else {
    votesEl.hidden = true;
  }

  const postsStreak = Number(p.posts_streak_weeks || 0);
  if (p.is_curator && postsStreak > 0) {
    document.getElementById("profile-stat-posts-streak-value").textContent = postsStreak;
    document.getElementById("profile-stat-posts-streak-label").textContent = postsStreak === 1 ? "sem." : "sem.";
    postsEl.href = `curator.html?u=${encodeURIComponent(p.username || "")}`;
    postsEl.title = `Sequência de publicação · melhor: ${p.posts_streak_best || postsStreak} semanas. Clique para ver o histórico.`;
    postsEl.hidden = false;
  } else {
    postsEl.hidden = true;
  }

  wrap.hidden = streakEl.hidden && votesEl.hidden && postsEl.hidden;
}

/**
 * Aviso de e-mail não verificado — reaproveita o visual dos banners da Home
 * (`home-alert home-alert--warning`) mas fica ancorado dentro do perfil,
 * acima das ações. Idempotente: pintar 2x não duplica.
 */
async function renderProfileVerifyBanner() {
  const u = auth.currentUser;
  if (!u || u.emailVerified) return;
  const anchor = document.querySelector(".profile-info");
  if (!anchor) return;
  if (anchor.querySelector('[data-testid="profile-verify-banner"]')) return;

  const wrap = document.createElement("div");
  wrap.className = "home-alert home-alert--warning profile-verify-banner";
  wrap.dataset.testid = "profile-verify-banner";
  wrap.innerHTML = `
    <div class="home-alert__icon" aria-hidden="true">✉︎</div>
    <div class="home-alert__body">
      <div class="home-alert__title">Verifique seu e-mail</div>
      <div class="home-alert__msg">
        Sua conta está criada, mas o e-mail <strong>${(u.email || "").replace(/[<>&"']/g, "")}</strong> ainda não foi verificado.
        Algumas ações (comentar, publicar, salvar) exigem verificação.
      </div>
    </div>
    <div class="home-alert__actions">
      <button type="button" class="home-alert__btn" data-testid="profile-verify-resend">Reenviar e-mail</button>
      <button type="button" class="home-alert__close" data-testid="profile-verify-close" aria-label="Fechar">×</button>
    </div>
  `;
  // Insere logo antes do bloco de ações — visível no topo do perfil.
  const actions = anchor.querySelector(".profile-actions");
  if (actions) anchor.insertBefore(wrap, actions);
  else anchor.appendChild(wrap);

  wrap.querySelector('[data-testid="profile-verify-resend"]').addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "Enviando…";
    try {
      const { sendEmailVerification } = await import(
        "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js"
      );
      await sendEmailVerification(u, actionCodeSettings);
      btn.textContent = "Enviado ✓";
    } catch {
      btn.textContent = "Erro. Tente de novo.";
      btn.disabled = false;
    }
  });
  wrap.querySelector('[data-testid="profile-verify-close"]').addEventListener("click", () => wrap.remove());
}


async function renderFollowActions(p, viewerUid) {
  const actions = document.querySelector(".profile-actions");
  const followBtn = document.getElementById("follow-btn");
  const editBtn = document.getElementById("edit-profile-btn");
  const blockBtn = document.getElementById("block-btn");
  if (!actions || !followBtn || !editBtn) return;

  // Not signed in → nothing to show
  if (!viewerUid) { actions.hidden = true; return; }
  actions.hidden = false;

  // Own profile → show "Editar perfil" + "Compartilhar ofensiva" (if streak)
  if (viewerUid === p.uid) {
    editBtn.hidden = false;
    followBtn.hidden = true;
    if (blockBtn) blockBtn.hidden = true;
    // E-mail não verificado? Renderiza o mesmo banner amarelo da Home,
    // acima do bloco de ações — só o próprio usuário vê no seu perfil.
    renderProfileVerifyBanner();
    // Inject the "Compartilhar minha ofensiva" button, but only when there
    // IS a streak worth bragging about. Zero-day profiles stay clean.
    if (Number(p.access_streak_current || 0) > 0 || Number(p.access_streak_longest || 0) > 0) {
      let shareBtn = document.getElementById("share-streak-btn");
      if (!shareBtn) {
        shareBtn = document.createElement("button");
        shareBtn.type = "button";
        shareBtn.id = "share-streak-btn";
        shareBtn.className = "follow-btn follow-btn--share-streak";
        shareBtn.dataset.testid = "profile-share-streak-btn";
        shareBtn.innerHTML = `<span aria-hidden="true">🔥</span> Compartilhar ofensiva`;
        editBtn.parentElement.insertBefore(shareBtn, editBtn);
        shareBtn.addEventListener("click", async () => {
          const { openShareStreakModal } = await import("./share-streak-modal.js");
          openShareStreakModal({
            username: p.username,
            current: p.access_streak_current || 0,
            longest: p.access_streak_longest || 0,
          });
        });
      }
    }
    return;
  }

  editBtn.hidden = true;
  followBtn.hidden = false;
  followBtn.disabled = true;
  followBtn.textContent = "…";

  // Report profile button — logged-in and not own profile.
  const reportBtn = document.getElementById("report-btn");
  if (reportBtn) {
    reportBtn.hidden = false;
    reportBtn.addEventListener("click", async () => {
      const { openReportModal } = await import("./report-modal.js");
      openReportModal({
        target_kind: "user",
        target_id: p.uid,
        target_title: `@${p.username}`,
      });
    });
  }

  // Query current follow status
  try {
    const r = await apiFetch(`/follow/${encodeURIComponent(p.username)}/status`);
    if (r.ok) {
      const { following } = await r.json();
      setFollowState(followBtn, !!following);
    } else {
      setFollowState(followBtn, false);
    }
  } catch { setFollowState(followBtn, false); }

  followBtn.addEventListener("click", async () => {
    const wasFollowing = followBtn.classList.contains("is-following");
    followBtn.disabled = true;
    // Optimistic
    setFollowState(followBtn, !wasFollowing);
    bumpCounter("profile-followers", wasFollowing ? -1 : 1);
    try {
      const r = await apiFetch(`/follow/${encodeURIComponent(p.username)}`, {
        method: wasFollowing ? "DELETE" : "POST",
      });
      if (!r.ok) throw new Error(await r.text());
    } catch (e) {
      // Rollback
      setFollowState(followBtn, wasFollowing);
      bumpCounter("profile-followers", wasFollowing ? 1 : -1);
      console.warn("follow toggle failed", e);
    } finally {
      followBtn.disabled = false;
    }
  });

  // Block button — toggle Bloquear ⇄ Desbloquear in place, no redirect.
  if (blockBtn) {
    blockBtn.hidden = false;
    let blocked = false;
    try {
      const r = await apiFetch(`/users/${encodeURIComponent(p.username)}/block/status`);
      if (r.ok) blocked = !!(await r.json()).blocked;
    } catch { /* ignore */ }
    setBlockState(blockBtn, blocked);

    blockBtn.addEventListener("click", async () => {
      const isBlocking = !blockBtn.classList.contains("is-blocked");
      const { confirmDialog } = await import("./ui-modal.js");
      const ok = await confirmDialog({
        title: isBlocking ? `Bloquear @${p.username}?` : `Desbloquear @${p.username}?`,
        message: isBlocking
          ? "Ao bloquear, vocês não se verão mais na plataforma. Comentários e perfil ficam invisíveis para @" + p.username + " e vice-versa. As pessoas que vocês se seguiam permanecem preservadas — ao desbloquear, tudo volta ao normal."
          : "Ao desbloquear, seus perfis e interações voltam a ficar visíveis um pro outro. Se vocês já se seguiam antes, essa relação será mantida.",
        confirmLabel: isBlocking ? "Bloquear" : "Desbloquear",
        cancelLabel: "Cancelar",
        danger: isBlocking,
      });
      if (!ok) return;
      blockBtn.disabled = true;
      try {
        const r = await apiFetch(`/users/${encodeURIComponent(p.username)}/block`, {
          method: isBlocking ? "POST" : "DELETE",
        });
        if (r.ok) {
          setBlockState(blockBtn, isBlocking);
          // Refresh the current page so counters, feed, and follow state
          // reflect the new block state without losing context.
          setTimeout(() => window.location.reload(), 300);
        }
      } finally { blockBtn.disabled = false; }
    });
  }
}

function setBlockState(btn, isBlocked) {
  btn.classList.toggle("is-blocked", isBlocked);
  btn.textContent = isBlocked ? "Desbloquear" : "Bloquear";
  btn.setAttribute("aria-pressed", isBlocked ? "true" : "false");
}

function setFollowState(btn, following) {
  btn.disabled = false;
  btn.classList.toggle("is-following", following);
  btn.textContent = following ? "Seguindo" : "Seguir";
  btn.setAttribute("data-following", following ? "true" : "false");
}

function bumpCounter(id, delta) {
  const el = document.getElementById(id);
  if (!el) return;
  const cur = parseInt(el.textContent, 10) || 0;
  el.textContent = Math.max(0, cur + delta);
}

async function render() {
  if (!username) {
    await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
    if (!auth.currentUser) { window.location.replace("/pages/login.html"); return; }
    const r = await apiFetch("/users/me");
    if (r.ok) {
      const me = await r.json();
      if (me.username) { window.location.replace(`/pages/profile.html?u=${encodeURIComponent(me.username)}`); return; }
    }
    loading.hidden = true; notfound.hidden = false; return;
  }

  try {
    // Wait for auth before fetching so the backend can detect the viewer's
    // block relationship with this profile. Without this, /users/:u would be
    // called anonymously and the block filter would be bypassed.
    try { await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); }); }
    catch { /* ignore */ }

    const r = await apiFetch(`/users/${encodeURIComponent(username)}`);
    if (!r.ok) { loading.hidden = true; notfound.hidden = false; return; }
    const p = await r.json();

    document.getElementById("profile-name").textContent = p.name || p.username;

    // Wire counter links → followers page
    const followersLink = document.getElementById("profile-followers-link");
    const followingLink = document.getElementById("profile-following-link");
    if (followersLink) followersLink.href = `followers.html?u=${encodeURIComponent(p.username)}&mode=followers`;
    if (followingLink) followingLink.href = `followers.html?u=${encodeURIComponent(p.username)}&mode=following`;

    const handleEl = document.getElementById("profile-handle");
    // Support up to MAX_DISPLAYED (2) badges next to the handle. Backend
    // returns `displayed_badges` as an ordered list; fall back to the legacy
    // singular `displayed_badge` if the field is absent (old cached docs).
    const displayedList = Array.isArray(p.displayed_badges) && p.displayed_badges.length
      ? p.displayed_badges.slice(0, 2)
      : (p.displayed_badge ? [p.displayed_badge] : []);

    const chips = displayedList.map((bid) => {
      if (bid === "verified" && p.verified) {
        return `<span class="verified-badge verified-badge--profile" title="Perfil verificado pela curadoria" data-testid="profile-verified-badge">${VERIFIED_SVG}</span>`;
      }
      if (bid === "curator" && p.is_curator) {
        return `<span class="curator-badge curator-badge--profile" title="Curador Karaboudjan.art" data-testid="profile-curator-badge">${CURATOR_SVG}</span>`;
      }
      return badgeInlineHTML(bid);
    }).filter(Boolean);
    const chipHTML = chips.join("");
    handleEl.innerHTML = `@${p.username}${chipHTML ? " " + chipHTML : ""}`;

    document.getElementById("profile-bio").textContent = p.userbio || "";
    document.getElementById("profile-followers").textContent = p.follower_count || 0;
    document.getElementById("profile-following").textContent = p.following_count || 0;
    renderMilestone(p);
    renderProfileStats(p);

    const av = document.getElementById("profile-avatar");
    if (p.image) {
      const initial = (p.name || p.username || "?").trim().slice(0,1).toUpperCase();
      const src = p.image.startsWith("/api/") ? p.image : proxied(p.image, { w: 240, q: 82 });
      av.innerHTML = `<img src="${src}" alt="" onerror="this.remove(); this.parentElement.textContent='${initial}'" />`;
    } else {
      av.textContent = (p.name || p.username || "?").trim().slice(0,1).toUpperCase();
    }

    // Load reading lists — pass viewer uid so owner sees everything
    let viewer = "";
    try {
      await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
      if (auth.currentUser) viewer = auth.currentUser.uid;
    } catch { void 0; }

    // Follow/Edit actions
    await renderFollowActions(p, viewer);

    // If viewer has blocked this user — show a "blocked by you" banner and
    // stop rendering posts/lists/collections. Their profile shell (name,
    // avatar, counters) remains visible so viewer can unblock.
    if (p.is_blocked_by_me) {
      loading.hidden = true;
      container.hidden = false;
      const holder = document.getElementById("lists-content") || container;
      const banner = document.createElement("div");
      banner.className = "profile-blocked-banner";
      banner.dataset.testid = "profile-blocked-banner";
      banner.innerHTML = `
        <div class="profile-blocked-banner__icon" aria-hidden="true">🚫</div>
        <strong>Você bloqueou @${p.username}.</strong>
        <div class="profile-blocked-banner__hint">O conteúdo desse perfil (publicações, comentários, listas e coleções) não é exibido enquanto o bloqueio estiver ativo. Se quiser ver o que ele(a) anda compartilhando, clique em "Desbloquear" acima primeiro.</div>
      `;
      // Clear the lists tabs area entirely
      const tabsEl2 = document.getElementById("lists-tabs");
      const contentEl2 = document.getElementById("lists-content");
      if (tabsEl2) tabsEl2.hidden = true;
      if (contentEl2) { contentEl2.innerHTML = ""; contentEl2.appendChild(banner); }
      else if (holder) { holder.appendChild(banner); }
      return;
    }

    // Own profile? Load "Coleções que sigo"
    if (viewer && viewer === p.uid) {
      loadFollowedCollections();
    }

    // Public collections (visible to everyone; owner also sees private).
    loadPublicCollections(p.username, viewer && viewer === p.uid);

    // Conquistas (badges) — public panel; owner sees action buttons.
    loadBadges(p.username, !!(viewer && viewer === p.uid));

    // Widget: seus recados mais amados esta semana (top 3 wall messages).
    loadWallLoved(p.username, !!(viewer && viewer === p.uid));

    // Curator's articles — appear FIRST on curator profiles.
    if (p.is_curator) {
      loadCuratorArticles(p.username);
    }
    // Reviews de livros — mostrado para qualquer usuário que tenha
    // publicado ao menos uma recomendação (kind === 'recommendation').
    loadUserReviews(p.username);

    const listsRes = await fetch(`${API}/users/${encodeURIComponent(username)}/lists${viewer ? `?viewer=${encodeURIComponent(viewer)}` : ""}`);
    if (listsRes.ok) {
      const data = await listsRes.json();
      loading.hidden = true;
      container.hidden = false;
      await renderLists(data.lists);
    } else {
      loading.hidden = true;
      container.hidden = false;
    }
  } catch (e) {
    console.warn("profile render failed", e);
    loading.hidden = true; notfound.hidden = false;
  }
}

render();

// ---------------------------------------------------------------------------
// Curator articles — "Artigos" section shown FIRST on curator profiles.
// Paginates 5 items per page in-place (arrows update the list only).
// ---------------------------------------------------------------------------
const ARTICLES_PAGE_SIZE = 5;
const _articlesState = { items: [], page: 1 };
const _ARTICLES_PALETTE = [
  ["#24252A", "#8B2325"], ["#0f172a", "#0088A9"], ["#7c2d12", "#f59e0b"],
  ["#064e3b", "#10b981"], ["#4c1d95", "#8b5cf6"], ["#831843", "#ec4899"],
  ["#065f46", "#22d3ee"], ["#3f0663", "#c026d3"],
];
function _articlesPalette(seed) {
  const s = (seed || "").toString();
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return _ARTICLES_PALETTE[h % _ARTICLES_PALETTE.length];
}
function _articleCoverStyle(p) {
  if (p.cover_image) {
    return `background-image:url('${p.cover_image.replace(/'/g, "\\'")}');`;
  }
  const [a, b] = _articlesPalette(p.cover_seed || p.id || p.title || "");
  return `--ph-a:${a};--ph-b:${b};`;
}
function _articlesEsc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}
function _articlesFmtDate(iso) {
  try { return new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "short", year: "numeric" }); } catch { return ""; }
}
function _articlesStripHtml(html) {
  const t = document.createElement("div");
  t.innerHTML = html || "";
  return t.textContent || "";
}

async function loadCuratorArticles(uname) {
  const section = document.getElementById("profile-articles");
  const list    = document.getElementById("profile-articles-list");
  if (!section || !list) return;
  try {
    const r = await fetch(`${API}/posts?author_username=${encodeURIComponent(uname)}&kind=publication&limit=100`);
    if (!r.ok) return;
    const { results } = await r.json();
    _articlesState.items = results || [];
    _articlesState.page = 1;
    if (!_articlesState.items.length) return; // section stays hidden
    section.hidden = false;
    // Move it BEFORE the reading-lists tabs so it appears first on curator profiles
    const tabs = document.getElementById("lists-tabs");
    if (tabs && section.parentNode) {
      section.parentNode.insertBefore(section, tabs);
    }
    _renderArticlesPage();
  } catch (e) {
    console.warn("curator articles load failed", e);
  }
  document.getElementById("profile-articles-prev").addEventListener("click", () => {
    _articlesState.page = Math.max(1, _articlesState.page - 1);
    _renderArticlesPage();
  });
  document.getElementById("profile-articles-next").addEventListener("click", () => {
    _articlesState.page += 1;
    _renderArticlesPage();
  });
}

function _renderArticlesPage() {
  const list = document.getElementById("profile-articles-list");
  const info = document.getElementById("profile-articles-info");
  const prev = document.getElementById("profile-articles-prev");
  const next = document.getElementById("profile-articles-next");
  const items = _articlesState.items;
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / ARTICLES_PAGE_SIZE));
  if (_articlesState.page > totalPages) _articlesState.page = totalPages;
  const start = (_articlesState.page - 1) * ARTICLES_PAGE_SIZE;
  const slice = items.slice(start, start + ARTICLES_PAGE_SIZE);
  list.innerHTML = slice.map((p) => {
    const snippet = _articlesStripHtml(p.body || "").slice(0, 200);
    return `
      <article class="office-item" data-testid="profile-article-${p.id}">
        <a class="office-item__cover" href="post.html?id=${encodeURIComponent(p.id)}" style="${_articleCoverStyle(p)}"></a>
        <div class="office-item__body">
          <div class="office-item__meta">
            <span class="office-item__area">${{ books:"Livros", films:"Filmes", series:"Séries", people:"Pessoas" }[p.area] || p.area}</span>
            <time>${_articlesFmtDate(p.created_at)}</time>
            ${p.edited_at ? `<span class="post-view__edited">· editado</span>` : ""}
          </div>
          <a class="office-item__link" href="post.html?id=${encodeURIComponent(p.id)}">
            <h4 class="office-item__title">${_articlesEsc(p.title || "(sem título)")}</h4>
          </a>
          <p class="office-item__snippet">${_articlesEsc(snippet)}${snippet.length >= 200 ? "…" : ""}</p>
        </div>
      </article>
    `;
  }).join("");
  info.textContent = `${_articlesState.page} / ${totalPages}`;
  prev.disabled = _articlesState.page <= 1;
  next.disabled = _articlesState.page >= totalPages;
}

// ---------------------------------------------------------------------------
// Reviews de livros — publicações do usuário com kind === 'recommendation'.
// Paginação: 10 por página no desktop (2 colunas), 5 no mobile (1 coluna).
// Reage a resize entre breakpoints resetando para a página 1.
// ---------------------------------------------------------------------------
const REVIEWS_DESKTOP_PAGE_SIZE = 10;
const REVIEWS_MOBILE_PAGE_SIZE  = 5;
const REVIEWS_MOBILE_QUERY = "(max-width: 720px)";
const _reviewsState = { items: [], page: 1, uname: "" };

function _reviewsPerPage() {
  return window.matchMedia && window.matchMedia(REVIEWS_MOBILE_QUERY).matches
    ? REVIEWS_MOBILE_PAGE_SIZE
    : REVIEWS_DESKTOP_PAGE_SIZE;
}

async function loadUserReviews(uname) {
  const section = document.getElementById("profile-reviews");
  const grid = document.getElementById("profile-reviews-grid");
  if (!section || !grid) return;
  _reviewsState.uname = uname;
  try {
    const r = await fetch(`${API}/posts?author_username=${encodeURIComponent(uname)}&kind=recommendation&limit=100`);
    if (!r.ok) return;
    const { results } = await r.json();
    _reviewsState.items = results || [];
    _reviewsState.page = 1;
    if (!_reviewsState.items.length) return; // section stays hidden if user never reviewed
    section.hidden = false;
    _renderReviewsPage();
  } catch (e) {
    console.warn("user reviews load failed", e);
  }
  document.getElementById("profile-reviews-prev").addEventListener("click", () => {
    _reviewsState.page = Math.max(1, _reviewsState.page - 1);
    _renderReviewsPage();
    section.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  document.getElementById("profile-reviews-next").addEventListener("click", () => {
    _reviewsState.page += 1;
    _renderReviewsPage();
    section.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  // Re-paginate when the viewport crosses the mobile breakpoint.
  let lastMobile = window.matchMedia(REVIEWS_MOBILE_QUERY).matches;
  window.addEventListener("resize", () => {
    const nowMobile = window.matchMedia(REVIEWS_MOBILE_QUERY).matches;
    if (nowMobile !== lastMobile) {
      lastMobile = nowMobile;
      _reviewsState.page = 1;
      _renderReviewsPage();
    }
  }, { passive: true });
}

function _renderReviewsPage() {
  const grid = document.getElementById("profile-reviews-grid");
  const info = document.getElementById("profile-reviews-info");
  const prev = document.getElementById("profile-reviews-prev");
  const next = document.getElementById("profile-reviews-next");
  const per = _reviewsPerPage();
  const items = _reviewsState.items;
  const totalPages = Math.max(1, Math.ceil(items.length / per));
  if (_reviewsState.page > totalPages) _reviewsState.page = totalPages;
  const start = (_reviewsState.page - 1) * per;
  const slice = items.slice(start, start + per);
  grid.dataset.perPage = String(per);
  grid.innerHTML = slice.map((p) => {
    const snippet = _articlesStripHtml(p.body || p.blurb || "").slice(0, 200);
    const bookLink = p.book_id ? `book.html?id=${encodeURIComponent(p.book_id)}` : "";
    const bookLine = p.book_title
      ? `<a class="profile-review__book" href="${bookLink}" data-testid="profile-review-book-${p.id}">📖 ${_articlesEsc(p.book_title)}</a>`
      : "";
    return `
      <article class="profile-review" data-testid="profile-review-${p.id}">
        <a class="profile-review__cover" href="post.html?id=${encodeURIComponent(p.id)}" style="${_articleCoverStyle(p)}"></a>
        <div class="profile-review__body">
          <div class="profile-review__meta">
            <span class="profile-review__badge">Review</span>
            <time>${_articlesFmtDate(p.created_at)}</time>
          </div>
          <a class="profile-review__title-link" href="post.html?id=${encodeURIComponent(p.id)}">
            <h4 class="profile-review__title">${_articlesEsc(p.title || "(sem título)")}</h4>
          </a>
          ${bookLine}
          <p class="profile-review__snippet">${_articlesEsc(snippet)}${snippet.length >= 200 ? "…" : ""}</p>
          <div class="profile-review__foot">
            <span>▲ ${p.vote_score || 0}</span>
            <span>💬 ${p.comment_count || 0}</span>
          </div>
        </div>
      </article>
    `;
  }).join("");
  info.textContent = `${_reviewsState.page} / ${totalPages}`;
  prev.disabled = _reviewsState.page <= 1;
  next.disabled = _reviewsState.page >= totalPages;
}



// ---------------------------------------------------------------------------
// "Coleções que sigo" — rendered on the viewer's own profile only.
// Uses the same cardHTML shape as Home's Explorar Coleções.
// ---------------------------------------------------------------------------
async function loadFollowedCollections() {
  const section = document.getElementById("profile-followed-collections");
  const grid = document.getElementById("profile-followed-grid");
  if (!section || !grid) return;
  try {
    const r = await apiFetch("/collections/me/following?limit=24");
    if (!r.ok) return;
    const { results } = await r.json();
    section.hidden = false;
    if (!Array.isArray(results) || results.length === 0) {
      grid.innerHTML = `
        <p class="profile-followed-empty" data-testid="profile-followed-empty">
          Você ainda não segue nenhuma coleção. Descubra curadores no
          <a href="curators.html">Curadores em destaque</a>
          ou explore no <a href="/">Home</a>.
        </p>`;
      return;
    }
    grid.innerHTML = results.map((entry) => renderFollowedCard(entry)).join("");
  } catch (e) {
    console.warn("followed collections failed", e);
  }
}

function tileForFollowed(p) {
  // Prefer the article's OWN cover as the mosaic tile — falls back to the
  // title's initial letter on a hue-hashed gradient. Author avatars are
  // never used here (they misled users into thinking the tile represented
  // the author, not the item).
  const cov = p && (p.cover_image || p.book_cover);
  if (cov) {
    const url = cov.startsWith("/api/") ? cov : proxied(cov, { w: 300, q: 80 });
    return `<div class="exp-col-card__cover-tile" style="background-image:url('${url}')"></div>`;
  }
  if (p) {
    const areaColor = p.area === "films" ? "#5B21B6"
                     : p.area === "series" ? "#065F46"
                     : p.area === "people" ? "#B45309"
                     : "#0088A9";
    const initial = (p.title || p.author_name || p.author_username || "?").trim().slice(0, 1).toUpperCase();
    return `<div class="exp-col-card__cover-tile" style="background:linear-gradient(135deg, ${areaColor}, #24252A);display:flex;align-items:center;justify-content:center;color:#fff;font-family:'Libre Baskerville',serif;font-size:1.1rem;">${initial}</div>`;
  }
  return `<div class="exp-col-card__cover-tile"></div>`;
}

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

function renderFollowedCard(entry) {
  const c = entry.collection || {};
  const owner = entry.owner || {};
  const previews = (entry.preview_posts || []).slice(0, 4);
  const link = `collection.html?id=${encodeURIComponent(c.id)}`;
  const tiles = [];
  for (let i = 0; i < 4; i++) tiles.push(tileForFollowed(previews[i]));
  // Custom uploaded cover trumps the mosaic
  let coverHTML;
  if (c.cover_image) {
    const src = c.cover_image.startsWith("/api/")
      ? `${API.replace(/\/api$/, '')}${c.cover_image}`
      : c.cover_image;
    coverHTML = `<div class="exp-col-card__cover exp-col-card__cover--single" style="background-image:url('${src}')"></div>`;
  } else {
    coverHTML = previews.length
      ? `<div class="exp-col-card__cover">${tiles.join("")}</div>`
      : `<div class="exp-col-card__cover exp-col-card__cover--empty">Coleção vazia</div>`;
  }
  const ownerAvatar = owner.image
    ? `<img class="exp-col-card__avatar" src="${owner.image.startsWith('/api/') ? owner.image : proxied(owner.image, { w: 64, q: 80 })}" alt="" onerror="this.remove()"/>`
    : `<span class="exp-col-card__avatar">${(owner.name || owner.username || "?").trim().slice(0,1).toUpperCase()}</span>`;
  const badge = owner.is_curator
    ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
    : (owner.verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
  return `
    <a class="exp-col-card" href="${link}"
       data-testid="followed-col-${c.id}"
       data-col-id="${c.id}">
      ${coverHTML}
      <div class="exp-col-card__body">
        <h3 class="exp-col-card__title">${esc(c.name || "Coleção")}</h3>
        ${c.description ? `<p class="exp-col-card__desc">${esc(c.description)}</p>` : ""}
        <div class="exp-col-card__owner">
          ${ownerAvatar}
          <span>${esc(owner.name || owner.username || "Anônimo")}${badge}</span>
          <span class="exp-col-card__count">${c.item_count || 0} ${(c.item_count === 1) ? "item" : "itens"}</span>
        </div>
      </div>
    </a>`;
}

// ---------------------------------------------------------------------------
// Public collections (owned by the profile owner) — visible to everyone.
// The owner also sees their private collections here (with a lock badge).
// ---------------------------------------------------------------------------
async function loadPublicCollections(uname, isOwner) {
  const section = document.getElementById("profile-collections");
  const grid = document.getElementById("profile-collections-grid");
  const title = document.getElementById("profile-collections-title");
  const sub = document.getElementById("profile-collections-subtitle");
  if (!section || !grid) return;
  try {
    const r = await apiFetch(`/users/${encodeURIComponent(uname)}/collections?limit=24`);
    if (!r.ok) return;
    const { results } = await r.json();
    if (!Array.isArray(results) || results.length === 0) return;
    section.hidden = false;
    if (isOwner) {
      title.textContent = "Minhas coleções";
      sub.textContent = "As coleções que você criou. Privadas aparecem só para você.";
    } else {
      title.textContent = "Coleções";
      sub.textContent = "Coleções públicas deste curador.";
    }
    grid.innerHTML = results.map((entry) => renderPublicCollectionCard(entry)).join("");
  } catch (e) {
    console.warn("public collections load failed", e);
  }
}

function renderPublicCollectionCard(entry) {
  const c = entry.collection || {};
  const previews = (entry.preview_posts || []).slice(0, 4);
  const link = `collection.html?id=${encodeURIComponent(c.id)}`;
  const tiles = [];
  for (let i = 0; i < 4; i++) tiles.push(tileForFollowed(previews[i]));
  let coverHTML;
  if (c.cover_image) {
    const src = c.cover_image.startsWith("/api/")
      ? `${API.replace(/\/api$/, '')}${c.cover_image}`
      : c.cover_image;
    coverHTML = `<div class="exp-col-card__cover exp-col-card__cover--single" style="background-image:url('${src}')"></div>`;
  } else {
    coverHTML = previews.length
      ? `<div class="exp-col-card__cover">${tiles.join("")}</div>`
      : `<div class="exp-col-card__cover exp-col-card__cover--empty">Coleção vazia</div>`;
  }
  const privateBadge = c.is_private
    ? `<span class="exp-col-card__lock" title="Coleção privada — só você vê" aria-label="Coleção privada">🔒 privada</span>`
    : "";
  const pinnedBadge = c.pinned_as_featured
    ? `<span class="exp-col-card__pin" title="Coleção fixada como destaque" aria-label="Fixada">📌</span>`
    : "";
  return `
    <a class="exp-col-card" href="${link}"
       data-testid="profile-col-${c.id}"
       data-col-id="${c.id}">
      ${coverHTML}
      <div class="exp-col-card__body">
        <h3 class="exp-col-card__title">
          ${pinnedBadge}${esc(c.name || "Coleção")}${privateBadge}
        </h3>
        ${c.description ? `<p class="exp-col-card__desc">${esc(c.description)}</p>` : ""}
        <div class="exp-col-card__owner">
          <span class="exp-col-card__count">${c.item_count || 0} ${(c.item_count === 1) ? "item" : "itens"}</span>
        </div>
      </div>
    </a>`;
}


// ---------------------------------------------------------------------------
// Conquistas / Badges
// ---------------------------------------------------------------------------
async function loadBadges(uname, isSelf) {
  const section = document.getElementById("profile-badges");
  if (!section) return;
  section.hidden = false;
  try {
    await mountBadgesSection(section, uname, isSelf);
  } catch (e) {
    console.warn("badges mount failed", e);
    section.hidden = true;
  }
}

// ---------------------------------------------------------------------------
// Widget — Seus recados mais amados esta semana
// ---------------------------------------------------------------------------
const WALL_REACTION_EMOJI = {
  heart: "❤️", clap: "👏", wow: "😮", think: "🤔", laugh: "😂", target: "🎯",
};

async function loadWallLoved(uname, isSelf) {
  const section = document.getElementById("profile-wall-loved");
  if (!section) return;
  try {
    const r = await fetch(`${API}/wall/messages/top-by-author/${encodeURIComponent(uname)}?limit=3&days=7`);
    if (!r.ok) throw new Error("http_" + r.status);
    const data = await r.json();
    const items = data.results || [];
    if (!items.length) { section.hidden = true; return; }

    const heading = isSelf
      ? "Seus recados mais amados esta semana"
      : `Recados mais amados de @${uname} esta semana`;

    const cards = items.map((m) => {
      const emojis = Object.entries(m.reactions || {})
        .filter(([, c]) => c > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([k, c]) => `<span class="wall-loved__react" title="${k}">${WALL_REACTION_EMOJI[k] || "•"} <b>${c}</b></span>`)
        .join(" ");
      const dt = new Date(m.created_at);
      const when = isFinite(dt) ? dt.toLocaleDateString("pt-BR", { day: "numeric", month: "short" }) : "";
      return `
        <article class="wall-loved-card" data-testid="wall-loved-card-${m.id}">
          <a class="wall-loved-card__link" href="contact.html#msg-${m.id}">
            <h4 class="wall-loved-card__topic">${escapeHTML(m.topic)}</h4>
            <p class="wall-loved-card__body">${escapeHTML((m.body || "").slice(0, 140))}${(m.body || "").length > 140 ? "…" : ""}</p>
          </a>
          <footer class="wall-loved-card__foot">
            <div class="wall-loved-card__reactions" data-testid="wall-loved-reacts-${m.id}">${emojis}</div>
            <time class="wall-loved-card__time">${when}</time>
          </footer>
        </article>`;
    }).join("");

    section.hidden = false;
    section.innerHTML = `
      <div class="wall-loved" data-testid="wall-loved">
        <header class="wall-loved__head">
          <h3>${heading}</h3>
          <span class="wall-loved__pill">🔥 top ${items.length}</span>
        </header>
        <div class="wall-loved__grid" data-testid="wall-loved-grid">${cards}</div>
      </div>`;
  } catch (e) {
    console.warn("wall-loved widget failed", e);
    section.hidden = true;
  }
}

function escapeHTML(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}