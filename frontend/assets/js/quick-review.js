/*
 * quick-review.js — Floating "＋ Review rápido" button + modal.
 *
 * One-click flow:
 *   1) User taps the FAB (bottom right).
 *   2) Modal opens with an OL-backed book search.
 *   3) User picks a book from the suggestions.
 *   4) User writes a short review body.
 *   5) One button publishes via /posts/publications with book_id linked.
 *
 * Zero page navigations. Auth-gated (button hidden if signed out).
 * Uses the same friendly-moderation apiFetch modal for suspension errors.
 */
import { auth, apiFetch, API, onAuthReady } from "./auth-lib.js";
import { alertDialog } from "./ui-modal.js";

const FAB_ID = "quick-review-fab";
const MODAL_ID = "quick-review-modal";

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}

function ensureFab() {
  if (document.getElementById(FAB_ID)) return;
  const btn = document.createElement("button");
  btn.id = FAB_ID;
  btn.type = "button";
  btn.className = "quick-review-fab";
  btn.setAttribute("aria-label", "Escrever review rápido");
  btn.dataset.testid = "quick-review-fab";
  btn.innerHTML = `
    <span class="quick-review-fab__icon" aria-hidden="true">✦</span>
    <span class="quick-review-fab__label">Review rápido</span>
  `;
  btn.addEventListener("click", openModal);
  document.body.appendChild(btn);
}

function removeFab() {
  const el = document.getElementById(FAB_ID);
  if (el) el.remove();
}

function closeModal() {
  const m = document.getElementById(MODAL_ID);
  if (m) m.remove();
  document.body.classList.remove("no-scroll");
}

/**
 * Opens the Quick Review modal.
 *
 * @param {object|null} preselected  Optional pre-selected book object
 *                                    ({id,title,author,cover_url,first_publish_year}).
 *                                    When provided, the book search step is skipped
 *                                    and the modal jumps straight to the review body.
 *                                    Used by `book-page.js` where the book is already
 *                                    the context of the whole page.
 */
export function openReviewModal(preselected = null) {
  openModal(preselected);
}

let selectedBook = null;
let searchDebounce = null;

