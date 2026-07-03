import { initializeApp } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-app.js";
import { getFirestore, collection, query, where, orderBy, limit, getDocs } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { proxied } from "./proxied.js";
import { applyCover } from "./cover-fallback.js";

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

// Função para buscar livros no Firestore conforme o usuário digita
async function searchBooks(searchText) {
  const suggestionsContainer = document.getElementById("suggestions");
  suggestionsContainer.innerHTML = ""; // Limpa sugestões anteriores

  if (searchText.trim() === "") {
    suggestionsContainer.style.display = "none";
    return;
  }

  // Consulta Firestore para encontrar livros cujo nome começa com o texto digitado
  const booksRef = collection(db, "books");
  const q = query(booksRef, where("name", ">=", searchText), where("name", "<=", searchText + "\uf8ff"), orderBy("name"), limit(5));
  const querySnapshot = await getDocs(q);

  if (querySnapshot.empty) {
    suggestionsContainer.style.display = "none";
    return;
  }

  // Exibe as sugestões
  querySnapshot.forEach((doc) => {
    const book = doc.data();
    const suggestionItem = document.createElement("div");
    suggestionItem.classList.add("suggestion-item");
    suggestionItem.textContent = book.name;
    
    suggestionItem.onclick = () => {
      window.location.href = `details.html?id=${doc.id}`;
    };

    suggestionsContainer.appendChild(suggestionItem);
  });

  suggestionsContainer.style.display = "block"; // Exibe sugestões
}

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
