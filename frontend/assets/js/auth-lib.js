/*
 * Shared Firebase Auth setup + helpers used by every auth-aware page.
 *
 * Exports:
 *   auth, db                    — Firebase instances
 *   getIdToken(force?)          — Promise<string|null>
 *   apiFetch(path, init?)       — fetch wrapper that adds Bearer + resolves URL
 *   onAuthReady(fn)             — fires with the user (or null) once the initial
 *                                 auth check finishes, then on every change
 *   signOut()                   — Firebase signOut helper
 *   actionCodeSettings          — used by verify + reset email links
 */

import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signOut as fbSignOut,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

export const firebaseConfig = {
  apiKey: "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4",
  authDomain: "blog-212cc.firebaseapp.com",
  projectId: "blog-212cc",
  storageBucket: "blog-212cc.appspot.com",
  messagingSenderId: "129403661971",
  appId: "1:129403661971:web:c5378f587ff417e3732766",
  measurementId: "G-YBBXBBLZ8R",
};

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

// Backend base — we're served from the same origin as /api so relative URLs work.
export const BACKEND_URL =
  (typeof window !== "undefined" && window.__BACKEND_URL__) || "";
export const API = `${BACKEND_URL}/api`;

/**
 * Where email verification / password reset links redirect back to. Firebase
 * requires the domain to be in the "Authorized domains" allowlist in the
 * Firebase console (Authentication → Settings → Authorized domains).
 */
function detectVerifyURL() {
  if (typeof window === "undefined") return "https://karaboudjan.art/pages/verify.html";
  const origin = window.location.origin;
  return `${origin}/pages/verify.html`;
}

export const actionCodeSettings = {
  url: detectVerifyURL(),
  handleCodeInApp: true,
};

/** Get the current user's ID token (auto-refreshes if `force` is true). */
export async function getIdToken(force = false) {
  const u = auth.currentUser;
  if (!u) return null;
  try {
    return await u.getIdToken(force);
  } catch (e) {
    console.warn("getIdToken failed:", e);
    return null;
  }
}

/** fetch() wrapper that prefixes the API base and attaches the Bearer token. */
export async function apiFetch(path, init = {}) {
  const token = await getIdToken();
  const headers = new Headers(init.headers || {});
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !headers.has("Content-Type") && typeof init.body === "string") {
    headers.set("Content-Type", "application/json");
  }
  const url = path.startsWith("http") ? path : `${API}${path}`;
  const res = await fetch(url, { ...init, headers });
  // Intercept moderation / verification 403s once — show a friendly modal
  // instead of leaking raw JSON. Callers that pass `init.silent403 = true`
  // opt out (e.g. background streak pings). When we handle the modal, we
  // also blank the response body so downstream callers that do
  // `await r.text()` / `throw new Error(await r.text())` don't leak the raw
  // JSON detail into the UI.
  if (res.status === 403 && !init.silent403) {
    try {
      const cloned = res.clone();
      const body = await cloned.json();
      const reason = body && body.detail && typeof body.detail === "object"
        ? body.detail.reason
        : null;
      if (reason === "suspended" || reason === "banned" || reason === "email_not_verified") {
        // Only show ONE modal at a time; batched 403s (parallel calls) would
        // spam otherwise. A flag on window is fine because dialogs auto-clear
        // themselves on close.
        if (!window.__kbrModerationModalOpen) {
          window.__kbrModerationModalOpen = true;
          import("./ui-modal.js").then(({ alertDialog }) => {
            const d = body.detail;
            let title = "Ação bloqueada";
            if (reason === "suspended") title = "Conta suspensa";
            else if (reason === "banned") title = "Conta banida";
            else if (reason === "email_not_verified") title = "Verifique seu email";
            alertDialog({
              title,
              message: d.message || "Você não pode realizar esta ação agora.",
              confirmLabel: reason === "email_not_verified" ? "Ir para configurações" : "Entendido",
            }).then(() => {
              window.__kbrModerationModalOpen = false;
              if (reason === "email_not_verified") {
                window.location.href = "/pages/settings.html#email-verification";
              }
            });
          }).catch(() => { window.__kbrModerationModalOpen = false; });
        }
        // Blank the body so callers doing `throw new Error(await r.text())`
        // don't dump the raw JSON detail on top of our friendly modal.
        const stub = new Response("", { status: 403, statusText: res.statusText, headers: res.headers });
        Object.defineProperty(stub, "kbrModerationHandled", { value: true });
        return stub;
      }
    } catch { /* not JSON — pass through */ }
  }
  return res;
}

/** onAuthReady(fn) — fires with `user` (or null) once init is done, then on every change. */
export function onAuthReady(fn) {
  return onAuthStateChanged(auth, (u) => fn(u));
}

