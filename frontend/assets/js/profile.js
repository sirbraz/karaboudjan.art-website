/*
 * profile.js — public user profile with reading lists (Phase C).
 */
import { auth, apiFetch, API, mountAuthNav, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import {
  getFirestore, doc, getDoc,
} from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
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
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch { return null; }
}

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
    contentEl.innerHTML = `<div class="profile-books" data-testid="profile-books"></div>`;
    const grid = contentEl.querySelector(".profile-books");
    for (const b of val) {
      const book = await fetchBook(b.book_id);
      if (!book) continue;
      const bookHref = window.location.pathname.startsWith("/pages/")
        ? `details.html?id=${encodeURIComponent(book.id)}`
        : `pages/details.html?id=${encodeURIComponent(book.id)}`;
      const cover = book.cover
        ? `background-image:url('${proxied(book.cover, {w:300,q:80})}')`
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
  if (!t) { el.hidden = true; return; }
  const year = new Date().getFullYear();
  el.textContent = `${t.emoji} ${t.label} desde ${year}`;
  el.hidden = false;
}


async function renderFollowActions(p, viewerUid) {
  const actions = document.querySelector(".profile-actions");
  const followBtn = document.getElementById("follow-btn");
  const editBtn = document.getElementById("edit-profile-btn");
  if (!actions || !followBtn || !editBtn) return;

  // Not signed in → nothing to show
  if (!viewerUid) { actions.hidden = true; return; }
  actions.hidden = false;

  // Own profile → show "Editar perfil"
  if (viewerUid === p.uid) {
    editBtn.hidden = false;
    followBtn.hidden = true;
    return;
  }

  editBtn.hidden = true;
  followBtn.hidden = false;
  followBtn.disabled = true;
  followBtn.textContent = "…";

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
    const r = await fetch(`${API}/users/${encodeURIComponent(username)}`);
    if (!r.ok) { loading.hidden = true; notfound.hidden = false; return; }
    const p = await r.json();

    document.getElementById("profile-name").textContent = p.name || p.username;

    const handleEl = document.getElementById("profile-handle");
    const badges = [
      p.verified   ? `<span class="verified-badge verified-badge--profile" title="Perfil verificado pela curadoria" data-testid="profile-verified-badge">${VERIFIED_SVG}</span>` : "",
      p.is_curator ? `<span class="curator-badge curator-badge--profile" title="Curador Karaboudjan.art" data-testid="profile-curator-badge">${CURATOR_SVG}</span>` : "",
    ].filter(Boolean).join(" ");
    handleEl.innerHTML = `@${p.username}${badges ? " " + badges : ""}`;

    document.getElementById("profile-bio").textContent = p.userbio || "";
    document.getElementById("profile-followers").textContent = p.follower_count || 0;
    document.getElementById("profile-following").textContent = p.following_count || 0;
    renderMilestone(p);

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
