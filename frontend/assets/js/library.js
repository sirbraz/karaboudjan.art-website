/*
 * library.js — Estante pública. Fonte agora é o Open Library (via nosso
 * proxy `/api/books`). Só puxamos o essencial de OL: título, autor, capa,
 * ano. Reviews e avaliações vivem no Firestore (nossa comunidade).
 *
 * Books are ranked by community activity (posts + reading-list adds), então
 * a Estante mostra primeiro os livros que a comunidade Karaboudjan mais tem
 * discutido.
 */
import { API } from "./auth-lib.js";
import { applyCover } from "./cover-fallback.js";

const DESKTOP_PAGE_SIZE = 15;
const MOBILE_PAGE_SIZE = 12;
const isMobileViewport = () => window.matchMedia && window.matchMedia("(max-width: 640px)").matches;
const pageSize = () => (isMobileViewport() ? MOBILE_PAGE_SIZE : DESKTOP_PAGE_SIZE);

let currentPage = 1;
let totalPages = 1;
let currentArea = "books"; // only "books" and "people" today
const AREA_LABELS = { books: "Livros", people: "Pessoas" };

// window.searchBooks is provided globally by search-lib.js.

async function renderPage() {
  const grid = document.getElementById("library-grid");
  const info = document.getElementById("library-pager-info");
  const prev = document.getElementById("library-prev");
  const next = document.getElementById("library-next");

  grid.innerHTML = `<p class="library-empty">Carregando…</p>`;

  if (currentArea !== "books") {
    // "Pessoas" — no backing endpoint yet (perfis IMDb-style são backlog P2).
    // Show a friendly placeholder so the picker still works.
    grid.innerHTML = `<p class="library-empty" data-testid="library-empty">
      Perfis de autores em breve! A Karaboudjan está construindo essa página.
    </p>`;
    totalPages = 1;
    info.textContent = "1 / 1";
    prev.disabled = true;
    next.disabled = true;
    return;
  }

  try {
    const url = `${API}/books?page=${currentPage}&limit=${pageSize()}`;
    const r = await fetch(url);
    const data = r.ok ? await r.json() : { results: [], total_pages: 1 };
    const books = data.results || [];
    totalPages = Math.max(1, data.total_pages || 1);

    grid.innerHTML = "";
    if (!books.length) {
      grid.innerHTML = `<p class="library-empty" data-testid="library-empty">
        A comunidade ainda não escreveu sobre nenhum livro. Seja o primeiro —
        toque em <strong>Review rápido</strong> para começar.
      </p>`;
    } else {
      books.forEach((b) => {
        if (!b || !b.id) return;
        const item = document.createElement("a");
        item.classList.add("book-item");
        item.dataset.testid = `library-book-${b.id}`;
        item.href = `book.html?id=${encodeURIComponent(b.id)}`;

        const cover = document.createElement("div");
        cover.classList.add("cover");
        applyCover(cover, b.cover_url_large || b.cover_url || "", b.title, { w: 400, q: 80 });

        const title = document.createElement("h3");
        const name = b.title || "Título desconhecido";
        title.textContent = name.length > 30 ? name.slice(0, 30) + "…" : name;

        const author = document.createElement("p");
        author.className = "book-item__author";
        author.textContent = b.author || "Autor(a) desconhecido(a)";

        item.appendChild(cover);
        item.appendChild(title);
        item.appendChild(author);
        // Small activity chip
        if ((b.post_count || 0) + (b.reader_count || 0) > 0) {
          const chip = document.createElement("span");
          chip.className = "book-item__activity";
          const parts = [];
          if (b.post_count) parts.push(`${b.post_count} review${b.post_count > 1 ? "s" : ""}`);
          if (b.reader_count) parts.push(`${b.reader_count} leitor${b.reader_count > 1 ? "es" : ""}`);
          chip.textContent = parts.join(" · ");
          item.appendChild(chip);
        }
        grid.appendChild(item);
      });
    }
  } catch (e) {
    console.error("library load failed", e);
    grid.innerHTML = `<p class="library-empty">Erro ao carregar. Recarregue a página.</p>`;
    totalPages = 1;
  }

  info.textContent = `${currentPage} / ${totalPages}`;
  prev.disabled = currentPage <= 1;
  next.disabled = currentPage >= totalPages;
}

function loadArea(area) {
  currentArea = area === "people" ? "people" : "books";
  currentPage = 1;
  const title = document.getElementById("library-title");
  const subtitle = document.getElementById("library-subtitle");
  const label = document.getElementById("library-area-label");
  const lbl = AREA_LABELS[currentArea];
  if (title) title.textContent = `Estante · ${lbl}`;
  if (subtitle) subtitle.textContent = currentArea === "books"
    ? "Livros que a comunidade Karaboudjan tem discutido — reviews e leituras."
    : "Autoras e autores — perfis biográficos, obras e prêmios.";
  if (label) label.textContent = lbl;
  renderPage();
}

function readAreaFromUrl() {
  const p = new URLSearchParams(window.location.search);
  const a = (p.get("area") || "").toLowerCase();
  return a === "people" ? "people" : "books";
}

function wireAreaPicker() {
  const btn = document.getElementById("library-area-btn");
  const menu = document.getElementById("library-area-menu");
  if (!btn || !menu) return;
  const reposition = () => {
    const r = btn.getBoundingClientRect();
    menu.style.position = "fixed";
    menu.style.right = "auto";
    menu.style.left = Math.max(8, Math.round(r.right - menu.offsetWidth)) + "px";
    const above = r.top - menu.offsetHeight - 10;
    menu.style.top = (above > 8 ? above : r.bottom + 8) + "px";
  };
  const close = () => { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); };
  const open  = () => { menu.hidden = false; btn.setAttribute("aria-expanded", "true"); requestAnimationFrame(reposition); };
  btn.addEventListener("click", (e) => { e.stopPropagation(); if (menu.hidden) open(); else close(); });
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
  document.addEventListener("click", (e) => { if (!menu.contains(e.target) && e.target !== btn) close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  window.addEventListener("scroll", () => { if (!menu.hidden) close(); }, { passive: true });
  window.addEventListener("resize", () => { if (!menu.hidden) reposition(); });
}

window.addEventListener("DOMContentLoaded", () => {
  document.getElementById("library-prev").addEventListener("click", () => {
    if (currentPage > 1) { currentPage -= 1; renderPage(); window.scrollTo({ top: 0, behavior: "smooth" }); }
  });
  document.getElementById("library-next").addEventListener("click", () => {
    if (currentPage < totalPages) { currentPage += 1; renderPage(); window.scrollTo({ top: 0, behavior: "smooth" }); }
  });
  let resizeTimer = null;
  let lastMobile = isMobileViewport();
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const nowMobile = isMobileViewport();
      if (nowMobile !== lastMobile) { lastMobile = nowMobile; currentPage = 1; renderPage(); }
    }, 200);
  });
  wireAreaPicker();
  loadArea(readAreaFromUrl());
});
