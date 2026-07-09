/*
 * book-page.js — Public book landing page.
 *
 * URL: /pages/book.html?id=OL27512W
 *
 * Fetches:
 *   - /api/books/{ol_id}          → OL data (title/desc/cover/subjects)
 *   - /api/content/book/{id}/stats → Karaboudjan aggregate (rating avg + counts)
 *   - /api/books/{ol_id}/reviews  → Karaboudjan community reviews (curator_posts)
 *
 * Renders a rich share-friendly landing page. All content-stats interactions
 * (rating stars) are provided by content-stats.js — this module just mounts.
 */
import { API, apiFetch, auth, onAuthReady } from "./auth-lib.js";
import { mountContentStats } from "./content-stats.js";
import { openReviewModal } from "./quick-review.js";
import { proxied } from "./proxied.js";

const ESC = (s) => (s || "").replace(/[<>&"']/g, (m) => (
  { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
));

function getBookId() {
  const params = new URLSearchParams(window.location.search);
  return params.get("id");
}

function fmtDate(iso) {
  try {
    return new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "short", year: "numeric" });
  } catch { return ""; }
}

async function fetchBook(olId) {
  const r = await fetch(`${API}/books/${encodeURIComponent(olId)}`);
  return r.ok ? await r.json() : null;
}

async function fetchAuthorNames(authorKeys) {
  // OL work only gives us author `/authors/OLxxxA` keys; fetch names via
  // parallel /authors/{key}.json calls, capped at 3 to keep it cheap.
  if (!authorKeys || !authorKeys.length) return [];
  const capped = authorKeys.slice(0, 3);
  const names = await Promise.all(capped.map(async (k) => {
    if (!k) return null;
    const id = k.replace("/authors/", "");
    try {
      const r = await fetch(`https://openlibrary.org/authors/${encodeURIComponent(id)}.json`);
      if (!r.ok) return null;
      const d = await r.json();
      return d.name || null;
    } catch { return null; }
  }));
  return names.filter(Boolean);
}

async function fetchReviews(olId) {
  // Backend caps at 50; that's the working set for pagination on the client.
  const r = await fetch(`${API}/books/${encodeURIComponent(olId)}/reviews?limit=50`);
  return r.ok ? await r.json() : { results: [] };
}

// ---------------------------------------------------------------------------
// Reviews pagination — desktop 10/page (2 columns), mobile 5/page (1 column).
// State kept in module scope so pager buttons and resize can drive it.
// ---------------------------------------------------------------------------
const REVIEWS_DESKTOP_PER_PAGE = 10;
const REVIEWS_MOBILE_PER_PAGE  = 5;
const REVIEWS_MOBILE_QUERY     = "(max-width: 720px)";

const reviewsState = { all: [], page: 1 };

function reviewsPerPage() {
  return window.matchMedia && window.matchMedia(REVIEWS_MOBILE_QUERY).matches
    ? REVIEWS_MOBILE_PER_PAGE
    : REVIEWS_DESKTOP_PER_PAGE;
}

