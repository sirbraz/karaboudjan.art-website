/*
 * profile.js — public user profile.
 * URL: /pages/profile.html?u=<username>
 *      /pages/profile.html          (redirects to own if signed-in, else /login)
 *
 * Uses proxied() for the avatar image so Firebase Storage URLs load through
 * our /api/img endpoint (avoids hotlink issues).
 */
import { auth, apiFetch, API, mountAuthNav, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";

mountAuthNav();

const params = new URLSearchParams(window.location.search);
let username = params.get("u");

const container = document.getElementById("profile-container");
const loading = document.getElementById("loading");
const notfound = document.getElementById("notfound");
const empty = document.getElementById("profile-empty");

async function render() {
  if (!username) {
    await new Promise((r) => {
      const un = auth.onAuthStateChanged((u) => { un(); r(u); });
    });
    if (!auth.currentUser) {
      window.location.replace("/pages/login.html");
      return;
    }
    const r = await apiFetch("/users/me");
    if (r.ok) {
      const me = await r.json();
      if (me.username) {
        window.location.replace(`/pages/profile.html?u=${encodeURIComponent(me.username)}`);
        return;
      }
    }
    loading.hidden = true;
    notfound.hidden = false;
    return;
  }

  try {
    const r = await fetch(`${API}/users/${encodeURIComponent(username)}`);
    if (!r.ok) {
      loading.hidden = true;
      notfound.hidden = false;
      return;
    }
    const p = await r.json();
    document.getElementById("profile-name").textContent = p.name || p.username;

    const handleEl = document.getElementById("profile-handle");
    const badges = [
      p.verified   ? `<span class="verified-badge verified-badge--profile" title="Perfil verificado pela curadoria" data-testid="profile-verified-badge">${VERIFIED_SVG}</span>` : "",
      p.is_curator ? `<span class="curator-badge curator-badge--profile" title="Curador Karaboudjan.art" data-testid="profile-curator-badge">${CURATOR_SVG}</span>` : "",
    ].filter(Boolean).join(" ");
    handleEl.innerHTML = `@${p.username}${badges ? " " + badges : ""}`;

    document.getElementById("profile-bio").textContent = p.userbio || "";
    const av = document.getElementById("profile-avatar");
    if (p.image) {
      av.innerHTML = `<img src="${proxied(p.image, { w: 240, q: 82 })}" alt="" onerror="this.remove(); this.parentElement.textContent='${(p.name || p.username || '?').trim().slice(0, 1).toUpperCase()}'" />`;
    } else {
      av.textContent = (p.name || p.username || "?").trim().slice(0, 1).toUpperCase();
    }

    const anyVisible = Object.values(p.list_visibility || {}).some(Boolean);
    empty.hidden = anyVisible;

    loading.hidden = true;
    container.hidden = false;
  } catch (e) {
    loading.hidden = true;
    notfound.hidden = false;
  }
}

render();
