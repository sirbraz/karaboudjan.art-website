import { initializeApp } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-app.js";
import { getFirestore, collection, getDocs } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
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

// Função para exibir todos os livros da coleção "library"
async function displayLibraryBooks() {
  const libraryContainer = document.querySelector(".feed");
  libraryContainer.innerHTML = "<p>Carregando livros...</p>"; // Mensagem de carregamento

  try {
    const booksRef = collection(db, "books");
    const querySnapshot = await getDocs(booksRef);

    libraryContainer.innerHTML = ""; // Limpar mensagem de carregamento

    if (querySnapshot.empty) {
      libraryContainer.innerHTML = "<p>Nenhum livro encontrado.</p>";
    } else {
      querySnapshot.forEach((doc) => {
        const book = doc.data();

        // Criar elemento de item de livro
        const bookItem = document.createElement("div");
        bookItem.classList.add("book-item");

        const bookCover = document.createElement("div");
        bookCover.classList.add("cover");
        bookCover.style.backgroundImage = `url(${proxied(book.cover, { w: 400, q: 80 }) || 'assets/img/default-cover.jpg'})`;

        // Definir o título do livro com limite de 30 caracteres
        const bookTitle = document.createElement("h3");
        bookTitle.textContent = book.name.length > 30 ? book.name.slice(0, 30) + "..." : book.name || "Título desconhecido";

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
        libraryContainer.appendChild(bookItem);
      });
    }
  } catch (error) {
    libraryContainer.innerHTML = "<p>Erro ao carregar livros.</p>";
    console.error("Erro ao carregar livros:", error);
  }
}

// Chamar a função ao carregar a página
window.addEventListener("DOMContentLoaded", () => {
  displayLibraryBooks().catch((error) => {
    console.error("Erro ao inicializar a exibição de livros:", error);
  });
});
