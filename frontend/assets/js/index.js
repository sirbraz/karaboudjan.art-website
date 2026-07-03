import { initializeApp } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-app.js";
import { getFirestore, collection, query, where, orderBy, limit, getDocs } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { proxied } from "./proxied.js";
import { applyCover } from "./cover-fallback.js";
import { API, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";

// Configuração do Firebase
const firebaseConfig = {
  apiKey: "AIzaSyBY5y6ZbypFoLx3zhyLW1BVOJAq11Pk1p4",
  authDomain: "blog-212cc.firebaseapp.com",
  projectId: "blog-212cc",
  storageBucket: "blog-212cc.appspot.com",
  messagingSenderId: "129403661971",
  appId: "1:129403661971:web:c5378f587ff417e3732766",
  measurementId: "G-YBBXBBLZ8R"
};

// Inicializa o Firebase e o Firestore
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

let searchAbort = 0;

// Função para buscar livros + usuários no Firestore conforme o usuário digita
async function searchBooks(searchText) {
  const suggestionsContainer = document.getElementById("suggestions");
  suggestionsContainer.innerHTML = "";

  if (searchText.trim() === "") {
    suggestionsContainer.style.display = "none";
    return;
  }

  const myToken = ++searchAbort;

  // Kick off books + users in parallel
  const booksRef = collection(db, "books");
  const q = query(booksRef, where("name", ">=", searchText), where("name", "<=", searchText + "\uf8ff"), orderBy("name"), limit(5));
  const booksP = getDocs(q).then((s) => s.docs).catch(() => []);
  const usersP = fetch(`${API}/users/search?q=${encodeURIComponent(searchText)}&limit=5`)
    .then((r) => (r.ok ? r.json() : { results: [] }))
    .then((d) => d.results || [])
    .catch(() => []);
  const [bookDocs, users] = await Promise.all([booksP, usersP]);
  if (myToken !== searchAbort) return; // stale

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

// Função para carregar o feed de livros do Firestore
async function loadFeed() {
  const feedContainer = document.getElementById("feed");

  try {
    const q = query(collection(db, "books"), orderBy("timestamp", "desc"), limit(9));
    const querySnapshot = await getDocs(q);

    feedContainer.innerHTML = "";

    querySnapshot.forEach((doc, index) => {
      const book = doc.data();
      const bookId = doc.id; // Captura o ID do documento

      // Cria o card com os dados do Firestore
      const card = document.createElement("div");
      card.classList.add("card");

      // Adiciona um evento de clique para redirecionar à página de detalhes
      card.addEventListener('click', () => {
        window.location.href = `pages/details.html?id=${bookId}`;
      });

      const genre = document.createElement("p");
      genre.classList.add("card__category");
      genre.textContent = book.genre || "Unknown Genre";

      const name = document.createElement("p");
      name.classList.add("card__title");
      name.textContent = book.name || "Untitled";

      if (book.cover) {
        applyCover(card, book.cover, book.name, {
          w: 800,
          q: 82,
          gradient: "linear-gradient(to top, rgba(0, 0, 0, 0.7), rgba(0, 0, 0, 0))",
        });
      } else {
        applyCover(card, "", book.name);
      }

      card.appendChild(genre);
      card.appendChild(name);
      feedContainer.appendChild(card);
    });

    // Aplica a animação de entrada após todos os cards serem renderizados
    setTimeout(() => {
      document.querySelectorAll('.card').forEach((card, index) => {
        card.classList.add('animate');
        card.style.animationDelay = `${index * 0.1}s`;

        // Remove a classe "animate" após a animação terminar
        card.addEventListener('animationend', () => {
          card.classList.remove('animate');
          card.style.opacity = 1;
        });
      });
    }, 100); // Delay de 100ms para garantir que todos os elementos estejam no DOM
  } catch (error) {
    console.error("Erro ao buscar documentos do Firestore:", error);
  }
}

// Carrega o feed quando o DOM estiver pronto
window.addEventListener('DOMContentLoaded', loadFeed);