function openModal(preselected = null) {
  if (document.getElementById(MODAL_ID)) return;
  selectedBook = null;

  const modal = document.createElement("div");
  modal.id = MODAL_ID;
  modal.className = "quick-review-modal";
  modal.dataset.testid = "quick-review-modal";
  modal.innerHTML = `
    <div class="quick-review-modal__backdrop" data-role="backdrop"></div>
    <div class="quick-review-modal__card" role="dialog" aria-modal="true" aria-labelledby="qr-title">
      <button type="button" class="quick-review-modal__close" data-role="close" aria-label="Fechar" data-testid="quick-review-close">×</button>
      <h2 id="qr-title" class="quick-review-modal__title">Review rápido</h2>
      <p class="quick-review-modal__subtitle">Encontre um livro no Open Library e escreva sua história em segundos.</p>

      <div class="quick-review-modal__search" data-role="search-block">
        <label for="qr-search" class="quick-review-modal__label">Busque o livro</label>
        <input type="search" id="qr-search" class="quick-review-modal__input"
               placeholder="Digite o título ou autor…"
               data-testid="quick-review-search"
               autocomplete="off" />
        <div class="quick-review-modal__suggestions" data-role="suggestions" data-testid="quick-review-suggestions"></div>
      </div>

      <div class="quick-review-modal__picked" data-role="picked" hidden>
        <div class="quick-review-modal__picked-cover" data-role="cover"></div>
        <div class="quick-review-modal__picked-body">
          <strong data-role="picked-title"></strong>
          <span data-role="picked-meta"></span>
          <button type="button" class="quick-review-modal__unpick" data-role="unpick" data-testid="quick-review-unpick">Trocar livro</button>
        </div>
      </div>

      <div class="quick-review-modal__body-block" data-role="body-block" hidden>
        <label for="qr-title-in" class="quick-review-modal__label">Título do seu review</label>
        <input type="text" id="qr-title-in" class="quick-review-modal__input"
               placeholder="Ex.: Uma jornada íntima entre humanidade e mito"
               maxlength="120"
               data-testid="quick-review-title" />

        <label for="qr-body-in" class="quick-review-modal__label">Sua história</label>
        <textarea id="qr-body-in" class="quick-review-modal__textarea"
                  placeholder="O que esse livro significou pra você? Sem spoilers pesados, por favor."
                  rows="6"
                  maxlength="4000"
                  data-testid="quick-review-body"></textarea>

        <div class="quick-review-modal__actions">
          <button type="button" class="quick-review-modal__cancel" data-role="close" data-testid="quick-review-cancel">Cancelar</button>
          <button type="button" class="quick-review-modal__publish" data-role="publish" data-testid="quick-review-publish">Publicar review</button>
        </div>
        <div class="quick-review-modal__err" data-role="err" aria-live="polite"></div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  document.body.classList.add("no-scroll");

  // Wire events
  modal.querySelectorAll('[data-role="close"], [data-role="backdrop"]').forEach((el) =>
    el.addEventListener("click", closeModal)
  );

  const searchInput = modal.querySelector("#qr-search");
  const suggBox = modal.querySelector('[data-role="suggestions"]');
  const searchBlock = modal.querySelector('[data-role="search-block"]');
  const picked = modal.querySelector('[data-role="picked"]');
  const bodyBlock = modal.querySelector('[data-role="body-block"]');

  searchInput.addEventListener("input", () => {
    clearTimeout(searchDebounce);
    const term = searchInput.value.trim();
    suggBox.innerHTML = "";
    if (term.length < 2) return;
    searchDebounce = setTimeout(() => runSearch(term, suggBox, (b) => {
      selectedBook = b;
      searchBlock.hidden = true;
      picked.hidden = false;
      picked.querySelector('[data-role="picked-title"]').textContent = b.title || "Sem título";
      picked.querySelector('[data-role="picked-meta"]').textContent =
        [b.author, b.first_publish_year].filter(Boolean).join(" · ");
      const cover = picked.querySelector('[data-role="cover"]');
      if (b.cover_url) {
        cover.innerHTML = `<img src="${b.cover_url}" alt="" loading="lazy" />`;
      } else {
        cover.innerHTML = `<div class="quick-review-modal__cover-placeholder">${esc((b.title || "?")[0])}</div>`;
      }
      bodyBlock.hidden = false;
      setTimeout(() => modal.querySelector("#qr-title-in")?.focus(), 60);
    }), 260);
  });

  modal.querySelector('[data-role="unpick"]').addEventListener("click", () => {
    selectedBook = null;
    picked.hidden = true;
    bodyBlock.hidden = true;
    searchBlock.hidden = false;
    searchInput.value = "";
    suggBox.innerHTML = "";
    searchInput.focus();
  });

  modal.querySelector('[data-role="publish"]').addEventListener("click", () => publishReview(modal));

  // When a book is pre-selected (from the book detail page), skip the search
  // step entirely and jump straight to the "your review" step.
  if (preselected && preselected.id) {
    selectedBook = preselected;
    searchBlock.hidden = true;
    picked.hidden = false;
    picked.querySelector('[data-role="picked-title"]').textContent = preselected.title || "Sem título";
    picked.querySelector('[data-role="picked-meta"]').textContent =
      [preselected.author, preselected.first_publish_year].filter(Boolean).join(" · ");
    const cover = picked.querySelector('[data-role="cover"]');
    if (preselected.cover_url) {
      cover.innerHTML = `<img src="${preselected.cover_url}" alt="" loading="lazy" />`;
    } else {
      cover.innerHTML = `<div class="quick-review-modal__cover-placeholder">${esc((preselected.title || "?")[0])}</div>`;
    }
    // "Trocar livro" makes little sense when we're already on that book's page —
    // hide the unpick affordance so users don't accidentally lose context.
    const unpick = picked.querySelector('[data-role="unpick"]');
    if (unpick) unpick.hidden = true;
    bodyBlock.hidden = false;
    setTimeout(() => modal.querySelector("#qr-title-in")?.focus(), 60);
  } else {
    setTimeout(() => searchInput.focus(), 60);
  }
}

async function runSearch(term, suggBox, onPick) {
  suggBox.innerHTML = `<div class="quick-review-modal__loading">Procurando no Open Library…</div>`;
  try {
    const r = await fetch(`${API}/books/search?q=${encodeURIComponent(term)}&limit=8`);
    if (!r.ok) {
      suggBox.innerHTML = `<div class="quick-review-modal__empty">Não foi possível buscar agora.</div>`;
      return;
    }
    const data = await r.json();
    const results = (data && data.results) || [];
    if (!results.length) {
      suggBox.innerHTML = `<div class="quick-review-modal__empty">Nenhum livro encontrado.</div>`;
      return;
    }
    suggBox.innerHTML = "";
    results.forEach((b) => {
      if (!b.id) return;
      const row = document.createElement("button");
      row.type = "button";
      row.className = "quick-review-modal__sugg";
      row.dataset.testid = `quick-review-sugg-${b.id}`;
      row.innerHTML = `
        <div class="quick-review-modal__sugg-cover">${
          b.cover_url
            ? `<img src="${b.cover_url}" alt="" loading="lazy" />`
            : `<div class="quick-review-modal__cover-placeholder">${esc((b.title || "?")[0])}</div>`
        }</div>
        <div class="quick-review-modal__sugg-body">
          <strong>${esc(b.title || "Sem título")}</strong>
          <span>${esc([b.author, b.first_publish_year].filter(Boolean).join(" · "))}</span>
        </div>
      `;
      row.addEventListener("click", () => onPick(b));
      suggBox.appendChild(row);
    });
  } catch (e) {
    console.warn("quick-review search failed", e);
    suggBox.innerHTML = `<div class="quick-review-modal__empty">Erro ao buscar. Tente novamente.</div>`;
  }
}

async function publishReview(modal) {
  const errEl = modal.querySelector('[data-role="err"]');
  const titleIn = modal.querySelector("#qr-title-in");
  const bodyIn  = modal.querySelector("#qr-body-in");
  const publishBtn = modal.querySelector('[data-role="publish"]');
  errEl.textContent = "";

  const title = (titleIn.value || "").trim();
  const body  = (bodyIn.value || "").trim();
  if (!selectedBook || !selectedBook.id) { errEl.textContent = "Escolha um livro primeiro."; return; }
  if (title.length < 3)                  { errEl.textContent = "Título muito curto."; return; }
  if (body.length < 20)                  { errEl.textContent = "Escreva pelo menos algumas frases sobre a leitura."; return; }

  publishBtn.disabled = true;
  publishBtn.textContent = "Publicando…";

  // Recommendation post = a review of a specific book (linked via book_id).
  const payload = {
    area: "books",
    title,
    blurb: body,
    book_id: selectedBook.id,
    is_official: false,
  };
  const r = await apiFetch("/posts/recommendations", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    if (r.status === 403) return; // apiFetch modal already handled it
    const txt = await r.text().catch(() => "");
    errEl.textContent = `Não foi possível publicar: ${txt || r.status}`;
    publishBtn.disabled = false;
    publishBtn.textContent = "Publicar review";
    return;
  }
  const created = await r.json().catch(() => ({}));
  closeModal();
  await alertDialog({
    title: "Review publicado! ✦",
    message: "Seu review já está no ar. Compartilhe com quem também vai amar.",
    confirmLabel: "Ver review",
  });
  if (created && created.id) {
    window.location.href = `/pages/post.html?id=${encodeURIComponent(created.id)}`;
  }
}

// Bootstrap — mount FAB only when user is signed in AND we're not on the
// book detail page (which already has a "Escrever review" button in the
// hero). Skipping it there avoids two redundant CTAs competing for
// attention + keeps the reading-list picker uncluttered.
const isBookDetailPage = () =>
  window.location.pathname.endsWith("/book.html") ||
  window.location.pathname.endsWith("/pages/book.html");

onAuthReady(() => {
  if (isBookDetailPage()) { removeFab(); return; }
  if (auth.currentUser) {
    ensureFab();
  } else {
    removeFab();
  }
});
auth.onAuthStateChanged((u) => {
  if (isBookDetailPage()) { removeFab(); return; }
  if (u) ensureFab(); else removeFab();
});
