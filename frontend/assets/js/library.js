import { initializeApp } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-app.js";
import { getFirestore, collection, getDocs, query, orderBy } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { applyCover } from "./cover-fallback.js";

const firebaseConfig = {
  apiKey: "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4",
  authDomain: "blog-212cc.firebaseapp.com",
  projectId: "blog-212cc",
  storageBucket: "blog-212cc.appspot.com",
  messagingSenderId: "129403661971",
  appId: "1:129403661971:web:c5378f587ff417e3732766",
  measurementId: "G-YBBXBBLZ8R"
};
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

const DESKTOP_PAGE_SIZE = 15;
const MOBILE_PAGE_SIZE = 12;
// On mobile the aspect-ratio 2:3 card grid gets denser vertically, so 12 is
// a natural "page fill" without forcing the reader to scroll for two extra rows.
const isMobileViewport = () => window.matchMedia && window.matchMedia("(max-width: 640px)").matches;
const pageSize = () => (isMobileViewport() ? MOBILE_PAGE_SIZE : DESKTOP_PAGE_SIZE);
let allBooks = [];   // cached in-memory for pagination
let currentPage = 1;
let currentArea = "books"; // books | films | series
const AREA_LABELS = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };
const AREA_COLLECTIONS = { books: "books", films: "films", series: "series", people: "people" };

// window.searchBooks is provided globally by search-lib.js — no local override
// so the Estante can search books+films+series+usuários like every other page.

function getYearFromDateString(dateString) {
  if (!dateString) return "";
  if (/^\d{4}$/.test(dateString)) return dateString;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(dateString)) return dateString.split("/")[2];
  return "";
}

function renderPage() {
  const grid = document.getElementById("library-grid");
  const info = document.getElementById("library-pager-info");
  const prev = document.getElementById("library-prev");
  const next = document.getElementById("library-next");
  const PAGE_SIZE = pageSize();
  const totalPages = Math.max(1, Math.ceil(allBooks.length / PAGE_SIZE));
  if (currentPage < 1) currentPage = 1;
  if (currentPage > totalPages) currentPage = totalPages;
  const start = (currentPage - 1) * PAGE_SIZE;
  const slice = allBooks.slice(start, start + PAGE_SIZE);

  grid.innerHTML = "";
  if (slice.length === 0) {
    const emptyMsg = allBooks.length === 0
      ? `Nenhum item em ${AREA_LABELS[currentArea].toLowerCase()} ainda.`
      : "Nenhum item nesta página.";
    grid.innerHTML = `<p class="library-empty" data-testid="library-empty">${emptyMsg}</p>`;
  } else {
    slice.forEach(({ id, book }) => {
      const item = document.createElement("div");
      item.classList.add("book-item");
      item.dataset.testid = `library-book-${id}`;
      const cover = document.createElement("div");
      cover.classList.add("cover");
      applyCover(cover, book.cover, book.name, { w: 400, q: 80 });
      const title = document.createElement("h3");
      const name = book.name || "Título desconhecido";
      title.textContent = name.length > 30 ? name.slice(0, 30) + "..." : name;
      const year = document.createElement("p");
      year.textContent = getYearFromDateString(book.date);
      item.appendChild(cover);
      item.appendChild(title);
      if (year.textContent) item.appendChild(year);
      item.addEventListener("click", () => { window.location.href = `details.html?id=${id}&area=${currentArea}`; });
      grid.appendChild(item);
    });
  }
  info.textContent = `${currentPage} / ${totalPages}`;
  prev.disabled = currentPage <= 1;
  next.disabled = currentPage >= totalPages;
}

async function loadArea(area) {
  currentArea = AREA_COLLECTIONS[area] ? area : "books";
  currentPage = 1;
  const grid = document.getElementById("library-grid");
  const title = document.getElementById("library-title");
  const subtitle = document.getElementById("library-subtitle");
  const label = document.getElementById("library-area-label");
  const lbl = AREA_LABELS[currentArea];
  if (title) title.textContent = `Estante · ${lbl}`;
  if (subtitle) subtitle.textContent = `Todo o acervo de ${lbl.toLowerCase()}, do primeiro ao último título.`;
  if (label) label.textContent = lbl;
  grid.innerHTML = `<p class="library-empty">Carregando ${lbl.toLowerCase()}…</p>`;
  try {
    const col = AREA_COLLECTIONS[currentArea];
    const q = query(collection(db, col), orderBy("name"));
    const snap = await getDocs(q);
    allBooks = [];
    snap.forEach((d) => allBooks.push({ id: d.id, book: d.data() }));
    renderPage();
  } catch (e) {
    console.error("library load failed", e);
    // Firestore returns permission/collection errors for empty collections;
    // treat as empty (films/series may not exist yet).
    allBooks = [];
    renderPage();
  }
}

function readAreaFromUrl() {
  const p = new URLSearchParams(window.location.search);
  const a = (p.get("area") || "").toLowerCase();
  return AREA_COLLECTIONS[a] ? a : "books";
}

function wireAreaPicker() {
  const btn = document.getElementById("library-area-btn");
  const menu = document.getElementById("library-area-menu");
  if (!btn || !menu) return;
  const reposition = () => {
    // Use viewport-fixed coords so the menu is always visually anchored to
    // the button, immune to flex/wrap gymnastics on the parent row.
    const r = btn.getBoundingClientRect();
    menu.style.position = "fixed";
    // Right-align to the button
    menu.style.right = "auto";
    menu.style.left = Math.max(8, Math.round(r.right - menu.offsetWidth)) + "px";
    // Open ABOVE if there's room; otherwise below.
    const above = r.top - menu.offsetHeight - 10;
    if (above > 8) {
      menu.style.top = above + "px";
    } else {
      menu.style.top = (r.bottom + 8) + "px";
    }
  };
  const close = () => { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); };
  const open = () => {
    menu.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    // Measure then reposition (menu needs to be in flow to measure).
    requestAnimationFrame(reposition);
  };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (menu.hidden) open(); else close();
  });
  menu.querySelectorAll("li[data-area]").forEach((li) => {
    li.addEventListener("click", () => {
      const a = li.dataset.area;
      close();
      const url = new URL(window.location.href);
      url.searchParams.set("area", a);
      window.history.replaceState({}, "", url);
      loadArea(a);
    });
  });
  document.addEventListener("click", (e) => {
    if (!menu.contains(e.target) && e.target !== btn) close();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  window.addEventListener("scroll", () => { if (!menu.hidden) close(); }, { passive: true });
  window.addEventListener("resize", () => { if (!menu.hidden) reposition(); });
}

window.addEventListener("DOMContentLoaded", () => {
  document.getElementById("library-prev").addEventListener("click", () => {
    currentPage -= 1;
    renderPage();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  document.getElementById("library-next").addEventListener("click", () => {
    currentPage += 1;
    renderPage();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  // Re-render when the viewport crosses the mobile/desktop breakpoint so
  // page size adapts (12 on mobile, 15 on desktop). Debounced.
  let resizeTimer = null;
  let lastMobile = isMobileViewport();
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const nowMobile = isMobileViewport();
      if (nowMobile !== lastMobile) {
        lastMobile = nowMobile;
        currentPage = 1;
        renderPage();
      }
    }, 200);
  });
  wireAreaPicker();
  loadArea(readAreaFromUrl());
});
