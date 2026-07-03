/*
 * profile.js — public user profile.
 * URL: /pages/profile.html?u=<username>
 *      /pages/profile.html          (redirects to own if signed-in, else /login)
 */
import { auth, apiFetch, API, mountAuthNav } from "./auth-lib.js";

mountAuthNav();

const params = new URLSearchParams(window.location.search);
let username = params.get("u");

const container = document.getElementById("profile-container");
const loading = document.getElementById("loading");
const notfound = document.getElementById("notfound");
const empty = document.getElementById("profile-empty");

async function render() {
  if (!username) {
    // If signed in, go to own profile
    await new Promise((r) => {
      const un = auth.onAuthStateChanged((u) => { un(); r(u); });
    });
    if (!auth.currentUser) {
      window.location.replace("/pages/login.html");
      return;
    }
    // fetch own profile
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
    document.getElementById("profile-name").textContent = p.display_name || p.username;
    document.getElementById("profile-handle").textContent = "@" + p.username;
    document.getElementById("profile-bio").textContent = p.bio || "";
    const av = document.getElementById("profile-avatar");
    if (p.photo_url) {
      av.innerHTML = `<img src="${p.photo_url}" alt="" />`;
    } else {
      av.textContent = (p.display_name || p.username || "?").trim().slice(0, 1).toUpperCase();
    }

    // For Phase B, no lists are wired yet. Show placeholder unless the user has
    // any visibility on. In Phase C we'll populate the actual lists.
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