export async function signOut() {
  await fbSignOut(auth);
}

/** Client-side username validation mirror. Keep in sync with backend. */
const USERNAME_RE = /^[A-Za-z0-9._]{3,20}$/;
const USERNAME_RESERVED = new Set([
  "admin","administrator","root","system","karaboudjan","support","help",
  "login","signup","register","logout","settings","profile","user","users",
  "api","www","mail","email","search","about","library","projects","contact",
  "home","feed","verify","reset","auth","moderator","mod","null","undefined",
  "anonymous",
]);

export function validateUsername(u) {
  if (!u) return { ok: false, reason: "Preencha o nome de usuário." };
  u = u.trim();
  if (u.length < 3) return { ok: false, reason: "Mínimo de 3 caracteres." };
  if (u.length > 20) return { ok: false, reason: "Máximo de 20 caracteres." };
  if (!USERNAME_RE.test(u))
    return { ok: false, reason: "Use apenas letras, números, ponto (.) e underline (_)." };
  if (/^[._]|[._]$/.test(u))
    return { ok: false, reason: "Não pode começar ou terminar com . ou _" };
  if (/\.\.|__|\._|_\./.test(u))
    return { ok: false, reason: "Não pode ter . ou _ consecutivos." };
  if (USERNAME_RESERVED.has(u.toLowerCase()))
    return { ok: false, reason: "Este nome está reservado." };
  return { ok: true };
}

/** Update the shared header nav based on auth state. Call once per page. */
export function mountAuthNav() {
  onAuthReady(async (user) => {
    const authArea = document.querySelector("[data-auth-nav]");
    if (!authArea) return;
    if (!user) {
      authArea.innerHTML = `
        <a href="/pages/login.html" class="nav-link nav-link--auth" data-testid="nav-login">Entrar</a>
        <a href="/pages/register.html" class="nav-link nav-link--cta" data-testid="nav-register">Criar conta</a>
      `;
      return;
    }
    let username = user.email;
    let displayName = user.displayName || user.email;
    let photo = user.photoURL;
    let verified = false;
    let isAdmin = false;
    let isCurator = false;
    try {
      // Refresh token so email_verified + admin claims are fresh
      try { await user.reload(); } catch { void 0; }
      try { await user.getIdToken(true); } catch { void 0; }
      const r = await apiFetch("/users/me");
      if (r.ok) {
        const d = await r.json();
        username = d.username || username;
        displayName = d.name || displayName;
        photo = d.image || photo;
        verified = !!d.verified;
        isAdmin = !!d.is_admin;
        isCurator = !!d.is_curator;
      }
    } catch { void 0; }
    // Fire-and-forget streak ping — throttled to once per session so a user
    // clicking around doesn't spam the endpoint. The endpoint is itself
    // idempotent per calendar day, so the throttle is purely a Q-o-L.
    // The 🔥 pill is rendered INSIDE the header (next to the avatar) so
    // that it's visible without opening the dropdown.
    const renderStreakPill = (s) => {
      if (!s || s.current <= 0) return;
      // If already painted, refresh instead of duplicating.
      let pill = authArea.querySelector('[data-testid="header-streak-pill"]');
      if (!pill) {
        pill = document.createElement("a");
        pill.href = "/pages/settings.html#streak";
        pill.className = "header-streak-pill" + (s.on_vacation || s.vacation_active ? " header-streak-pill--vacation" : "");
        pill.dataset.testid = "header-streak-pill";
        // Insert BEFORE the user menu so the pill sits to the left of the avatar.
        const menu = authArea.querySelector(".user-menu");
        if (menu) authArea.insertBefore(pill, menu);
        else authArea.appendChild(pill);
      }
      const onVac = !!(s.on_vacation || s.vacation_active);
      pill.className = "header-streak-pill" + (onVac ? " header-streak-pill--vacation" : "");
      pill.title = onVac
        ? "Modo férias ativo — sua sequência está pausada."
        : `Sua sequência de acesso ao Karaboudjan.art · recorde: ${s.longest} dias.`;
      const icon = onVac ? "🌴" : "🔥";
      const label = onVac ? "Férias" : `${s.current}`;
      pill.innerHTML = `<span class="header-streak-pill__icon" aria-hidden="true">${icon}</span><span class="header-streak-pill__count">${label}</span>`;
    };
    try {
      // Fetch first so the pill paints even if the ping was already done
      // this session (day-2+ visits within the same tab).
      const alreadyPinged = sessionStorage.getItem("kbr:streak_pinged");
      if (!alreadyPinged) {
        sessionStorage.setItem("kbr:streak_pinged", "1");
        apiFetch("/users/me/ping-streak", { method: "POST", silent403: true })
          .then((r) => r.ok ? r.json() : null)
          .then(renderStreakPill)
          .catch(() => { /* silent */ });
      } else {
        apiFetch("/users/me/streak", { silent403: true })
          .then((r) => r.ok ? r.json() : null)
          .then(renderStreakPill)
          .catch(() => { /* silent */ });
      }
    } catch { /* sessionStorage disabled — silent */ }
    const initial = (displayName || "?").trim().slice(0, 1).toUpperCase();
    const badges = [
      verified   ? `<span class="verified-badge verified-badge--inline" title="Perfil verificado pela curadoria" data-testid="user-menu-verified">${VERIFIED_SVG}</span>` : "",
      isCurator  ? `<span class="curator-badge curator-badge--inline" title="Curador Karaboudjan.art" data-testid="user-menu-curator">${CURATOR_SVG}</span>` : "",
    ].filter(Boolean).join(" ");
    const adminLink = isAdmin
      ? `<a href="/pages/admin.html" class="user-menu__item user-menu__item--admin" data-testid="nav-admin">Painel Admin</a>` : "";
    // Escrivaninha is open to ALL logged-in users (any user can publish posts,
    // recommendations, etc.). The old rule that gated it behind `is_curator`
    // was left over from before we democratised the editor.
    const officeLink = `<a href="/pages/office.html" class="user-menu__item${isCurator ? " user-menu__item--curator" : ""}" data-testid="nav-my-office">Escrivaninha</a>`;
    authArea.innerHTML = `
      <div class="user-menu" data-testid="user-menu">
        <button class="user-menu__trigger" data-testid="user-menu-trigger" aria-expanded="false">
          ${photo ? `<img src="${photo}" alt="" class="user-menu__avatar" />` : `<span class="user-menu__initial">${initial}</span>`}
        </button>
        <div class="user-menu__panel" role="menu">
          <div class="user-menu__meta">
            <div class="user-menu__name">${displayName}</div>
            <div class="user-menu__handle">@${username || ""} ${badges}</div>
          </div>
          <a href="/pages/profile.html${username ? `?u=${encodeURIComponent(username)}` : ""}" class="user-menu__item" data-testid="nav-my-profile">Meu perfil</a>
          <a href="/pages/favorites.html" class="user-menu__item" data-testid="nav-my-shelf">Minha Estante</a>
          ${officeLink}
          ${adminLink}
          <a href="/pages/settings.html" class="user-menu__item" data-testid="nav-settings">Configurações</a>
          <button class="user-menu__item user-menu__item--danger" data-testid="nav-logout" id="logout-btn">Sair</button>
        </div>
      </div>
    `;
    const trigger = authArea.querySelector(".user-menu__trigger");
    const panel = authArea.querySelector(".user-menu__panel");
    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = panel.classList.toggle("is-open");
      trigger.setAttribute("aria-expanded", open ? "true" : "false");
    });
    document.addEventListener("click", (e) => {
      if (!authArea.contains(e.target)) panel.classList.remove("is-open");
    });
    document.getElementById("logout-btn").addEventListener("click", async () => {
      await signOut();
      window.location.href = "/";
    });
  });
}

