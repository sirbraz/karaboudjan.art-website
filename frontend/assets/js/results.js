import { initializeApp } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-app.js";
import { getFirestore, collection, query, where, getDocs } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { proxied } from "./proxied.js";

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

// Inicializar Firebase e Firestore
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

// Obter o termo de busca da URL e convertê-lo para minúsculas
const urlParams = new URLSearchParams(window.location.search);
const searchQuery = urlParams.get("search").toLowerCase();  // Transformando o termo de pesquisa em minúsculas
document.getElementById("loading").textContent = `Buscando por: "${searchQuery}"`;

// Função auxiliar para extrair o ano de uma string de data
function getYearFromDateString(dateString) {
  if (!dateString) return "Ano desconhecido";
  
  if (/^\d{4}$/.test(dateString)) {
    // Caso a data seja apenas um ano (exemplo: "2023")
    return dateString;
  } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(dateString)) {
    // Caso a data esteja no formato completo "dd/mm/yyyy"
    const [day, month, year] = dateString.split("/").map(Number);
    return new Date(year, month - 1, day).getFullYear();
  }
  return "Ano desconhecido";
}

// Função para exibir os resultados da busca
async function displaySearchResults(queryText) {
  const resultsContainer = document.getElementById("results");
  const loadingMessage = document.getElementById("loading");

  try {
    const booksRef = collection(db, "books");
    // Usar `nameLowerCase` e buscar por valores em minúsculas
    const q = query(booksRef, where("nameLowerCase", ">=", queryText), where("nameLowerCase", "<=", queryText + "\uf8ff"));
    const querySnapshot = await getDocs(q);

    resultsContainer.innerHTML = ""; // Limpar resultados anteriores

    if (querySnapshot.empty) {
      loadingMessage.textContent = "Nenhum resultado encontrado.";
    } else {
      loadingMessage.style.display = "none"; // Ocultar mensagem de carregamento

      querySnapshot.forEach((doc) => {
        const book = doc.data();

        // Criar elemento de item de livro
        const bookItem = document.createElement("div");
        bookItem.classList.add("book-item");

        const bookCover = document.createElement("div");
        bookCover.classList.add("cover");
        bookCover.style.backgroundImage = `url(${proxied(book.cover, { w: 400, q: 80 }) || 'assets/img/default-cover.jpg'})`;

        const bookTitle = document.createElement("h3");
        bookTitle.textContent = book.name || "Título desconhecido";

        const bookYear = document.createElement("p");
        bookYear.textContent = book.date ? getYearFromDateString(book.date) : "Ano Desconhecido";
        bookItem.appendChild(bookYear);

        // Adicionar elementos ao item de livro
        bookItem.appendChild(bookCover);
        bookItem.appendChild(bookTitle);
        bookItem.appendChild(bookYear);

        // Configurar link para a página de detalhes do livro
        bookItem.addEventListener("click", () => {
          window.location.href = `details.html?id=${doc.id}`;
        });

        bookItem.style.cursor = "pointer";
    bookItem.addEventListener("mouseover", () => {
      bookItem.style.opacity = "0.8";
    });
    bookItem.addEventListener("mouseleave", () => {
      bookItem.style.opacity = "1";
    });

        // Adicionar o item de livro ao contêiner de resultados
        resultsContainer.appendChild(bookItem);
      });
    }
  } catch (error) {
    loadingMessage.textContent = "Erro ao buscar resultados.";
    console.error("Erro ao buscar resultados:", error);
  }
}

// Executar a função com o termo de busca
if (searchQuery) {
  displaySearchResults(searchQuery);
}