// Reddit-style bookmark/save icon — replaces the old heart. Filled version
// shown when the review has any saves so glanceable state stays honest.
function saveIconSvg(active) {
  const stroke = active ? "#B48C36" : "currentColor";
  const fill   = active ? "#B48C36" : "none";
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`;
}

function reviewCardHTML(r) {
  const author = r.author_name || r.author_username || "Anônimo";
  const isRec = r.kind === "recommendation";
  const kindBadge = isRec
    ? `<span class="book-review-card__kind book-review-card__kind--recommendation">Recomendações</span>`
    : `<span class="book-review-card__kind">Artigo</span>`;
  const avatarSrc = r.author_image ? proxied(r.author_image, { w: 80, q: 82 }) : "";
  const excerpt = (r.blurb || r.body_preview || "").slice(0, 260);
  const saves = r.favorite_count || 0;
  return `
    <a class="book-review-card" href="/pages/post.html?id=${encodeURIComponent(r.id)}" data-testid="book-review-${r.id}">
      <div class="book-review-card__head">
        <div class="book-review-card__avatar">
          ${avatarSrc
            ? `<img src="${avatarSrc}" alt="" loading="lazy" />`
            : `<div class="book-review-card__avatar-fallback">${ESC(author[0] || '?')}</div>`}
        </div>
        <div class="book-review-card__author">
          <strong>${ESC(author)}</strong>
          <span>@${ESC(r.author_username || '')} · ${ESC(fmtDate(r.created_at))}</span>
        </div>
        ${kindBadge}
      </div>
      <h3 class="book-review-card__title">${ESC(r.title || 'Sem título')}</h3>
      ${excerpt ? `<p class="book-review-card__excerpt">${ESC(excerpt)}${excerpt.length >= 260 ? '…' : ''}</p>` : ''}
      <div class="book-review-card__foot">
        <span class="book-review-card__stat" data-testid="book-review-votes-${r.id}">▲ ${r.vote_score || 0}</span>
        <span class="book-review-card__stat book-review-card__stat--save" data-testid="book-review-saves-${r.id}">${saveIconSvg(saves > 0)} ${saves}</span>
        <span class="book-review-card__stat" data-testid="book-review-comments-${r.id}">💬 ${r.comment_count || 0}</span>
      </div>
    </a>
  `;
}

function renderReviewsPage() {
  const el = document.getElementById("book-reviews");
  const pager = document.getElementById("book-reviews-pager");
  const info = pager.querySelector('[data-role="info"], .book-reviews__pager-info');
  const prevBtn = pager.querySelector('[data-role="prev"]');
  const nextBtn = pager.querySelector('[data-role="next"]');

  const all = reviewsState.all;
  if (!all.length) {
    el.innerHTML = `
      <div class="book-reviews__empty" data-testid="book-reviews-empty">
        <p>Ainda ninguém escreveu um review deste livro na Karaboudjan.</p>
        <p><strong>Seja o primeiro!</strong> Toque no botão <em>Escrever review</em> acima.</p>
      </div>
    `;
    pager.hidden = true;
    return;
  }

  const per = reviewsPerPage();
  const totalPages = Math.max(1, Math.ceil(all.length / per));
  if (reviewsState.page > totalPages) reviewsState.page = totalPages;
  if (reviewsState.page < 1) reviewsState.page = 1;
  const start = (reviewsState.page - 1) * per;
  const slice = all.slice(start, start + per);

  el.innerHTML = slice.map(reviewCardHTML).join("");
  el.dataset.perPage = String(per);   // used by CSS to swap 1↔2 columns
  el.dataset.testidPage = String(reviewsState.page);

  if (totalPages > 1) {
    pager.hidden = false;
    if (info) info.textContent = `${reviewsState.page} / ${totalPages}`;
    if (prevBtn) prevBtn.disabled = reviewsState.page <= 1;
    if (nextBtn) nextBtn.disabled = reviewsState.page >= totalPages;
  } else {
    pager.hidden = true;
  }
}

function renderReviews(reviews) {
  const countEl = document.getElementById("book-reviews-count");
  reviewsState.all = reviews || [];
  reviewsState.page = 1;
  countEl.textContent = String(reviewsState.all.length || 0);
  renderReviewsPage();
}

function wireReviewsPager() {
  const pager = document.getElementById("book-reviews-pager");
  if (!pager) return;
  const scrollToReviewsTop = () => {
    const section = document.querySelector('[data-testid="book-reviews-section"]');
    if (section) section.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  pager.addEventListener("click", (e) => {
    const btn = e.target.closest('[data-role]');
    if (!btn) return;
    if (btn.dataset.role === "prev") reviewsState.page = Math.max(1, reviewsState.page - 1);
    if (btn.dataset.role === "next") reviewsState.page += 1;   // clamped in renderReviewsPage
    renderReviewsPage();
    scrollToReviewsTop();
  });

  // Re-paginate when viewport crosses the mobile breakpoint so the card
  // count-per-page (10 vs 5) matches the visible column layout.
  let lastMobile = window.matchMedia(REVIEWS_MOBILE_QUERY).matches;
  window.addEventListener("resize", () => {
    const nowMobile = window.matchMedia(REVIEWS_MOBILE_QUERY).matches;
    if (nowMobile !== lastMobile) {
      lastMobile = nowMobile;
      reviewsState.page = 1;
      renderReviewsPage();
    }
  }, { passive: true });
}

function renderHero(book, authors) {
  document.getElementById("book-title").textContent = book.title || "Sem título";
  const authorEl = document.getElementById("book-author");
  authorEl.textContent = authors.length ? authors.join(" · ") : "Autor(a) desconhecido(a)";
  // Stash the resolved author line on the book so wireHeroButtons can pass it
  // into the Quick Review modal without another lookup.
  book._authorLabel = authors.length ? authors[0] : "";

  const coverEl = document.getElementById("book-hero-cover");
  if (book.cover_url_large || book.cover_url) {
    const src = book.cover_url_large || book.cover_url;
    coverEl.innerHTML = `<img src="${proxied(src, { w: 400, q: 82 })}" alt="Capa de ${ESC(book.title || 'livro')}" loading="eager" />`;
  } else {
    coverEl.innerHTML = `<div class="book-hero__cover-placeholder" aria-hidden="true">${ESC((book.title || '?')[0])}</div>`;
  }

  // Meta line: hide the vague "N subjects" counter — chips já mostram os temas.
  document.getElementById("book-meta").innerHTML = "";

  // Description
  const descEl = document.getElementById("book-description");
  if (book.description && book.description.trim().length > 20) {
    // OL descriptions can be markdown-ish; render as plain paragraphs.
    const paragraphs = book.description
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .slice(0, 8);
    descEl.innerHTML = paragraphs.map((p) => `<p>${ESC(p)}</p>`).join("");
  }
  // else: keep placeholder from the HTML

  // Subject chips
  const subjEl = document.getElementById("book-subjects");
  if (book.subjects && book.subjects.length) {
    subjEl.innerHTML = book.subjects.slice(0, 12).map((s) =>
      `<span class="book-subject-chip">${ESC(s)}</span>`
    ).join("");
  }

  // OG tags for share crawlers
  const ogTitle = document.getElementById("og-title");
  const ogDesc  = document.getElementById("og-desc");
  const ogImg   = document.getElementById("og-image");
  if (ogTitle) ogTitle.setAttribute("content", `${book.title} — Karaboudjan.art`);
  if (ogDesc)  ogDesc.setAttribute("content",
    (book.description || `Reviews e estatísticas da comunidade sobre "${book.title}".`).slice(0, 300));
  if (ogImg && book.cover_url_large) ogImg.setAttribute("content", book.cover_url_large);
  document.title = `${book.title} — Karaboudjan.art`;
}

function wireHeroButtons(book) {
  // "Escrever review" — opens the Quick Review modal with THIS book already
  // selected (skipping the OL search step). The floating FAB is hidden on
  // book pages so this hero CTA is the single entry point.
  document.getElementById("book-quick-review-btn").addEventListener("click", () => {
    if (!auth.currentUser) {
      window.location.href = `/pages/login.html?next=${encodeURIComponent(window.location.href)}`;
      return;
    }
    openReviewModal({
      id:      book.id,
      title:   book.title || "",
      author:  book._authorLabel || "",   // Populated by renderHero() when authors were resolved.
      cover_url: book.cover_url_large || book.cover_url || "",
      first_publish_year: book.first_publish_year || null,
    });
  });

  // Share
  document.getElementById("book-share-btn").addEventListener("click", async () => {
    const url = window.location.href;
    const title = book.title || "Karaboudjan.art";
    const text = `${title} — reviews e estatísticas da comunidade Karaboudjan`;
    if (navigator.share) {
      try { await navigator.share({ title, text, url }); } catch { /* cancelled */ }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      const btn = document.getElementById("book-share-btn");
      const label = btn.textContent;
      btn.textContent = "✓ Link copiado";
      setTimeout(() => { btn.innerHTML = label; }, 1600); // eslint-disable-line
    } catch { /* silent */ }
  });

  // Reading-list picker — Já li / Lendo / Quero ler / Parei de ler.
  // Uses the OL book id as-is on Karaboudjan (`reading_lists/{uid}_{ol_id}`).
  // Only shown for signed-in users.
  //
  // Behaviour: clicking the currently-active chip removes the book from the
  // shelf entirely (no dedicated "Remover" button). Same-chip-toggles-off
  // mirrors the comment-emoji reactions UX pattern.
  //
  // Cooldown: while a POST/DELETE is in flight, all chips are disabled to
  // prevent double-clicks racing the backend. Same pattern used across the
  // reaction system (wall.js line 193, etc.).
  const listPicker = document.getElementById("book-reading-list");
  const bookId = book.id;
  const buttons = Array.from(listPicker.querySelectorAll(".book-reading-list__btn"));
  const hint = listPicker.querySelector('.book-reading-list__hint');
  let currentList = null;
  let inflight = false;

  const paintList = (list) => {
    currentList = list || null;
    buttons.forEach((b) => b.classList.toggle("is-active", b.dataset.list === (list || "")));
    if (hint) hint.hidden = !list;
  };

  const setInflight = (busy) => {
    inflight = busy;
    buttons.forEach((b) => { b.disabled = busy; });
    listPicker.classList.toggle("is-busy", busy);
  };

  const setList = async (clickedList) => {
    if (inflight) return; // cooldown: ignore taps until request settles
    // Toggle-off: clicking the currently-active chip removes the book.
    const nextList = clickedList === currentList ? null : clickedList;
    const prev = currentList;
    // Optimistic paint (with cooldown lock)
    paintList(nextList);
    setInflight(true);
    let r;
    try {
      if (!nextList) {
        // Delete from whichever list the book is in right now.
        r = await apiFetch(`/lists/${encodeURIComponent(prev || "want")}/${encodeURIComponent(bookId)}`, { method: "DELETE" });
      } else {
        r = await apiFetch(`/lists/${encodeURIComponent(nextList)}`, {
          method: "POST",
          body: JSON.stringify({ book_id: bookId }),
        });
      }
    } finally {
      setInflight(false);
    }
    if (!r || !r.ok) paintList(prev); // revert on failure
  };

  onAuthReady(() => {
    if (!auth.currentUser) return;
    listPicker.hidden = false;
    apiFetch(`/books/${encodeURIComponent(bookId)}/status`, { silent403: true })
      .then((r) => r.ok ? r.json() : { list: null })
      .then((d) => paintList(d.list));
  });

  buttons.forEach((b) => {
    b.addEventListener("click", () => setList(b.dataset.list));
  });
}

async function boot() {
  const olId = getBookId();
  const loading = document.getElementById("book-loading");
  const content = document.getElementById("book-content");
  const errorEl = document.getElementById("book-error");
  if (!olId || !olId.startsWith("OL")) {
    loading.hidden = true;
    errorEl.hidden = false;
    return;
  }

  // Parallel fetch: book details + reviews.
  const [book, reviewsPayload] = await Promise.all([
    fetchBook(olId),
    fetchReviews(olId),
  ]);
  if (!book) {
    loading.hidden = true;
    errorEl.hidden = false;
    return;
  }

  // Author names (best-effort, doesn't block render)
  const authorNames = await fetchAuthorNames(book.author_keys);

  loading.hidden = true;
  content.hidden = false;

  renderHero(book, authorNames);
  renderReviews(reviewsPayload.results || []);
  wireReviewsPager();
  wireHeroButtons(book);

  // Mount the ratings/stats widget for this book.
  const mount = document.getElementById("content-stats-mount");
  if (mount) {
    onAuthReady(() => {
      mountContentStats(mount, { kind: "book", id: olId });
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
