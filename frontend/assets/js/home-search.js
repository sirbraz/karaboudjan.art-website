/*
 * home-search.js — Book + user search on the Home page.
 * Extracted from index.js (Feb 2026 modularization pass).
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-app.js";
import { getFirestore, collection, query, where, orderBy, limit, getDocs } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { proxied } from "./proxied.js";
import { API, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";

const firebaseConfig = {
  apiKey: "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4",
  authDomain: "blog-212cc.firebaseapp.com",
  projectId: "blog-212cc",
  storageBucket: "blog-212cc.appspot.com",
  messagingSenderId: "129403661971",
  appId: "1:129403661971:web:c5378f587ff417e3732766",
  measurementId: "G-YBBXBBLZ8R",
};
export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);

let searchAbort = 0;

// Mirror backend/search_index.py normalisation so client + server tokenise
// identically. Diacritics stripped, lowercased, word tokens ≥ 2 chars.
function stripDiacritics(s) { return (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, ""); }
function tokenize(text) {
  const ascii = stripDiacritics(text).toLowerCase();
  const seen = new Set();
  const out = [];
  for (const m of ascii.matchAll(/[a-z0-9]+/g)) {
    const t = m[0];
    if (t.length < 2 || seen.has(t)) continue;
    seen.add(t); out.push(t);
  }
  return out;
}
function normalisedPrefix(text) {
  return stripDiacritics(text || "").toLowerCase().trim();
}

async function searchBooks(searchText) {
  const suggestionsContainer = document.getElementById("suggestions");
  suggestionsContainer.innerHTML = "";

  if (searchText.trim() === "") {
    suggestionsContainer.style.display = "none";
    return;
  }

  const myToken = ++searchAbort;
  const qTokens = tokenize(searchText);
  const qPrefix = normalisedPrefix(searchText);

  const booksRef = collection(db, "books");
  const buildBooksQuery = () => {
    if (qTokens.length <= 1 && qPrefix) {
      return query(
        booksRef,
        where("name_lower", ">=", qPrefix),
        where("name_lower", "<=", qPrefix + "\uf8ff"),
        orderBy("name_lower"),
        limit(5),
      );
    }
    return query(
      booksRef,
      where("name_tokens", "array-contains-any", qTokens.slice(0, 10)),
      limit(15),
    );
  };

  const booksP = getDocs(buildBooksQuery())
    .then((s) => s.docs)
    .catch(async () => {
      // Legacy fallback for docs that haven't been backfilled yet.
      try {
        const legacy = await getDocs(query(
          booksRef,
          where("name", ">=", searchText),
          where("name", "<=", searchText + "\uf8ff"),
          orderBy("name"),
          limit(5),
        ));
        return legacy.docs;
      } catch { return []; }
    })
    .then((docs) => {
      if (qTokens.length <= 1) return docs;
      return docs.filter((d) => {
        const tks = (d.data().name_tokens || []).map((t) => String(t).toLowerCase());
        return qTokens.every((qt) => tks.some((nt) => nt.startsWith(qt)));
      }).slice(0, 5);
    });
  const usersP = fetch(`${API}/users/search?q=${encodeURIComponent(searchText)}&limit=5`)
    .then((r) => (r.ok ? r.json() : { results: [] }))
    .then((d) => d.results || [])
    .catch(() => []);
  const [bookDocs, users] = await Promise.all([booksP, usersP]);
  if (myToken !== searchAbort) return;

  if (bookDocs.length === 0 && users.length === 0) {
    suggestionsContainer.style.display = "none";
    return;
  }

  if (bookDocs.length > 0) {
    const heading = document.createElement("div");
    heading.className = "suggestion-heading";
    heading.textContent = "Livros";
    suggestionsContainer.appendChild(heading);
    bookDocs.forEach((doc) => {
      const book = doc.data();
      const item = document.createElement("div");
      item.classList.add("suggestion-item");
      item.textContent = book.name;
      item.onclick = () => { window.location.href = `pages/details.html?id=${doc.id}`; };
      suggestionsContainer.appendChild(item);
    });
  }

  if (users.length > 0) {
    const heading = document.createElement("div");
    heading.className = "suggestion-heading";
    heading.textContent = "Usuários";
    suggestionsContainer.appendChild(heading);
    users.forEach((u) => {
      const item = document.createElement("div");
      item.classList.add("suggestion-item", "suggestion-item--user");
      const badges = [
        u.verified   ? `<span class="verified-badge verified-badge--search">${VERIFIED_SVG}</span>` : "",
        u.is_curator ? `<span class="curator-badge curator-badge--search">${CURATOR_SVG}</span>` : "",
      ].filter(Boolean).join("");
      const av = u.image
        ? `<img class="suggestion-avatar" src="${proxied(u.image, { w: 64, q: 80 })}" alt="" />`
        : `<span class="suggestion-avatar suggestion-avatar--initial">${(u.name || u.username || "?").trim().slice(0,1).toUpperCase()}</span>`;
      item.innerHTML = `${av}<div class="suggestion-user"><strong>${u.name || u.username}</strong><span>@${u.username} ${badges}</span></div>`;
      item.onclick = () => { window.location.href = `pages/profile.html?u=${encodeURIComponent(u.username)}`; };
      suggestionsContainer.appendChild(item);
    });
  }

  suggestionsContainer.style.display = "block";
}
window.searchBooks = searchBooks;
