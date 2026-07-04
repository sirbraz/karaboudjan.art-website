/*
 * search-lib.js
 *
 * Global site search — books + users. Auto-mounts if the page has:
 *   <input id="search-input" oninput="searchBooks(this.value)" ...>
 *   <div id="suggestions" class="suggestions-list"></div>
 *
 * Exposes `window.searchBooks` and `window.handleSearchKey` so the inline
 * handlers on the header input keep working across all pages.
 *
 * The Library page overrides `window.searchBooks` with a books-only version.
 */

import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-app.js";
import { getFirestore, collection, query, where, orderBy, limit, getDocs } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { API, VERIFIED_SVG, CURATOR_SVG, firebaseConfig } from "./auth-lib.js";
import { proxied } from "./proxied.js";

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const db = getFirestore(app);

let token = 0;

function detailsHref(id) {
  return window.location.pathname.startsWith("/pages/")
    ? `details.html?id=${encodeURIComponent(id)}`
    : `pages/details.html?id=${encodeURIComponent(id)}`;
}
function profileHref(uname) {
  return window.location.pathname.startsWith("/pages/")
    ? `profile.html?u=${encodeURIComponent(uname)}`
    : `pages/profile.html?u=${encodeURIComponent(uname)}`;
}

async function globalSearch(text) {
  const box = document.getElementById("suggestions");
  if (!box) return;
  box.innerHTML = "";
  if (!text || !text.trim()) { box.style.display = "none"; return; }

  const myToken = ++token;
  const booksP = getDocs(query(
    collection(db, "books"),
    where("name", ">=", text),
    where("name", "<=", text + "\uf8ff"),
    orderBy("name"),
    limit(5),
  )).then((s) => s.docs).catch(() => []);

  const usersP = fetch(`${API}/users/search?q=${encodeURIComponent(text)}&limit=5`)
    .then((r) => (r.ok ? r.json() : { results: [] }))
    .then((d) => d.results || [])
    .catch(() => []);

  const [bookDocs, users] = await Promise.all([booksP, usersP]);
  if (myToken !== token) return;

  if (bookDocs.length === 0 && users.length === 0) {
    box.style.display = "none";
    return;
  }

  if (bookDocs.length) {
    const h = document.createElement("div");
    h.className = "suggestion-heading";
    h.textContent = "Livros";
    box.appendChild(h);
    bookDocs.forEach((doc) => {
      const b = doc.data();
      const item = document.createElement("div");
      item.classList.add("suggestion-item");
      item.textContent = b.name;
      item.onclick = () => { window.location.href = detailsHref(doc.id); };
      box.appendChild(item);
    });
  }

  if (users.length) {
    const h = document.createElement("div");
    h.className = "suggestion-heading";
    h.textContent = "Usuários";
    box.appendChild(h);
    users.forEach((u) => {
      const item = document.createElement("div");
      item.classList.add("suggestion-item", "suggestion-item--user");
      const badges = [
        u.verified   ? `<span class="verified-badge verified-badge--search">${VERIFIED_SVG}</span>` : "",
        u.is_curator ? `<span class="curator-badge curator-badge--search">${CURATOR_SVG}</span>` : "",
      ].filter(Boolean).join("");
      const av = u.image
        ? `<img class="suggestion-avatar" src="${u.image.startsWith('/api/') ? u.image : proxied(u.image, { w: 64, q: 80 })}" alt="" />`
        : `<span class="suggestion-avatar suggestion-avatar--initial">${(u.name || u.username || "?").trim().slice(0,1).toUpperCase()}</span>`;
      item.innerHTML = `${av}<div class="suggestion-user"><strong>${u.name || u.username}</strong><span>@${u.username} ${badges}</span></div>`;
      item.onclick = () => { window.location.href = profileHref(u.username); };
      box.appendChild(item);
    });
  }

  box.style.display = "block";
}

// Preserve any page-specific override (e.g. Library's books-only version)
if (!window.searchBooks) window.searchBooks = globalSearch;

if (!window.handleSearchKey) {
  window.handleSearchKey = function (e) {
    if (e.key === "Escape") {
      document.getElementById("suggestions").style.display = "none";
    }
  };
}

// Close suggestions when clicking outside
document.addEventListener("click", (e) => {
  const box = document.getElementById("suggestions");
  const input = document.getElementById("search-input");
  if (box && !box.contains(e.target) && e.target !== input) {
    box.style.display = "none";
  }
});
