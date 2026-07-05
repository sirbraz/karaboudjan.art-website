/*
 * index.js — Home-page orchestrator. All big feature logic lives in dedicated
 * modules (home-search.js, network-feed.js, explore-collections.js). This
 * file only wires them up and renders the classic book grid.
 */
import { collection, query, orderBy, limit, getDocs } from "https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js";
import { applyCover } from "./cover-fallback.js";
import { autoResumePush } from "./push-lib.js";

import { db } from "./home-search.js";
import { loadNetworkFeed } from "./network-feed.js";
import { loadExploreCollections, loadRecentCollections, wireExploreFilters } from "./explore-collections.js";

autoResumePush();

async function loadFeed() {
  const feedContainer = document.getElementById("feed");
  try {
    const q = query(collection(db, "books"), orderBy("timestamp", "desc"), limit(9));
    const querySnapshot = await getDocs(q);

    feedContainer.innerHTML = "";

    querySnapshot.forEach((doc) => {
      const book = doc.data();
      const bookId = doc.id;

      const card = document.createElement("div");
      card.classList.add("card");
      card.addEventListener("click", () => {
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

    setTimeout(() => {
      document.querySelectorAll(".card").forEach((card, index) => {
        card.classList.add("animate");
        card.style.animationDelay = `${index * 0.1}s`;
        card.addEventListener("animationend", () => {
          card.classList.remove("animate");
          card.style.opacity = 1;
        });
      });
    }, 100);
  } catch (error) {
    console.error("Erro ao buscar documentos do Firestore:", error);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  loadFeed();
  loadNetworkFeed();
  loadExploreCollections();
  loadRecentCollections();
  wireExploreFilters();
});
