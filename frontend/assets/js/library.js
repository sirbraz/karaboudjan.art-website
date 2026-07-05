import { initializeApp } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-app.js";
import { getFirestore, collection, getDocs, query, where, orderBy, limit } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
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

const PAGE_SIZE = 12;
let allBooks = [];   // cached in-memory for pagination
let currentPage = 1;

window.searchBooks = async function (searchText) {
  const box = document.getElementById("suggestions");
  if (!box) return;
  box.innerHTML = "";
  if (!searchText || !searchText.trim()) { box.style.display = "none"; return; }
  const q = query(
    collection(db, "books"),
    where("name", ">=", searchText),
    where("name", "<=", searchText + "\uf8ff"),
    orderBy("name"),
    limit(8),
  );
  const snap = await getDocs(q).catch(() => null);
  if (!snap || snap.empty) { box.style.display = "none"; return; }
  snap.forEach((doc) => {
    const b = doc.data();
    const item = document.createElement("div");
    item.classList.add("suggestion-item");
    item.textContent = b.name;
    item.onclick = () => { window.location.href = `details.html?id=${doc.id}`; };
    box.appendChild(item);
  });
  box.style.display = "block";
};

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
  const totalPages = Math.max(1, Math.ceil(allBooks.length / PAGE_SIZE));
  if (currentPage < 1) currentPage = 1;
  if (currentPage > totalPages) currentPage = totalPages;
  const start = (currentPage - 1) * PAGE_SIZE;
  const slice = allBooks.slice(start, start + PAGE_SIZE);

  grid.innerHTML = "";
  if (slice.length === 0) {
    grid.innerHTML = `<p class="library-empty">Nenhum livro encontrado.</p>`;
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
      item.addEventListener("click", () => { window.location.href = `details.html?id=${id}`; });
      grid.appendChild(item);
    });
  }
  info.textContent = `${currentPage} / ${totalPages}`;
  prev.disabled = currentPage <= 1;
  next.disabled = currentPage >= totalPages;
}

async function loadAllBooks() {
  const grid = document.getElementById("library-grid");
  grid.innerHTML = `<p class="library-empty">Carregando livros…</p>`;
  try {
    const q = query(collection(db, "books"), orderBy("name"));
    const snap = await getDocs(q);
    allBooks = [];
    snap.forEach((d) => allBooks.push({ id: d.id, book: d.data() }));
    renderPage();
  } catch (e) {
    console.error("library load failed", e);
    grid.innerHTML = `<p class="library-empty">Erro ao carregar livros.</p>`;
  }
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
  loadAllBooks();
});