/**
 * Inline SVG for the "verified by curation" badge.
 */
export const VERIFIED_SVG = `
<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
  <circle cx="12" cy="12" r="10" fill="#0088A9"/>
  <path fill="#fff" d="M10.5 15.6l-3.1-3.1 1.4-1.4 1.7 1.7 4.6-4.6 1.4 1.4z"/>
</svg>`;

/**
 * Curator badge — golden laurel-ish mark, distinct from the blue verified check.
 */
export const CURATOR_SVG = `
<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
  <circle cx="12" cy="12" r="10" fill="#B8860B"/>
  <path fill="#fff" d="M12 6l1.4 3.5 3.6.3-2.7 2.4.8 3.6L12 14 8.9 15.8l.8-3.6L7 9.8l3.6-.3z"/>
</svg>`;


/**
 * Share icon — paper-plane (Feather "send"). Used for share counts and share buttons
 * across the site so the visual language stays consistent.
 */
export const SHARE_SVG = `
<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  <path d="M22 2L11 13"/>
  <path d="M22 2l-7 20-4-9-9-4z"/>
</svg>`;

/**
 * Bookmark icon (outline) — used across cards, feeds and stats to indicate
 * "Salvar / Salvos" (the rebrand from "Favoritos/Favoritar").
 */
export const BOOKMARK_SVG = `
<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
  <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
</svg>`;

/**
 * Bookmark icon (filled) — used on active/saved state.
 */
export const BOOKMARK_SVG_FILLED = `
<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true" focusable="false">
  <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
</svg>`;
