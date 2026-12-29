import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getFirestore, doc, getDoc, collection, query, where, getDocs } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { proxied } from "./proxied.js";
import { applyCover, applyImgCover } from "./cover-fallback.js";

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

function getBookIdFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return params.get("id");
}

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

// Função para carregar os detalhes do livro
async function loadBookDetails() {
  const bookId = getBookIdFromUrl();
  if (!bookId) {
    document.getElementById("title").textContent = "Livro não encontrado.";
    return;
  }

  const bookRef = doc(db, "books", bookId);
  const bookSnap = await getDoc(bookRef);

  if (bookSnap.exists()) {
    const book = bookSnap.data();
    document.getElementById("title").textContent = book.name || "Título Desconhecido";
    document.getElementById("author").textContent = book.author || "Autor Desconhecido";
    document.getElementById("genre").textContent = book.genre || "N/A";
    document.getElementById("date").textContent = book.date ? getYearFromDateString(book.date) : "N/A";
    document.getElementById("pages").textContent = book.pages || "N/A";
    document.getElementById("publisher").textContent = book.publisher || "N/A";

    const synopsisElement = document.getElementById("synopsis");
    const synopsisTitle = document.getElementById("synopsisTitle");

    if (book.synopsis) {
      synopsisTitle.style.display = "block";
      synopsisElement.innerHTML = book.synopsis;
    } else {
      synopsisElement.textContent = "N/A";
      synopsisTitle.style.display = "none";
    }

    const coverElement = document.getElementById("cover");
    const spineGradient = "linear-gradient(to right, rgb(255, 255, 255, 0.2) 3px, rgba(255, 255, 255, 0.5) 5px, rgba(255, 255, 255, 0.25) 7px, rgba(255, 255, 255, 0.25) 10px, transparent 12px, transparent 16px, rgba(255, 255, 255, 0.25) 17px, transparent 22px)";
    if (book.cover) {
      applyCover(coverElement, book.cover, book.name, {
        w: 1000,
        q: 85,
        gradient: spineGradient,
      });
      coverElement.classList.add("visible");
    } else {
      applyCover(coverElement, "", book.name);
      coverElement.classList.add("visible");
    }

    loadMoreBooks(book.author, bookId);
  } else {
    document.getElementById("title").textContent = "Livro não encontrado.";
  }
}

// Função para exibir mais livros do mesmo autor
async function loadMoreBooks(authorName, currentBookId) {
  const bookCarousel = document.getElementById("book-carousel");
  const authorSpan = document.getElementById("author-name");
  const moreBooksSection = document.getElementById("more-books");
  const moreBooksTitle = document.getElementById("more-books-section-title");

  authorSpan.textContent = authorName;

  const q = query(
    collection(db, "books"),
    where("author", "==", authorName)
  );

  const querySnapshot = await getDocs(q);
  let bookCount = 0;

  querySnapshot.forEach((doc) => {
    const book = doc.data();
    
    if (doc.id === currentBookId) return;

    bookCount++;

    const bookItem = document.createElement("div");
    bookItem.classList.add("book-item");

    const bookCover = document.createElement("img");
    bookCover.alt = book.name || "Livro sem título";
    applyImgCover(bookCover, book.cover, book.name, { w: 400, q: 80 });
    bookItem.appendChild(bookCover);

    const bookTitle = document.createElement("h3");
    bookTitle.textContent = book.name || "Título Desconhecido";
    bookItem.appendChild(bookTitle);

    const bookYear = document.createElement("p");
    bookYear.textContent = book.date ? getYearFromDateString(book.date) : "Ano Desconhecido";
    bookItem.appendChild(bookYear);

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

    bookCarousel.appendChild(bookItem);
  });

  if (bookCount >= 1) {
    moreBooksSection.style.display = "block";
    moreBooksTitle.style.display = "block";
  } else {
    moreBooksSection.style.display = "none";
    moreBooksTitle.style.display = "none";
  }
}

function toggleSynopsis() {
  const synopsis = document.getElementById("synopsis");
  const toggleButton = document.getElementById("toggleButton");
  synopsis.classList.toggle("expanded");
  toggleButton.textContent = synopsis.classList.contains("expanded") ? "Menos" : "Mais";
}

window.addEventListener("DOMContentLoaded", () => {
  loadBookDetails();
  document.getElementById("toggleButton").addEventListener("click", toggleSynopsis);
});
