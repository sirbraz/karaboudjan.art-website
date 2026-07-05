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
window.addEventListener('DOMContentLoaded', () => {
  loadFeed();
  loadNetworkFeed();
  loadExploreCollections();
});

// -----------------------------------------------------------------------
// "Da sua rede" — personalized feed of posts from users we follow
// -----------------------------------------------------------------------
import { auth, apiFetch } from "./auth-lib.js";
import { autoResumePush } from "./push-lib.js";
autoResumePush();

function setFavState(btn, favorited) {
  btn.classList.toggle("is-favorited", favorited);
  const span = btn.querySelector("span");
  if (span) span.textContent = favorited ? "Favorito" : "Favoritar";
}
function setFollowBtnState(btn, following) {
  btn.classList.toggle("is-following", following);
  btn.textContent = following ? "Seguindo" : "Seguir";
}

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries" };
function fmtDate(iso) {
  try { return new Date(iso).toLocaleString("pt-BR", { day: "numeric", month: "short" }); }
  catch { return ""; }
}
function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({"<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;"}[m]));
}

async function loadNetworkFeed() {
  // Wait for auth state
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (!auth.currentUser) return;
  const section = document.getElementById("network-feed");
  const wrap    = document.getElementById("network-feed-items");
  if (!section || !wrap) return;

  try {
    const r = await apiFetch("/feed?limit=12");
    if (!r.ok) return;
    const { results } = await r.json();
    if (!results || !results.length) return;

    section.hidden = false;
    wrap.innerHTML = results.map((p) => {
      const av = p.author_image
        ? `<img class="network-post__avatar" src="${p.author_image.startsWith('/api/') ? p.author_image : proxied(p.author_image,{w:80,q:80})}" alt="" onerror="this.remove()"/>`
        : `<span class="network-post__avatar network-post__avatar--initial">${(p.author_name || p.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
      const badge = p.author_is_curator
        ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
        : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
      const kindLabel = p.kind === "recommendation" ? "Recomendação" : "Publicação";
      const preview = (p.blurb || p.body || "").slice(0, 200);
      const shareUrl = `${window.location.origin}/pages/post.html?id=${encodeURIComponent(p.id)}`;
      const isOwnPost = auth.currentUser && p.author_uid === auth.currentUser.uid;
      return `
        <article class="network-post" data-testid="network-post-${p.id}" data-post-id="${p.id}" data-author="${p.author_username || ''}" data-author-uid="${p.author_uid || ''}">
          <header class="network-post__meta">
            <a class="network-post__author" href="pages/profile.html?u=${encodeURIComponent(p.author_username || '')}">
              ${av}
              <span class="network-post__name">${esc(p.author_name || p.author_username)}${badge}</span>
            </a>
            <span class="network-post__area">${AREA_LABEL[p.area] || p.area}</span>
            <span class="network-post__kind">${kindLabel}</span>
            <time class="network-post__time">${fmtDate(p.created_at)}</time>
          </header>
          <a class="network-post__title-link" href="pages/post.html?id=${encodeURIComponent(p.id)}">
            <h3 class="network-post__title">${esc(p.title)}</h3>
          </a>
          <p class="network-post__body">${esc(preview)}${(p.blurb || p.body || "").length > 200 ? "…" : ""}</p>
          <div class="network-post__stats" data-testid="network-stats-${p.id}">
            <span class="stat" data-testid="stat-fav-${p.id}" aria-label="${p.favorite_count || 0} favoritos"><span class="stat__icon" aria-hidden="true">❤</span> ${p.favorite_count || 0}</span>
            <span class="stat" data-testid="stat-cmt-${p.id}" aria-label="${p.comment_count || 0} comentários"><span class="stat__icon" aria-hidden="true">💬</span> ${p.comment_count || 0}</span>
            <span class="stat" data-testid="stat-shr-${p.id}" aria-label="${p.share_count || 0} compartilhamentos"><span class="stat__icon" aria-hidden="true">↗</span> ${p.share_count || 0}</span>
          </div>
          <footer class="network-post__footer">
            ${isOwnPost ? "" : `
              <button class="follow-btn follow-btn--card" data-follow="${p.author_username || ''}" data-testid="network-follow-${p.id}" hidden>…</button>
            `}
            <button class="favorite-btn" data-post="${p.id}" data-testid="network-favorite-${p.id}" aria-label="Favoritar">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
              <span>Favoritar</span>
            </button>
            <button class="network-post__share" data-share="${shareUrl}" data-testid="network-share-${p.id}" aria-label="Compartilhar">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
              <span>Compartilhar</span>
            </button>
          </footer>
        </article>`;
    }).join("");

    // Share button — copy URL to clipboard AND ping backend to notify author.
    wrap.querySelectorAll(".network-post__share").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const url = btn.dataset.share;
        try { await navigator.clipboard.writeText(url); }
        catch { window.prompt("Copie o link:", url); }
        const span = btn.querySelector("span");
        const original = span.textContent;
        span.textContent = "Copiado!";
        btn.classList.add("is-copied");
        setTimeout(() => { span.textContent = original; btn.classList.remove("is-copied"); }, 1600);
        // Register share (fire-and-forget) if logged in
        const card = btn.closest("article.network-post");
        const postId = card?.dataset.postId;
        if (postId && auth.currentUser) {
          try {
            const r = await apiFetch(`/posts/${postId}/share`, { method: "POST" });
            if (r.ok) {
              const shr = card?.querySelector(`[data-testid="stat-shr-${postId}"]`);
              if (shr) shr.innerHTML = `<span class="stat__icon">↗</span> ${(await r.json()).share_count}`;
            }
          } catch { void 0; }
        }
      });
    });

    // Favorite button — POST/DELETE /api/favorites/{post_id} + update local counter
    for (const btn of wrap.querySelectorAll(".favorite-btn")) {
      const postId = btn.dataset.post;
      try {
        const r = await apiFetch(`/favorites/${postId}/status`);
        if (r.ok) {
          const { favorited } = await r.json();
          setFavState(btn, !!favorited);
        }
      } catch { void 0; }
      btn.addEventListener("click", async () => {
        const was = btn.classList.contains("is-favorited");
        btn.disabled = true;
        setFavState(btn, !was);
        try {
          const r = await apiFetch(`/favorites/${postId}`, { method: was ? "DELETE" : "POST" });
          if (!r.ok) throw new Error(await r.text());
          // Update visible fav counter optimistically
          const card = btn.closest("article.network-post");
          const stat = card?.querySelector(`[data-testid="stat-fav-${postId}"]`);
          if (stat) {
            const cur = parseInt(stat.textContent.replace(/\D/g, ""), 10) || 0;
            const next = Math.max(0, cur + (was ? -1 : 1));
            stat.innerHTML = `<span class="stat__icon">❤</span> ${next}`;
          }
        } catch {
          setFavState(btn, was);
        } finally { btn.disabled = false; }
      });
    }

    // Follow button — POST/DELETE /api/follow/{username}
    for (const btn of wrap.querySelectorAll(".follow-btn--card")) {
      const uname = btn.dataset.follow;
      if (!uname) continue;
      btn.hidden = false;
      try {
        const r = await apiFetch(`/follow/${encodeURIComponent(uname)}/status`);
        if (r.ok) {
          const { following, self } = await r.json();
          if (self) { btn.hidden = true; continue; }
          setFollowBtnState(btn, !!following);
        }
      } catch { void 0; }
      btn.addEventListener("click", async () => {
        const was = btn.classList.contains("is-following");
        btn.disabled = true;
        setFollowBtnState(btn, !was);
        try {
          const r = await apiFetch(`/follow/${encodeURIComponent(uname)}`, { method: was ? "DELETE" : "POST" });
          if (!r.ok) throw new Error(await r.text());
        } catch {
          setFollowBtnState(btn, was);
        } finally { btn.disabled = false; }
      });
    }
  } catch (e) { console.warn("network feed failed", e); }
}


// -----------------------------------------------------------------------
// "Explorar coleções" — public curated collections feed
// -----------------------------------------------------------------------
async function loadExploreCollections() {
  const section = document.getElementById("explore-collections");
  const grid = document.getElementById("explore-collections-grid");
  if (!section || !grid) return;
  try {
    const r = await fetch(`${API}/collections/popular?limit=12`);
    if (!r.ok) return;
    const { results } = await r.json();
    if (!Array.isArray(results) || results.length === 0) return;

    section.hidden = false;
    grid.innerHTML = results.map((entry) => {
      const c = entry.collection || {};
      const owner = entry.owner || {};
      const previews = (entry.preview_posts || []).slice(0, 4);
      const link = `pages/collection.html?id=${encodeURIComponent(c.id)}`;

      // Build the 2x2 cover using author avatars, area-tinted fallbacks (matches collection.html)
      const tiles = [];
      for (let i = 0; i < 4; i++) {
        const p = previews[i];
        if (p && p.author_image) {
          const url = p.author_image.startsWith("/api/") ? p.author_image : proxied(p.author_image, { w: 300, q: 80 });
          tiles.push(`<div class="exp-col-card__cover-tile" style="background-image:url('${url}')"></div>`);
        } else if (p) {
          const areaColor = p.area === "films" ? "#5B21B6" : (p.area === "series" ? "#065F46" : "#0088A9");
          const initial = (p.author_name || p.author_username || "?").trim().slice(0, 1).toUpperCase();
          tiles.push(`<div class="exp-col-card__cover-tile" style="background:linear-gradient(135deg, ${areaColor}, #24252A);display:flex;align-items:center;justify-content:center;color:#fff;font-family:'Libre Baskerville',serif;font-size:1.1rem;">${initial}</div>`);
        } else {
          tiles.push(`<div class="exp-col-card__cover-tile"></div>`);
        }
      }
      const coverHTML = previews.length
        ? `<div class="exp-col-card__cover">${tiles.join("")}</div>`
        : `<div class="exp-col-card__cover exp-col-card__cover--empty">Coleção vazia</div>`;

      const ownerAvatar = owner.image
        ? `<img class="exp-col-card__avatar" src="${owner.image.startsWith('/api/') ? owner.image : proxied(owner.image, { w: 64, q: 80 })}" alt="" onerror="this.remove()"/>`
        : `<span class="exp-col-card__avatar">${(owner.name || owner.username || "?").trim().slice(0,1).toUpperCase()}</span>`;

      const badge = owner.is_curator
        ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
        : (owner.verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");

      return `
        <a class="exp-col-card" href="${link}"
           data-testid="explore-col-${c.id}"
           data-col-id="${c.id}">
          ${coverHTML}
          <div class="exp-col-card__body">
            <h3 class="exp-col-card__title">${esc(c.name || "Coleção")}</h3>
            ${c.description ? `<p class="exp-col-card__desc">${esc(c.description)}</p>` : ""}
            <div class="exp-col-card__owner">
              ${ownerAvatar}
              <span>${esc(owner.name || owner.username || "Anônimo")}${badge}</span>
              <span class="exp-col-card__count">${c.item_count || 0} ${(c.item_count === 1) ? "item" : "itens"}</span>
            </div>
          </div>
        </a>`;
    }).join("");
  } catch (e) {
    console.warn("explore collections failed", e);
  }
}
