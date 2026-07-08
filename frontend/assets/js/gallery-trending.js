/*
 * gallery-trending.js — small "Em alta esta semana" strip on the Gallery hub.
 * Renders up to 3 top trending posts from /api/posts/trending. Section stays
 * hidden if there's no signal — no empty placeholder in the hall.
 */
import { API, BOOKMARK_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };

function coverFor(p) {
  // Try book cover if the recommendation is tied to a book, else a tinted
  // gradient by area so the strip never renders broken.
  if (p.author_image) return proxied(p.author_image, { w: 200, q: 78 });
  return null;
}

async function loadTrending() {
  const section = document.getElementById("gallery-trending");
  const list = document.getElementById("gallery-trending-list");
  if (!section || !list) return;
  try {
    const r = await fetch(`${API}/posts/trending?limit=3`);
    if (!r.ok) return;
    const { results } = await r.json();
    if (!Array.isArray(results) || results.length === 0) return;

    list.innerHTML = results.map((p, i) => {
      const cover = coverFor(p);
      const areaLbl = AREA_LABEL[p.area] || p.area || "";
      const title = p.title || "(sem título)";
      const author = p.author_name || p.author_username || "Curador";
      const engagement =
        (p.favorite_count || 0) +
        (p.share_count || 0) * 2 +
        (p.comment_count || 0);
      const avatar = cover
        ? `<img class="gt-item__avatar" src="${cover}" alt="" onerror="this.remove()"/>`
        : `<span class="gt-item__avatar gt-item__avatar--fallback gt-item__avatar--${p.area || 'books'}"></span>`;
      return `
        <li class="gt-item" data-testid="gallery-trending-item-${p.id}">
          <a class="gt-item__link" href="post.html?id=${encodeURIComponent(p.id)}">
            <span class="gt-item__rank" aria-label="Posição ${i+1}">#${i+1}</span>
            ${avatar}
            <div class="gt-item__body">
              <span class="gt-item__pills">
                <span class="gt-item__area gt-item__area--${p.area || 'books'}">${areaLbl}</span>
                <span class="gt-item__flame" data-testid="gallery-trending-flame">🔥 Em alta</span>
              </span>
              <h3 class="gt-item__title">${esc(title)}</h3>
              <span class="gt-item__meta">por ${esc(author)} · ${BOOKMARK_SVG} ${p.favorite_count || 0} · 💬 ${p.comment_count || 0}</span>
            </div>
          </a>
        </li>`;
    }).join("");
    section.hidden = false;
  } catch (e) {
    console.warn("gallery trending failed", e);
  }
}

window.addEventListener("DOMContentLoaded", loadTrending);
