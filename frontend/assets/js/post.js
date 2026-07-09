/*
 * post.js — Full render of a single publication or recommendation
 * via /api/posts/{id}. Includes share-to-clipboard button.
 */
import { API, VERIFIED_SVG, CURATOR_SVG, SHARE_SVG, auth, apiFetch, onAuthReady } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { sanitizeHtml, mountRichEditor } from "./editor-lib.js";
import { openCropModal } from "./crop-lib.js";

/**
 * Fetch OL metadata for the post's book and populate the book chip.
 * Fails silent on network errors — the chip simply stays hidden.
 */
async function hydrateBookChip(olId) {
  const chip = document.getElementById("post-book-chip");
  if (!chip) return;
  try {
    // Parallel fetches: OL work details + Karaboudjan community stats.
    // Both are non-critical — the chip renders as soon as OL responds and
    // stats populate a second later. Fails silent on errors.
    const [workRes, statsRes] = await Promise.all([
      fetch(`${API}/books/${encodeURIComponent(olId)}`).then((r) => r.ok ? r.json() : null),
      fetch(`${API}/content/book/${encodeURIComponent(olId)}/stats`).then((r) => r.ok ? r.json() : null),
    ]);
    if (!workRes || !workRes.title) return;
    const title = workRes.title;
    // Best-effort author name via /authors/{key}.json (first key only)
    let authorName = "";
    if (workRes.author_keys && workRes.author_keys.length) {
      const authorKey = (workRes.author_keys[0] || "").replace("/authors/", "");
      if (authorKey) {
        try {
          const ar = await fetch(`https://openlibrary.org/authors/${encodeURIComponent(authorKey)}.json`);
          if (ar.ok) { const ad = await ar.json(); authorName = ad.name || ""; }
        } catch { /* silent */ }
      }
    }
    chip.href = `book.html?id=${encodeURIComponent(olId)}`;
    chip.querySelector('[data-role="title"]').textContent = title;
    chip.querySelector('[data-role="author"]').textContent = authorName || "Autor(a) desconhecido(a)";
    const coverEl = chip.querySelector('[data-role="cover"]');
    if (workRes.cover_url) {
      coverEl.innerHTML = `<img src="${proxied(workRes.cover_url, { w: 160, q: 82 })}" alt="" loading="lazy" />`;
    } else {
      coverEl.innerHTML = `<div class="post-view__book-chip-fallback">${(title[0] || '?').toUpperCase()}</div>`;
    }

    // Karaboudjan community stats — show any meaningful signal we have.
    // The chip becomes a mini leaderboard card that hooks new visitors
    // before they even scroll: "esse livro é 4.2/5 · 127 leitores".
    if (statsRes) {
      const statsEl = chip.querySelector('[data-role="stats"]');
      const ratingEl = chip.querySelector('[data-role="rating"]');
      const readersEl = chip.querySelector('[data-role="readers"]');
      const readingEl = chip.querySelector('[data-role="reading"]');
      const rating = statsRes.avg_rating;
      const ratingCount = statsRes.rating_count || 0;
      const readers = statsRes.reader_count || 0;
      const reading = statsRes.reading_count || 0;
      let anyStat = false;
      if (typeof rating === "number" && rating > 0) {
        ratingEl.innerHTML = `<span class="post-view__book-chip-star" aria-hidden="true">★</span>${rating.toFixed(1)}<span class="post-view__book-chip-muted">/5</span>${ratingCount > 1 ? ` <span class="post-view__book-chip-muted">(${ratingCount})</span>` : ''}`;
        anyStat = true;
      } else {
        ratingEl.hidden = true;
      }
      if (readers > 0) {
        readersEl.textContent = `${readers} leitor${readers === 1 ? '' : 'es'}`;
        anyStat = true;
      } else {
        readersEl.hidden = true;
      }
      if (reading > 0) {
        readingEl.textContent = `${reading} lendo agora`;
        readingEl.hidden = false;
        anyStat = true;
      }
      statsEl.hidden = !anyStat;
    }

    chip.hidden = false;
  } catch (e) {
    console.warn("book chip hydration failed", e);
  }
}

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };
const PLACEHOLDER_PALETTE = [
  ["#24252A", "#8B2325"], ["#0f172a", "#0088A9"], ["#7c2d12", "#f59e0b"],
  ["#064e3b", "#10b981"], ["#4c1d95", "#8b5cf6"], ["#831843", "#ec4899"],
  ["#065f46", "#22d3ee"], ["#3f0663", "#c026d3"],
];
function paletteFor(seed) {
  const s = (seed || "").toString();
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return PLACEHOLDER_PALETTE[h % PLACEHOLDER_PALETTE.length];
}

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
function fmtDate(iso) {
  try { return new Date(iso).toLocaleString("pt-BR", { day: "numeric", month: "long", year: "numeric" }); }
  catch { return ""; }
}
function fmtDateTime(iso) {
  try {
    return new Date(iso).toLocaleString("pt-BR", {
      day: "numeric", month: "long", year: "numeric",
      hour: "2-digit", minute: "2-digit",
    });
  } catch { return ""; }
}

async function render() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get("id");
  if (!id) { showNotFound(); return; }

  // CRITICAL: wait for Firebase Auth to restore the session from IndexedDB
  // BEFORE the first apiFetch. Without this, an admin opening a direct URL
  // to an archived post hits the endpoint anonymously (auth.currentUser is
  // still null at DOM ready) and gets 404 despite being logged in.
  await new Promise((resolve) => {
    const unsub = onAuthReady((u) => { unsub(); resolve(u); });
  });

  try {
    // Use apiFetch so the Bearer token is attached — this is critical
    // when the post is archived, since the backend only serves archived
    // posts to their author or to admins auditing an official curator.
    const r = await apiFetch(`/posts/${encodeURIComponent(id)}`);
    if (!r.ok) { showNotFound(); return; }
    const p = await r.json();

    document.getElementById("loading").hidden = true;
    document.getElementById("post-view").hidden = false;

    // Author
    const authorHref = `profile.html?u=${encodeURIComponent(p.author_username || "")}`;
    document.getElementById("post-author").setAttribute("href", authorHref);
    const av = document.getElementById("post-avatar");
    if (p.author_image) {
      const src = p.author_image.startsWith("/api/") ? p.author_image : proxied(p.author_image, { w: 80, q: 82 });
      av.innerHTML = `<img src="${src}" alt="" onerror="this.remove()"/>`;
    } else {
      av.textContent = (p.author_name || p.author_username || "?").trim().slice(0,1).toUpperCase();
    }
    const badge = p.author_is_curator
      ? `<span class="curator-badge curator-badge--inline">${CURATOR_SVG}</span>`
      : (p.author_verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
    document.getElementById("post-author-name").innerHTML = `${esc(p.author_name || p.author_username)}${badge}`;

    document.getElementById("post-area").textContent = AREA_LABEL[p.area] || p.area;
    document.getElementById("post-kind").textContent = p.kind === "recommendation" ? "Recomendação" : "Publicação";
    document.getElementById("post-time").textContent = fmtDate(p.created_at);

    // "Curadoria oficial" — golden pill next to the area. Rendered ONLY when
    // the post is explicitly stamped `is_official=true` by its author (or an
    // admin) at publish/edit time. Now interactive: click/tap or hover to
    // open a small popover (X/Twitter-style badge popover) explaining what
    // the badge means.
    if (p.is_official) {
      const areaEl = document.getElementById("post-area");
      if (areaEl) {
        const seal = document.createElement("button");
        seal.type = "button";
        seal.className = "post-view__official-seal is-interactive";
        seal.dataset.testid = "post-official-curation";
        seal.setAttribute("aria-label", `Curadoria oficial de ${AREA_LABEL[p.area] || p.area} — o que é isso?`);
        seal.setAttribute("aria-haspopup", "dialog");
        seal.setAttribute("aria-expanded", "false");
        seal.innerHTML = `<span class="post-view__official-seal-icon" aria-hidden="true">◈</span><span class="post-view__official-seal-label">curadoria oficial</span>`;
        areaEl.insertAdjacentElement("afterend", seal);
        import("./official-popover.js").then((m) => m.attachOfficialPopover(seal, {
          area: AREA_LABEL[p.area] || p.area,
          authorName: p.author_name || p.author_username || "curador(a)",
        })).catch(() => { /* silent */ });
      }
    } else if (p.picked_by_uid) {
      // Editorial pick — a non-official post promoted by an official curator.
      // Distinct visual: silver-ish "◇" glyph instead of the gold "◈".
      const areaEl = document.getElementById("post-area");
      if (areaEl) {
        const pick = document.createElement("button");
        pick.type = "button";
        pick.className = "post-view__pick-seal is-interactive";
        pick.dataset.testid = "post-curator-pick";
        pick.setAttribute("aria-label", `Selecionado por um Curador Oficial Karaboudjan — o que é isso?`);
        pick.setAttribute("aria-haspopup", "dialog");
        pick.setAttribute("aria-expanded", "false");
        pick.dataset.popoverType = "curator-pick";
        pick.dataset.popoverAuthor = p.picked_by_name || p.picked_by_username || "";
        pick.innerHTML = `<span class="post-view__pick-seal-icon" aria-hidden="true">✦</span><span class="post-view__pick-seal-label">selecionado por curador oficial</span>`;
        areaEl.insertAdjacentElement("afterend", pick);
      }
    }
    if (p.edited_at) {
      const editedEl = document.getElementById("post-edited");
      if (editedEl) {
        editedEl.hidden = false;
        if (p.edited_by_admin_username) {
          editedEl.innerHTML = `Última edição: ${fmtDateTime(p.edited_at)} · <span class="post-view__edited-mod">editado pelo moderador <a href="profile.html?u=${encodeURIComponent(p.edited_by_admin_username)}">@${esc(p.edited_by_admin_username)}</a></span>`;
        } else {
          editedEl.textContent = `Última edição: ${fmtDateTime(p.edited_at)}`;
        }
      }
    }
    document.getElementById("post-title").textContent = p.title || (p.deleted_at ? "Publicação excluída" : "");

    // Book chip — only for posts linked to an Open Library work. Fetch cover
    // + author from OL and render a compact card above the review body.
    // Non-blocking: the review renders fine even if OL is slow/unreachable.
    if (p.book_id && !p.deleted_at) {
      hydrateBookChip(p.book_id);
    }

    // Cover (image or placeholder) — publications only. Skipped when tombstoned.
    const coverEl = document.getElementById("post-cover");
    if (coverEl) {
      if (p.deleted_at) {
        coverEl.hidden = true;
      } else if (p.kind === "publication") {
        coverEl.hidden = false;
        if (p.cover_image) {
          const src = p.cover_image.startsWith("/api/") ? p.cover_image : proxied(p.cover_image, { w: 1200, q: 82 });
          coverEl.style.backgroundImage = `url('${src}')`;
          coverEl.classList.remove("cover-placeholder");
          coverEl.innerHTML = "";
        } else {
          const [a, b] = paletteFor(p.cover_seed || p.id || p.title || "");
          coverEl.classList.add("cover-placeholder");
          coverEl.style.setProperty("--ph-a", a);
          coverEl.style.setProperty("--ph-b", b);
          coverEl.innerHTML = `<span class="cover-placeholder__label">${esc(p.title || "")}</span>`;
        }
      } else {
        coverEl.hidden = true;
      }
    }

    // Body / blurb — replaced by placeholder when tombstoned.
    if (p.deleted_at) {
      const roleLabel = p.deleted_by_role === "mod"
        ? "Esta publicação foi removida pela moderação."
        : "Esta publicação foi excluída pelo autor.";
      document.getElementById("post-blurb").hidden = true;
      document.getElementById("post-body").innerHTML = `
        <div class="post-view__deleted-notice" data-testid="post-deleted-notice">
          <div class="post-view__deleted-notice__icon" aria-hidden="true">🗑</div>
          <div>
            <div class="post-view__deleted-notice__title">${roleLabel}</div>
            <div class="post-view__deleted-notice__sub">O conteúdo original não está mais disponível, mas os comentários abaixo foram preservados.</div>
          </div>
        </div>`;
    } else if (p.kind === "recommendation") {
      const blurb = document.getElementById("post-blurb");
      blurb.hidden = false;
      blurb.textContent = p.blurb || "";
      document.getElementById("post-body").innerHTML = "";
    } else {
      // Publication body is HTML from the rich editor — sanitize hard.
      document.getElementById("post-body").innerHTML = sanitizeHtml(p.body || "");
    }

    // Stats
    document.getElementById("post-fav-count").textContent = p.favorite_count || 0;
    document.getElementById("post-cmt-count").textContent = p.comment_count || 0;
    document.getElementById("post-shr-count").textContent = p.share_count || 0;
    const shrIcon = document.querySelector('[data-role="share-icon"]');
    if (shrIcon) shrIcon.innerHTML = SHARE_SVG;

    // Owner actions (Edit / Archive / Delete) — visible to author OR admin.
    // Skipped entirely when tombstoned: no more edits/archives/reports.
    if (!p.deleted_at) {
      await renderOwnerActions(p);
      await renderCuratorPickAction(p);
      await renderReportAction(p);
      await mountVoteWidget(p);
    }

    // Archived banner
    if (p.archived) {
      const banner = document.getElementById("post-archived-banner");
      if (banner) banner.hidden = false;
    }

    // Share — abre modal com preview OG + WhatsApp/X/copy/download/Web Share.
    // Backend gera `/api/p/{id}` (HTML com OG tags) e `/api/posts/{id}/og.png`
    // (1200×630 dark gold card). Ver curator_og.py.
    document.title = `${p.deleted_at ? "Publicação excluída" : p.title} — Karaboudjan.art`;
    document.getElementById("post-share-btn").addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const shareUrl = `${window.location.origin}/api/p/${encodeURIComponent(p.id)}`;
      const imgUrl   = `${window.location.origin}/api/posts/${encodeURIComponent(p.id)}/og.png?t=${Date.now()}`;
      const authorName = p.author_name || (p.author_username ? `@${p.author_username}` : "um curador");
      const message = p.deleted_at
        ? `Karaboudjan.art:`
        : `"${p.title}" — por ${authorName} no Karaboudjan.art:`;
      btn.disabled = true;
      try {
        const { openShareModal } = await import("./share-modal.js");
        openShareModal({
          title:       "Compartilhar publicação",
          subtitle:    p.title || "",
          shareUrl,
          imgUrl,
          imgAlt:      `${p.title || "Publicação"} — Karaboudjan.art`,
          imgFilename: `post-${p.id}.png`,
          message,
          shareTitle:  `${p.title || "Publicação"} — Karaboudjan.art`,
          testidPrefix: "share-post",
        });
      } finally {
        btn.disabled = false;
      }
      // Increment share_count on the backend (existing analytics).
      if (auth.currentUser) {
        try {
          const r = await apiFetch(`/posts/${encodeURIComponent(p.id)}/share`, { method: "POST" });
          if (r.ok) {
            const { share_count } = await r.json();
            document.getElementById("post-shr-count").textContent = share_count;
          }
        } catch { void 0; }
      }
    });

    await renderFollowAndFav(p);
    await renderComments(p);
  } catch {
    showNotFound();
  }
}

async function renderOwnerActions(p) {
  const actions = document.getElementById("post-owner-actions");
  if (!actions) return;
  // Wait for Firebase auth to hydrate the session before checking currentUser
  // (avoids a race where actions stay hidden on a fresh page load for admins).
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  const me = auth.currentUser;
  if (!me) { actions.hidden = true; return; }
  // Reviews (recommendations) get a minimal edit modal (title + blurb).
  // Publications get the full editor (title/body/area/cover/official flag).
  const isReview = p.kind === "recommendation";

  const isOwner = me.uid === p.author_uid;
  let isAdminUser = false;
  if (!isOwner) {
    try {
      const r = await apiFetch("/users/me");
      if (r.ok) isAdminUser = !!(await r.json()).is_admin;
    } catch { /* ignore */ }
  }
  if (!isOwner && !isAdminUser) { actions.hidden = true; return; }

  actions.hidden = false;
  const modBadge = !isOwner
    ? `<span class="post-view__mod-badge" data-testid="post-mod-badge" title="Editando como moderador">🛡 Ação de moderador</span>`
    : "";
  // Two semantic groups so the toolbar stays organized:
  //   .post-view__owner-actions-context  → context labels (mod badge,
  //                                          curator "picked" pill)
  //   .post-view__owner-actions-buttons  → primary actions (Editar/
  //                                          Arquivar/Apagar)
  actions.innerHTML = `
    <div class="post-view__owner-actions-context" data-role="context">
      ${modBadge}
    </div>
    <div class="post-view__owner-actions-buttons" data-role="buttons">
      <button type="button" class="post-view__owner-btn post-view__owner-btn--primary" data-testid="post-owner-edit">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
        <span>Editar</span>
      </button>
      <button type="button" class="post-view__owner-btn" data-testid="post-owner-archive" ${isReview ? 'hidden' : ''}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>
        <span>${p.archived ? "Desarquivar" : "Arquivar"}</span>
      </button>
      <button type="button" class="post-view__owner-btn post-view__owner-btn--danger" data-testid="post-owner-delete">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
        <span>Apagar</span>
      </button>
    </div>
  `;
  const [editBtn, archiveBtn, deleteBtn] = actions.querySelectorAll(".post-view__owner-btn");
  editBtn.addEventListener("click", () => (isReview ? openReviewEditModal(p) : openEditModal(p)));
  archiveBtn.addEventListener("click", async () => {
    const nowArchiving = !p.archived;
    const { confirmDialog, alertDialog } = await import("./ui-modal.js");
    if (nowArchiving) {
      const ok = await confirmDialog({
        title: "Arquivar publicação?",
        message: "Ao arquivar, este post deixa de aparecer no feed público, no seu perfil e nas listagens. Você pode desarquivá-lo a qualquer momento pela Escrivaninha.",
        confirmLabel: "Arquivar",
        cancelLabel: "Cancelar",
      });
      if (!ok) return;
    }
    archiveBtn.disabled = true;
    const archiveLabel = archiveBtn.querySelector("span");
    const original = archiveLabel ? archiveLabel.textContent : "";
    if (archiveLabel) archiveLabel.textContent = nowArchiving ? "Arquivando…" : "Desarquivando…";
    const r = await apiFetch(`/posts/${p.id}`, { method: "PATCH", body: JSON.stringify({ archived: nowArchiving }) });
    if (!r.ok) {
      archiveBtn.disabled = false;
      if (archiveLabel) archiveLabel.textContent = original;
      await alertDialog({ title: "Erro", message: "Não foi possível atualizar a publicação." });
      return;
    }
    if (nowArchiving) {
      // Redirect back to the previous page (or Escrivaninha as fallback) —
      // staying on the archived post's URL would show a "Publicação não
      // encontrada" flash to anonymous readers and confuses the author.
      if (document.referrer && !document.referrer.includes("/pages/post.html")) {
        window.location.href = document.referrer;
      } else {
        window.location.href = "/pages/office.html";
      }
    } else {
      // Unarchiving: post is public again, just reload in place.
      window.location.reload();
    }
  });
  deleteBtn.addEventListener("click", async () => {
    const { confirmDialog } = await import("./ui-modal.js");
    const ok = await confirmDialog({
      title: "Apagar publicação",
      message: "A publicação será removida (comentários e votos permanecem). Você terá 10 segundos para desfazer.",
      confirmLabel: "Apagar",
      danger: true,
    });
    if (!ok) return;
    const r = await apiFetch(`/posts/${p.id}`, { method: "DELETE" });
    if (!r.ok) return;
    // Show undo toast BEFORE navigating away. If not undone, redirect to
    // Escrivaninha on expiration. Undo → soft-restore and reload the page.
    const { showUndoToast } = await import("./undo-toast.js");
    showUndoToast({
      message: "Publicação excluída",
      seconds: 10,
      onUndo: async () => {
        const rr = await apiFetch(`/posts/${p.id}/restore-undo`, { method: "POST" });
        if (!rr.ok) throw new Error("undo failed");
        window.location.reload();
      },
      onExpire: () => { window.location.href = "/pages/office.html"; },
    });
  });
}

function openReviewEditModal(p) {
  // Reviews (recommendations) have only two editable fields: title + blurb.
  // The book link is intentionally immutable — once you tell the world a
  // review is about "The Hobbit", you can't quietly change it to a different
  // book. Users must delete + create a new review for that.
  document.querySelectorAll(".edit-modal").forEach((m) => m.remove());
  const modal = document.createElement("div");
  modal.className = "edit-modal edit-modal--v2 edit-modal--review";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.dataset.testid = "review-edit-modal";
  modal.innerHTML = `
    <div class="edit-modal__backdrop" data-close></div>
    <div class="edit-modal__panel" data-testid="review-edit-panel">
      <header class="edit-modal__header">
        <div class="edit-modal__eyebrow">
          <span class="edit-modal__eyebrow-dot" aria-hidden="true"></span>
          Editando review
        </div>
        <h3 class="edit-modal__title">Refine sua review</h3>
        <p class="edit-modal__subtitle">Ajuste o título ou o texto. O livro vinculado é fixo — para trocar o livro, apague e escreva uma nova review.</p>
        <button type="button" class="edit-modal__close" data-close aria-label="Fechar">×</button>
      </header>

      <div class="edit-modal__body">
        <div class="edit-modal__field">
          <label class="edit-modal__label" for="review-edit-title">Título</label>
          <input type="text" class="edit-modal__input" id="review-edit-title" value="${esc(p.title || "")}" maxlength="120" data-testid="review-edit-title" />
        </div>
        <div class="edit-modal__field">
          <label class="edit-modal__label" for="review-edit-blurb">Sua história</label>
          <textarea class="edit-modal__input" id="review-edit-blurb" rows="8" maxlength="500" data-testid="review-edit-blurb" style="resize:vertical;min-height:160px;">${esc(p.blurb || "")}</textarea>
          <span class="edit-modal__hint">Máx. 500 caracteres.</span>
        </div>
        <div class="edit-modal__err" data-role="err" aria-live="polite"></div>
      </div>

      <footer class="edit-modal__footer">
        <button type="button" class="edit-modal__btn edit-modal__btn--danger" data-role="delete" data-testid="review-edit-delete">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
          <span>Apagar review</span>
        </button>
        <div class="edit-modal__footer-spacer"></div>
        <button type="button" class="edit-modal__btn edit-modal__btn--ghost" data-close data-testid="review-edit-cancel">Cancelar</button>
        <button type="button" class="edit-modal__btn edit-modal__btn--primary" data-role="save" data-testid="review-edit-save">Salvar</button>
      </footer>
    </div>
  `;
  document.body.appendChild(modal);
  document.body.classList.add("no-scroll");

  const close = () => { modal.remove(); document.body.classList.remove("no-scroll"); };
  modal.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));

  const errEl = modal.querySelector('[data-role="err"]');
  modal.querySelector('[data-role="save"]').addEventListener("click", async () => {
    const title = modal.querySelector("#review-edit-title").value.trim();
    const blurb = modal.querySelector("#review-edit-blurb").value.trim();
    errEl.textContent = "";
    if (title.length < 3) { errEl.textContent = "Título muito curto."; return; }
    if (blurb.length < 20) { errEl.textContent = "O texto do review precisa ter algumas frases."; return; }
    const btn = modal.querySelector('[data-role="save"]');
    btn.disabled = true;
    btn.textContent = "Salvando…";
    const r = await apiFetch(`/posts/${encodeURIComponent(p.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ title, blurb }),
    });
    if (!r.ok) {
      if (r.status === 403) { close(); return; } // moderation modal handled
      const t = await r.text().catch(() => "");
      errEl.textContent = `Não foi possível salvar: ${t || r.status}`;
      btn.disabled = false;
      btn.textContent = "Salvar";
      return;
    }
    close();
    // Full reload so all downstream widgets (book chip, stats, etc.) refresh.
    window.location.reload();
  });

  setTimeout(() => modal.querySelector("#review-edit-title")?.focus(), 60);

  // Delete from within the edit modal — reuses the same countdown toast
  // as the main "Apagar" button. Users can bail via cancel and get a
  // 10s undo window; the toast's × dismisses the countdown and deletes
  // immediately (global × = "skip cooldown, apply deletion").
  const deleteInModal = modal.querySelector('[data-role="delete"]');
  deleteInModal.addEventListener("click", async () => {
    const { confirmDialog } = await import("./ui-modal.js");
    const ok = await confirmDialog({
      title: "Apagar review?",
      message: "Sua review será removida da comunidade. Você terá 10 segundos para desfazer.",
      confirmLabel: "Apagar",
      cancelLabel: "Manter",
      danger: true,
    });
    if (!ok) return;
    close();
    // Trigger the same undo-toast flow used by the main Apagar button.
    // The deleteBtn lives on the owner-actions toolbar; if it's absent
    // (e.g. moderator reused the modal from a different context), fall back
    // to a direct DELETE call.
    const outerDelete = document.querySelector('[data-testid="post-owner-delete"]');
    if (outerDelete) {
      outerDelete.click();
    } else {
      await apiFetch(`/posts/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      window.location.href = "/";
    }
  });
}

function openEditModal(p) {
  document.querySelectorAll(".edit-modal").forEach((m) => m.remove());
  const modal = document.createElement("div");
  modal.className = "edit-modal edit-modal--v2";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.dataset.testid = "post-edit-modal";
  const AREAS = [
    { key: "books",  label: "Livros",  icon: "📖" },
    { key: "films",  label: "Filmes",  icon: "🎬" },
    { key: "series", label: "Séries",  icon: "📺" },
    { key: "people", label: "Pessoas", icon: "👤" },
  ];
  // Initial pills — everything disabled while we fetch the caller's
  // curator_areas. We unlock only the allowed ones once /users/me resolves.
  // The current area of the post stays selected even if temporarily locked,
  // so the UI never looks empty.
  const areaPills = AREAS.map((a) => `
    <label class="edit-modal__area-pill ${p.area === a.key ? "is-selected" : ""} is-disabled" data-area="${a.key}" data-testid="post-edit-area-${a.key}" title="Verificando permissões…">
      <input type="radio" name="post-edit-area" value="${a.key}" ${p.area === a.key ? "checked" : ""} disabled />
      <span class="edit-modal__area-icon" aria-hidden="true">${a.icon}</span>
      <span class="edit-modal__area-label">${a.label}</span>
    </label>
  `).join("");

  modal.innerHTML = `
    <div class="edit-modal__backdrop" data-close></div>
    <div class="edit-modal__panel" data-testid="post-edit-panel">
      <header class="edit-modal__header">
        <div class="edit-modal__eyebrow">
          <span class="edit-modal__eyebrow-dot" aria-hidden="true"></span>
          Editando publicação
        </div>
        <h3 class="edit-modal__title">Refine seu artigo</h3>
        <p class="edit-modal__subtitle">Aperfeiçoe o texto, a categoria ou a capa. A data da última alteração aparece publicamente no artigo.</p>
        <button type="button" class="edit-modal__close" data-close aria-label="Fechar">×</button>
      </header>

      <div class="edit-modal__body">
        <div class="edit-modal__field">
          <label class="edit-modal__label" for="post-edit-title">Título</label>
          <input type="text" class="edit-modal__input" id="post-edit-title" value="${esc(p.title || "")}" placeholder="Um título memorável…" data-testid="post-edit-title" />
        </div>

        <div class="edit-modal__field">
          <span class="edit-modal__label">Categoria</span>
          <div class="edit-modal__area-grid" role="radiogroup" aria-label="Categoria do artigo" data-testid="post-edit-area-group">
            ${areaPills}
            <input type="hidden" id="post-edit-area" value="${esc(p.area || "")}" data-testid="post-edit-area" />
          </div>
          <span class="edit-modal__hint" data-testid="post-edit-area-hint">
            <span class="edit-modal__hint-icon" aria-hidden="true">ⓘ</span>
            <span data-role="area-hint-text">Carregando suas permissões de curadoria…</span>
          </span>
        </div>

        <div class="edit-modal__field edit-modal__field--official" data-testid="post-edit-official-row" hidden>
          <label class="office-official-toggle" data-testid="post-edit-official-toggle">
            <span class="office-official-toggle__body">
              <span class="office-official-toggle__title">
                <span class="office-official-toggle__icon" aria-hidden="true">◈</span>
                Marcar como Artigo Oficial
              </span>
              <span class="office-official-toggle__hint">
                Como curador(a) oficial desta área, você pode conceder o selo dourado
                de <em>curadoria oficial</em> a esta publicação. Desmarcado, o post fica como artigo comum.
              </span>
            </span>
            <span class="office-official-switch">
              <input type="checkbox" id="post-edit-official" data-testid="post-edit-official-input" ${p.is_official ? "checked" : ""} />
              <span class="office-official-switch__slider" aria-hidden="true"></span>
            </span>
          </label>
        </div>

        <div class="edit-modal__field">
          <label class="edit-modal__label">Corpo do artigo</label>
          <div class="edit-modal__editor-wrap">
            <div id="post-edit-mount" data-testid="post-edit-mount"></div>
          </div>
        </div>

        <div class="edit-modal__field">
          <label class="edit-modal__label">Capa do artigo</label>
          <div class="post-edit-cover" data-testid="post-edit-cover-widget">
            <div class="post-edit-cover__preview" id="post-edit-cover-preview" aria-live="polite"></div>
            <div class="post-edit-cover__actions">
              <label class="post-edit-cover__btn" data-testid="post-edit-cover-choose">
                <span aria-hidden="true">📷</span>
                <span id="post-edit-cover-btn-label">Escolher capa</span>
                <input type="file" accept="image/*" id="post-edit-cover-file" data-testid="post-edit-cover-file" hidden />
              </label>
              <button type="button" class="post-edit-cover__btn post-edit-cover__btn--muted" id="post-edit-cover-remove" data-testid="post-edit-cover-remove" hidden>
                Remover capa
              </button>
            </div>
            <span class="post-edit-cover__hint" id="post-edit-cover-hint" aria-live="polite"></span>
            <input type="hidden" id="post-edit-cover" value="${esc(p.cover_image || "")}" data-testid="post-edit-cover" />
          </div>
        </div>

        <span class="auth-error edit-modal__err" id="post-edit-err" data-testid="post-edit-err"></span>
      </div>

      <footer class="edit-modal__footer">
        <button type="button" class="edit-modal__btn edit-modal__btn--ghost" data-close data-testid="post-edit-cancel">Cancelar</button>
        <button type="button" class="edit-modal__btn edit-modal__btn--primary" id="post-edit-save" data-testid="post-edit-save">
          <span aria-hidden="true">✓</span> Salvar alterações
        </button>
      </footer>
    </div>
  `;
  document.body.appendChild(modal);
  const editor = mountRichEditor(modal.querySelector("#post-edit-mount"), {
    initialHtml: p.body || "",
    placeholder: "Escreva sua publicação…",
    testid: "post-edit-body-surface",
  });

  // Category pills — radio group. Selecting a pill updates the hidden
  // #post-edit-area input that the save handler reads. Visual state is
  // driven by the .is-selected class. Disabled pills (area not allowed
  // for this curator) are click-blocked here.
  const areaGroup = modal.querySelector('[data-testid="post-edit-area-group"]');
  const areaHidden = modal.querySelector("#post-edit-area");
  areaGroup.querySelectorAll(".edit-modal__area-pill").forEach((pill) => {
    pill.addEventListener("click", (e) => {
      if (pill.classList.contains("is-disabled")) {
        e.preventDefault();
        return;
      }
      const val = pill.querySelector("input").value;
      areaGroup.querySelectorAll(".edit-modal__area-pill").forEach((p2) => p2.classList.toggle("is-selected", p2 === pill));
      areaGroup.querySelectorAll("input[type=radio]").forEach((r) => (r.checked = r.value === val));
      areaHidden.value = val;
    });
  });

  // Fetch the caller's curator permissions + admin flag, then unlock only
  // the allowed pills. Admins can pick any area (moderator power); regular
  // curators are restricted to their `curator_areas` list. The current
  // area of the post is ALWAYS clickable so the user can re-save without
  // being blocked by a permission revocation after the fact.
  //
  // The "Artigo Oficial" toggle appears ONLY when the currently-selected
  // area is one of the caller's official curator areas (admins always).
  const officialRow    = modal.querySelector('[data-testid="post-edit-official-row"]');
  const officialInput  = modal.querySelector('#post-edit-official');
  let officialAreasSet = new Set();
  const syncOfficialVisibility = () => {
    const currentArea = areaHidden.value;
    const ok = officialAreasSet.has(currentArea);
    if (officialRow) officialRow.hidden = !ok;
    if (!ok && officialInput) officialInput.checked = false;
  };
  areaGroup.querySelectorAll(".edit-modal__area-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      // Fires AFTER the outer click handler sets areaHidden.value.
      // A microtask defer guarantees we read the updated value.
      Promise.resolve().then(syncOfficialVisibility);
    });
  });

  (async () => {
    const hintText = modal.querySelector('[data-role="area-hint-text"]');
    try {
      const r = await apiFetch("/users/me");
      if (!r.ok) throw new Error("failed to load /users/me");
      const me = await r.json();
      const isAdminUser = !!me.is_admin;
      const allowed = new Set(Array.isArray(me.curator_areas) ? me.curator_areas : []);
      // Official-toggle eligibility mirrors the backend rules exactly.
      officialAreasSet = new Set(allowed);
      if (isAdminUser) ["books","films","series","people"].forEach((a) => officialAreasSet.add(a));
      // Admin unlocks all areas
      if (isAdminUser) AREAS.forEach((a) => allowed.add(a.key));
      // The current area stays clickable so save-without-change still works
      if (p.area) allowed.add(p.area);

      areaGroup.querySelectorAll(".edit-modal__area-pill").forEach((pill) => {
        const key = pill.dataset.area;
        const ok = allowed.has(key);
        pill.classList.toggle("is-disabled", !ok);
        pill.title = ok ? "" : "Área não liberada no seu perfil de curador";
        const inp = pill.querySelector("input");
        if (inp) inp.disabled = !ok;
      });

      hintText.textContent = isAdminUser
        ? "Modo moderador: você pode mover o artigo para qualquer categoria."
        : (allowed.size >= 4
          ? "Todas as categorias estão liberadas no seu perfil."
          : `Você pode publicar em: ${AREAS.filter((a) => allowed.has(a.key)).map((a) => a.label).join(", ")}.`);
      syncOfficialVisibility();
    } catch (e) {
      hintText.textContent = "Não foi possível verificar suas permissões. O servidor valida ao salvar.";
      // Fail-open: unlock all pills so the user can at least try; backend rejects.
      areaGroup.querySelectorAll(".edit-modal__area-pill").forEach((pill) => {
        pill.classList.remove("is-disabled");
        const inp = pill.querySelector("input");
        if (inp) inp.disabled = false;
      });
      // Fail-closed on the official toggle — never let a user bypass the
      // permission check by racing the /users/me error path.
      if (officialRow) officialRow.hidden = true;
      if (officialInput) officialInput.checked = false;
    }
  })();

  // Cover uploader/remover — writes to the hidden #post-edit-cover input.
  wireCoverEditor(modal, p);

  const close = () => {
    if (modal._pendingCoverObjectUrl) {
      try { URL.revokeObjectURL(modal._pendingCoverObjectUrl); } catch { /* ignore */ }
    }
    modal.remove();
  };
  modal.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
  document.addEventListener("keydown", function onEsc(e) {
    if (e.key === "Escape") { close(); document.removeEventListener("keydown", onEsc); }
  });
  modal.querySelector("#post-edit-save").addEventListener("click", async () => {
    const err = modal.querySelector("#post-edit-err");
    const saveBtn = modal.querySelector("#post-edit-save");
    err.textContent = "";
    const title = modal.querySelector("#post-edit-title").value.trim();
    const body  = editor.getHtml();
    let cover   = modal.querySelector("#post-edit-cover").value.trim();

    // If the user picked a new cover and cropped it, we still have the JPEG
    // in memory. Upload it NOW (only on save) so canceling the modal never
    // leaks orphan files to the server.
    if (modal._pendingCoverBlob) {
      saveBtn.disabled = true;
      err.textContent = "Enviando capa recortada…";
      try {
        const fd = new FormData();
        fd.append("file", modal._pendingCoverBlob, "cover.jpg");
        const rUp = await apiFetch("/posts/covers/upload", { method: "POST", body: fd });
        if (!rUp.ok) {
          saveBtn.disabled = false;
          err.textContent = `Erro no upload da capa (${rUp.status}).`;
          return;
        }
        const upJson = await rUp.json();
        cover = upJson.cover_image;
        modal.querySelector("#post-edit-cover").value = cover;
        modal._pendingCoverBlob = null;
      } catch (e) {
        saveBtn.disabled = false;
        err.textContent = `Erro no upload: ${e.message}`;
        return;
      }
      err.textContent = "";
    }

    const payload = {};
    const area = modal.querySelector("#post-edit-area").value;
    if (title !== p.title) payload.title = title;
    if (sanitizeHtml(body) !== sanitizeHtml(p.body || "")) payload.body = body;
    if (cover !== (p.cover_image || "")) payload.cover_image = cover;
    if (area && area !== p.area) payload.area = area;
    // Official flag — only include if the toggle is visible (i.e., caller
    // is entitled to the area) AND the value actually changed. Backend
    // re-validates on receipt so a tampered client cannot escalate.
    const officialVisible = officialRow && !officialRow.hidden;
    if (officialVisible) {
      const nextOfficial = !!(officialInput && officialInput.checked);
      if (nextOfficial !== !!p.is_official) payload.is_official = nextOfficial;
    } else if (p.is_official) {
      // Caller lost curator rights on this area — turn official off on save.
      payload.is_official = false;
    }
    if (!Object.keys(payload).length) { close(); return; }
    saveBtn.disabled = true;
    const r = await apiFetch(`/posts/${p.id}`, { method: "PATCH", body: JSON.stringify(payload) });
    if (!r.ok) {
      saveBtn.disabled = false;
      err.textContent = `Erro: ${await r.text() || r.status}`;
      return;
    }
    close();
    window.location.reload();
  });
}

/**
 * Cover editor widget inside the post-edit modal.
 * Interactions:
 *   - Empty state → shows a "Escolher capa" button and a placeholder tile.
 *   - Populated   → shows a live preview + "Trocar capa" + "Remover capa".
 * The result is stored in a hidden #post-edit-cover input; the modal's
 * save handler reads that value and sends it via PATCH /posts/{id}.
 */
function wireCoverEditor(modal, p) {
  const hidden   = modal.querySelector("#post-edit-cover");
  const previewEl = modal.querySelector("#post-edit-cover-preview");
  const fileInput = modal.querySelector("#post-edit-cover-file");
  const removeBtn = modal.querySelector("#post-edit-cover-remove");
  const chooseLabel = modal.querySelector("#post-edit-cover-btn-label");
  const hintEl   = modal.querySelector("#post-edit-cover-hint");

  const _absolute = (url) => {
    if (!url) return "";
    if (url.startsWith("/api/")) return `${API.replace(/\/api$/, "")}${url}`;
    return url;
  };

  const renderPreview = () => {
    const cur = hidden.value || "";
    const localUrl = modal._pendingCoverObjectUrl || "";
    const src = localUrl || cur;
    if (src) {
      previewEl.className = "post-edit-cover__preview has-image";
      previewEl.innerHTML = `<img src="${localUrl ? localUrl : _absolute(cur)}" alt="" onerror="this.style.display='none'"/>`;
      chooseLabel.textContent = "Trocar capa";
      removeBtn.hidden = false;
    } else {
      previewEl.className = "post-edit-cover__preview is-placeholder";
      previewEl.innerHTML = `
        <div class="post-edit-cover__placeholder">
          <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
            <circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" stroke="none"/>
            <polyline points="21 15 16 10 5 21"/>
          </svg>
          <span>Sem capa — placeholder colorido será exibido no card</span>
        </div>`;
      chooseLabel.textContent = "Escolher capa";
      removeBtn.hidden = true;
    }
  };
  renderPreview();

  fileInput.addEventListener("change", async () => {
    const f = fileInput.files && fileInput.files[0];
    if (!f) return;
    if (!f.type.startsWith("image/")) {
      hintEl.textContent = "Arquivo precisa ser imagem.";
      return;
    }
    if (f.size > 8 * 1024 * 1024) {
      hintEl.textContent = "Máximo 8 MB.";
      return;
    }
    // Open the crop modal — get back a cropped 1600×900 JPEG blob (or null
    // if user cancelled). The blob stays LOCAL until "Salvar alterações"
    // triggers the actual upload, so cancelling the whole edit never
    // pollutes the server with orphan files.
    hintEl.textContent = "";
    fileInput.value = "";
    let blob;
    try {
      blob = await openCropModal(f);
    } catch (e) {
      hintEl.textContent = `Erro no recorte: ${e.message}`;
      return;
    }
    if (!blob) { return; }  // user cancelled crop
    // Revoke previous object URL to avoid leaks
    if (modal._pendingCoverObjectUrl) {
      try { URL.revokeObjectURL(modal._pendingCoverObjectUrl); } catch { /* ignore */ }
    }
    modal._pendingCoverBlob = blob;
    modal._pendingCoverObjectUrl = URL.createObjectURL(blob);
    // Clear the hidden URL so the server sees the new upload as authoritative
    hidden.value = "";
    renderPreview();
    hintEl.textContent = "Capa recortada. Clique em Salvar alterações para enviar.";
    setTimeout(() => { if (hintEl.textContent.startsWith("Capa recortada")) hintEl.textContent = ""; }, 5000);
  });

  removeBtn.addEventListener("click", () => {
    if (modal._pendingCoverObjectUrl) {
      try { URL.revokeObjectURL(modal._pendingCoverObjectUrl); } catch { /* ignore */ }
    }
    modal._pendingCoverBlob = null;
    modal._pendingCoverObjectUrl = null;
    hidden.value = "";
    renderPreview();
    hintEl.textContent = "Capa removida. Clique em Salvar alterações para aplicar.";
    setTimeout(() => { hintEl.textContent = ""; }, 4000);
  });
}

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------

let currentPost = null;
let isAdmin = false;
let myUid = null;

function esc2(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
function fmtRel(iso) {
  try {
    const then = new Date(iso).getTime();
    const now = Date.now();
    const s = Math.max(1, Math.floor((now - then) / 1000));
    if (s < 60)   return `há ${s}s`;
    if (s < 3600) return `há ${Math.floor(s / 60)}min`;
    if (s < 86400) return `há ${Math.floor(s / 3600)}h`;
    if (s < 86400 * 7) return `há ${Math.floor(s / 86400)}d`;
    return new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "short" });
  } catch { return ""; }
}

async function renderComments(p) {
  currentPost = p;
  const feed = document.getElementById("comments-feed");
  const form = document.getElementById("comment-form");
  const cta  = document.getElementById("comment-cta");
  const errEl = document.getElementById("comment-err");
  const bodyEl = document.getElementById("comment-body");
  const rem = document.getElementById("comment-remaining");

  bodyEl.addEventListener("input", () => {
    rem.textContent = `${800 - bodyEl.value.length} caracteres`;
  });

  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (auth.currentUser) {
    myUid = auth.currentUser.uid;
    form.hidden = false;
    cta.hidden = true;
    try {
      const r = await apiFetch("/users/me");
      if (r.ok) isAdmin = !!(await r.json()).is_admin;
    } catch { void 0; }
  } else {
    form.hidden = true;
    cta.hidden = false;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.textContent = "";
    const body = bodyEl.value.trim();
    if (body.length < 2) { errEl.textContent = "Escreva algo (mín 2 caracteres)."; return; }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = "Publicando…";
    try {
      const r = await apiFetch(`/posts/${encodeURIComponent(p.id)}/comments`, {
        method: "POST", body: JSON.stringify({ body }),
      });
      if (!r.ok) throw new Error(await r.text());
      const created = await r.json();
      bodyEl.value = "";
      rem.textContent = "800 caracteres";
      await loadComments(p.id);
      // bump counter
      const el = document.getElementById("post-cmt-count");
      el.textContent = (parseInt(el.textContent, 10) || 0) + 1;
      // Rola até o comentário recém-publicado + aplica o flash dourado —
      // reaproveita o mesmo mecanismo usado pelos deep-links do painel de
      // denúncias, garantindo consistência visual.
      const newId = created && created.id;
      if (newId) {
        requestAnimationFrame(() => {
          const target = document.getElementById(`comment-${newId}`);
          if (target) {
            target.scrollIntoView({ behavior: "smooth", block: "center" });
            target.classList.add("wall-item--flash");
            setTimeout(() => target.classList.remove("wall-item--flash"), 2400);
          }
        });
      }
    } catch (e) {
      errEl.textContent = `Erro: ${e.message}`;
    } finally {
      btn.disabled = false; btn.textContent = "Publicar";
    }
  });

  await loadComments(p.id);
}

async function loadComments(postId) {
  const feed = document.getElementById("comments-feed");
  try {
    const r = await fetch(`${API}/posts/${encodeURIComponent(postId)}/comments?limit=200`);
    if (!r.ok) throw new Error("fail");
    const { results } = await r.json();
    if (!results.length) {
      feed.innerHTML = `<div class="comments__empty" data-testid="comments-empty">Seja o primeiro a comentar.</div>`;
      return;
    }
    // Batch-hydrate the caller's own reactions for every comment on this post
    let myReactions = {};
    if (auth.currentUser) {
      try {
        const rr = await apiFetch(`/posts/${encodeURIComponent(postId)}/comments/reactions/me`);
        if (rr.ok) myReactions = (await rr.json()).results || {};
      } catch { void 0; }
    }

    // Group by parent
    const byParent = new Map();
    for (const c of results) {
      const key = c.parent_id || "root";
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(c);
    }
    const roots = byParent.get("root") || [];

    feed.innerHTML = roots.map((c) => renderComment(c, byParent, 0, myReactions)).join("");
    wireCommentActions(postId);
    wireReactionActions();
    // Deep-link support: /post.html?id=<pid>#comment-<cid> — usado pelo
    // painel de Admin/Denúncias para levar direto ao comentário-alvo.
    // Rola até o elemento + aplica um flash dourado para chamar atenção.
    if (location.hash && location.hash.startsWith("#comment-")) {
      const target = document.getElementById(location.hash.slice(1));
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.add("wall-item--flash");
        setTimeout(() => target.classList.remove("wall-item--flash"), 2400);
      }
    }
  } catch {
    feed.innerHTML = `<div class="comments__empty">Não foi possível carregar os comentários.</div>`;
  }
}

const REACTION_EMOJIS = ["❤️", "👏", "😮", "🤔", "😂", "🎯"];

function renderReactionBar(commentId, reactions, mine) {
  const active = new Set(mine || []);
  const buttons = REACTION_EMOJIS.map((emoji) => {
    const count = Number((reactions || {})[emoji] || 0);
    const isActive = active.has(emoji);
    return `<button type="button" class="wall-item__reaction ${isActive ? "is-active" : ""}${count > 0 ? " has-count" : ""}" data-cid="${commentId}" data-emoji="${emoji}" data-testid="comment-reaction-${commentId}-${emoji}" aria-pressed="${isActive ? "true" : "false"}"><span class="wall-item__reaction-emoji" aria-hidden="true">${emoji}</span>${count > 0 ? `<span class="wall-item__reaction-count">${count}</span>` : ""}</button>`;
  }).join("");
  return `<div class="wall-item__reactions" data-testid="comment-reactions-${commentId}">${buttons}</div>`;
}

function renderComment(c, byParent, depth, myReactions = {}) {
  // Tombstoned comment (soft-deleted) — render minimal placeholder but
  // keep the replies tree intact, Reddit/X style.
  if (c.deleted_at) {
    const roleLabel = c.deleted_by_role === "mod"
      ? "[Comentário removido pela moderação]"
      : c.deleted_by_role === "post_owner"
        ? "[Comentário removido pelo autor da publicação]"
        : "[Comentário excluído pelo autor]";
    const repliesDeleted = (byParent.get(c.id) || []).map((r) => renderComment(r, byParent, depth + 1, myReactions)).join("");
    return `
      <article class="wall-item wall-item--deleted ${depth > 0 ? "wall-item--reply" : ""}" id="comment-${c.id}" data-testid="comment-${c.id}">
        <span class="wall-avatar wall-avatar--initial wall-avatar--ghost" aria-hidden="true">·</span>
        <div class="wall-item__body">
          <p class="wall-item__deleted">${roleLabel}</p>
          <div class="wall-item__reply-slot" data-slot="${c.id}"></div>
        </div>
      </article>
      ${repliesDeleted}`;
  }
  const canDelete = myUid && (
    c.author_uid === myUid ||
    isAdmin ||
    (currentPost && currentPost.author_uid === myUid)
  );
  const canReport = myUid && c.author_uid && c.author_uid !== myUid;
  const av = c.author_image
    ? `<img class="wall-avatar" src="${c.author_image.startsWith('/api/') ? c.author_image : proxied(c.author_image,{w:80,q:80})}" alt="" onerror="this.remove()"/>`
    : `<span class="wall-avatar wall-avatar--initial">${(c.author_name || c.author_username || '?').trim().slice(0,1).toUpperCase()}</span>`;
  const profileHref = `profile.html?u=${encodeURIComponent(c.author_username || "")}`;
  const replies = (byParent.get(c.id) || []).map((r) => renderComment(r, byParent, depth + 1, myReactions)).join("");
  const replyBtn = myUid && depth < 2
    ? `<button class="wall-item__reply-btn" data-reply="${c.id}" data-testid="comment-reply-${c.id}">Responder</button>`
    : "";
  const reportBtn = canReport
    ? `<button class="wall-item__report-btn" data-report="${c.id}" data-post="${(currentPost && currentPost.id) || ''}" data-title="${esc2(c.body).slice(0,60)}" data-testid="comment-report-${c.id}" aria-label="Denunciar comentário" title="Denunciar comentário"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></button>`
    : "";
  return `
    <article class="wall-item ${depth > 0 ? "wall-item--reply" : ""}" id="comment-${c.id}" data-testid="comment-${c.id}">
      <a class="wall-item__avatar-link" href="${profileHref}">${av}</a>
      <div class="wall-item__body">
        <header class="wall-item__meta">
          <a class="wall-item__name" href="${profileHref}">${esc2(c.author_name || c.author_username)}</a>
          <span class="wall-item__handle">@${esc2(c.author_username || "")}</span>
          <span class="wall-item__dot">·</span>
          <time class="wall-item__time">${fmtRel(c.created_at)}</time>
          ${reportBtn}
          ${canDelete ? `<button class="wall-item__delete" data-cid="${c.id}" data-testid="comment-delete-${c.id}" aria-label="Apagar">×</button>` : ""}
        </header>
        <p class="wall-item__text">${esc2(c.body).replace(/\n/g, "<br/>")}</p>
        ${renderReactionBar(c.id, c.reactions || {}, myReactions[c.id])}
        <div class="wall-item__reply-line">${replyBtn}</div>
        <div class="wall-item__reply-slot" data-slot="${c.id}"></div>
      </div>
    </article>
    ${replies}`;
}

// Locks per (comment, emoji) — while a reaction request is in flight,
// further clicks on the SAME button are dropped. Prevents double-tap /
// track-pad-scroll races where two requests fire in parallel and the
// server's final state ends up desynced from the UI (bug reported by
// user with "❤️ 1" showing but button NOT active).
const _pendingReactionKeys = new Set();

function wireReactionActions() {
  const feed = document.getElementById("comments-feed");
  feed.querySelectorAll(".wall-item__reaction").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      if (!auth.currentUser) {
        // Non-authed users: nudge to log in
        window.location.href = "login.html";
        return;
      }
      const cid = btn.dataset.cid;
      const emoji = btn.dataset.emoji;
      const lockKey = `${cid}:${emoji}`;
      // Drop the click if there's already a request in flight for this
      // (comment, emoji). The button also gets `disabled` below, but the
      // Set-based lock catches queued clicks that fired BEFORE the DOM
      // update painted.
      if (_pendingReactionKeys.has(lockKey)) return;
      _pendingReactionKeys.add(lockKey);
      const wasActive = btn.classList.contains("is-active");
      btn.disabled = true;
      // Optimistic UI
      btn.classList.toggle("is-active", !wasActive);
      btn.setAttribute("aria-pressed", !wasActive ? "true" : "false");
      const countEl = btn.querySelector(".wall-item__reaction-count");
      const curCount = countEl ? parseInt(countEl.textContent, 10) : 0;
      const nextCount = Math.max(0, curCount + (wasActive ? -1 : 1));
      if (nextCount > 0) {
        if (countEl) countEl.textContent = nextCount;
        else btn.insertAdjacentHTML("beforeend", `<span class="wall-item__reaction-count">${nextCount}</span>`);
        btn.classList.add("has-count");
      } else {
        if (countEl) countEl.remove();
        btn.classList.remove("has-count");
      }
      try {
        const r = wasActive
          ? await apiFetch(`/comments/${encodeURIComponent(cid)}/reactions?emoji=${encodeURIComponent(emoji)}`, { method: "DELETE" })
          : await apiFetch(`/comments/${encodeURIComponent(cid)}/reactions`, { method: "POST", body: JSON.stringify({ emoji }) });
        if (!r.ok) throw new Error("fail");
        // Sync exact counts from server response (defends against races)
        const { reactions, my_reactions } = await r.json();
        const bar = btn.closest(".wall-item__reactions");
        if (bar) {
          const mineSet = new Set(my_reactions || []);
          bar.querySelectorAll(".wall-item__reaction").forEach((b) => {
            const e2 = b.dataset.emoji;
            const cnt = Number((reactions || {})[e2] || 0);
            const isMine = mineSet.has(e2);
            b.classList.toggle("is-active", isMine);
            b.setAttribute("aria-pressed", isMine ? "true" : "false");
            const cEl = b.querySelector(".wall-item__reaction-count");
            if (cnt > 0) {
              if (cEl) cEl.textContent = cnt;
              else b.insertAdjacentHTML("beforeend", `<span class="wall-item__reaction-count">${cnt}</span>`);
              b.classList.add("has-count");
            } else {
              if (cEl) cEl.remove();
              b.classList.remove("has-count");
            }
          });
        }
      } catch {
        // Rollback optimistic change
        btn.classList.toggle("is-active", wasActive);
        btn.setAttribute("aria-pressed", wasActive ? "true" : "false");
      } finally {
        btn.disabled = false;
        _pendingReactionKeys.delete(lockKey);
      }
    });
  });
}

function wireCommentActions(postId) {
  const feed = document.getElementById("comments-feed");
  feed.querySelectorAll(".wall-item__report-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const { openReportModal } = await import("./report-modal.js");
      openReportModal({
        target_kind: "comment",
        target_id:   `${btn.dataset.post || postId}:${btn.dataset.report}`,
        target_title: btn.dataset.title || "",
      });
    });
  });
  feed.querySelectorAll(".wall-item__delete").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const { confirmDialog } = await import("./ui-modal.js");
      const ok = await confirmDialog({
        title: "Apagar comentário",
        message: "O comentário será marcado como excluído. Você terá 10 segundos para desfazer.",
        confirmLabel: "Apagar",
        cancelLabel: "Cancelar",
        danger: true,
      });
      if (!ok) return;
      const cid = btn.dataset.cid;
      const r = await apiFetch(`/comments/${cid}`, { method: "DELETE" });
      if (!r.ok) return;
      await loadComments(postId);
      const el = document.getElementById("post-cmt-count");
      const cur = parseInt(el.textContent, 10) || 0;
      el.textContent = Math.max(0, cur - 1);

      // Undo toast — 10s to restore.
      const { showUndoToast } = await import("./undo-toast.js");
      showUndoToast({
        message: "Comentário excluído",
        seconds: 10,
        onUndo: async () => {
          const rr = await apiFetch(`/comments/${cid}/restore`, { method: "POST" });
          if (!rr.ok) throw new Error("undo failed");
          await loadComments(postId);
          const el2 = document.getElementById("post-cmt-count");
          const cur2 = parseInt(el2.textContent, 10) || 0;
          el2.textContent = cur2 + 1;
        },
      });
    });
  });
  feed.querySelectorAll(".wall-item__reply-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const parentId = btn.dataset.reply;
      const slot = feed.querySelector(`[data-slot="${parentId}"]`);
      if (!slot || slot.dataset.open === "1") { if (slot) { slot.innerHTML = ""; slot.dataset.open = ""; } return; }
      slot.dataset.open = "1";
      slot.innerHTML = `
        <form class="wall-item__reply-form" data-testid="reply-form-${parentId}">
          <textarea maxlength="800" placeholder="Escreva uma resposta..." required data-testid="reply-body-${parentId}"></textarea>
          <div class="wall-item__reply-form-actions">
            <button type="button" class="secondary" data-cancel data-testid="reply-cancel-${parentId}">Cancelar</button>
            <button type="submit" data-testid="reply-submit-${parentId}">Responder</button>
          </div>
        </form>`;
      const form = slot.querySelector("form");
      const textarea = form.querySelector("textarea");
      form.querySelector("[data-cancel]").addEventListener("click", () => { slot.innerHTML = ""; slot.dataset.open = ""; });
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const body = textarea.value.trim();
        if (body.length < 2) return;
        const submitBtn = form.querySelector('button[type="submit"]');
        submitBtn.disabled = true; submitBtn.textContent = "Enviando…";
        try {
          const r = await apiFetch(`/posts/${encodeURIComponent(postId)}/comments`, {
            method: "POST", body: JSON.stringify({ body, parent_id: parentId }),
          });
          if (r.ok) {
            const created = await r.json();
            await loadComments(postId);
            const el = document.getElementById("post-cmt-count");
            el.textContent = (parseInt(el.textContent, 10) || 0) + 1;
            const newId = created && created.id;
            if (newId) {
              requestAnimationFrame(() => {
                const target = document.getElementById(`comment-${newId}`);
                if (target) {
                  target.scrollIntoView({ behavior: "smooth", block: "center" });
                  target.classList.add("wall-item--flash");
                  setTimeout(() => target.classList.remove("wall-item--flash"), 2400);
                }
              });
            }
          }
        } finally {
          submitBtn.disabled = false; submitBtn.textContent = "Responder";
        }
      });
      textarea.focus();
    });
  });
}

async function renderFollowAndFav(p) {
  // Wait for auth
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  const followBtn = document.getElementById("post-follow-btn");
  const favBtn    = document.getElementById("post-fav-btn");
  if (!auth.currentUser) {
    // Anonymous — show CTAs disabled or hidden entirely
    followBtn.hidden = true;
    favBtn.hidden = true;
    return;
  }
  // Follow button — only if not own post
  if (p.author_uid === auth.currentUser.uid) {
    followBtn.hidden = true;
  } else {
    followBtn.hidden = false;
    followBtn.textContent = "…";
    followBtn.disabled = true;
    try {
      const r = await apiFetch(`/follow/${encodeURIComponent(p.author_username)}/status`);
      if (r.ok) {
        const { following } = await r.json();
        setFollowState(followBtn, !!following);
      } else setFollowState(followBtn, false);
    } catch { setFollowState(followBtn, false); }
    followBtn.addEventListener("click", async () => {
      const was = followBtn.classList.contains("is-following");
      followBtn.disabled = true;
      setFollowState(followBtn, !was);
      try {
        const r = await apiFetch(`/follow/${encodeURIComponent(p.author_username)}`, {
          method: was ? "DELETE" : "POST",
        });
        if (!r.ok) throw new Error(await r.text());
      } catch { setFollowState(followBtn, was); }
      finally { followBtn.disabled = false; }
    });
  }

  // Favorite button
  favBtn.hidden = false;
  try {
    const r = await apiFetch(`/favorites/${encodeURIComponent(p.id)}/status`);
    if (r.ok) {
      const { favorited } = await r.json();
      setFavState(favBtn, !!favorited);
    }
  } catch { void 0; }
  favBtn.addEventListener("click", async () => {
    const was = favBtn.classList.contains("is-favorited");
    favBtn.disabled = true;
    setFavState(favBtn, !was);
    try {
      const r = await apiFetch(`/favorites/${encodeURIComponent(p.id)}`, {
        method: was ? "DELETE" : "POST",
      });
      if (!r.ok) throw new Error(await r.text());
      // update fav counter
      const el = document.getElementById("post-fav-count");
      const cur = parseInt(el.textContent, 10) || 0;
      el.textContent = Math.max(0, cur + (was ? -1 : 1));
    } catch { setFavState(favBtn, was); }
    finally { favBtn.disabled = false; }
  });
}

function setFollowState(btn, following) {
  btn.disabled = false;
  btn.classList.toggle("is-following", following);
  btn.textContent = following ? "Seguindo" : "Seguir autor";
}
function setFavState(btn, favorited) {
  btn.disabled = false;
  btn.classList.toggle("is-favorited", favorited);
  const span = btn.querySelector("span");
  if (span) span.textContent = favorited ? "Salvo" : "Salvar";
}

function showNotFound() {
  document.getElementById("loading").hidden = true;
  // Hide the whole post area AND the comments section — an empty
  // "Carregando…" comments card next to the not-found notice is confusing
  // and unprofessional. The user should see the notice, nothing else.
  const postEl = document.getElementById("post");
  if (postEl) postEl.hidden = true;
  const commentsEl = document.querySelector('[data-testid="comments-section"]');
  if (commentsEl) commentsEl.hidden = true;
  document.getElementById("notfound").hidden = false;
}

render();

/**
 * renderReportAction — shows a "Denunciar" affordance for logged-in users
 * who are NOT the author. Opens a small modal that lets the reporter pick
 * a reason (spam / harassment / hate / porn / illegal / misinfo / off_topic
 * / other) and add an optional 500-char note, then POSTs to
 * /api/moderation/reports.
 */
async function renderReportAction(p) {
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  const me = auth.currentUser;
  if (!me || me.uid === p.author_uid) return;
  const wrapper = document.getElementById("post-owner-actions");
  if (!wrapper) return;
  // If the owner-actions toolbar already rendered (admin case), reveal it
  // so the Denunciar button doesn't hang alone in a hidden container.
  wrapper.hidden = false;
  // Ensure the buttons subgroup exists — non-admin viewers won't have it
  // because renderOwnerActions() bailed out early for them.
  let host = wrapper.querySelector('[data-role="buttons"]');
  if (!host) {
    wrapper.innerHTML = `
      <div class="post-view__owner-actions-context" data-role="context"></div>
      <div class="post-view__owner-actions-buttons" data-role="buttons"></div>
    `;
    host = wrapper.querySelector('[data-role="buttons"]');
  }

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "post-view__report-btn";
  btn.dataset.testid = "post-report-btn";
  btn.innerHTML = `
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
    <span>Denunciar</span>`;
  host.appendChild(btn);

  btn.addEventListener("click", () => openReportModal({
    target_kind: "post",
    target_id: p.id,
    target_title: p.title,
  }));
}

async function openReportModal({ target_kind, target_id, target_title }) {
  const reasons = [
    ["spam",       "Spam ou repetição"],
    ["harassment", "Assédio / agressão pessoal"],
    ["hate",       "Discurso de ódio / preconceito"],
    ["porn",       "Conteúdo sexual explícito / nudez"],
    ["illegal",    "Ilegal (pirataria, ameaças, etc.)"],
    ["misinfo",    "Desinformação / fake news"],
    ["off_topic", "Fora do escopo da plataforma"],
    ["other",      "Outro motivo (explique abaixo)"],
  ];

  const overlay = document.createElement("div");
  overlay.className = "ui-modal report-modal";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.dataset.testid = "report-modal";
  overlay.innerHTML = `
    <div class="ui-modal__backdrop" data-close></div>
    <div class="ui-modal__panel report-modal__panel">
      <button type="button" class="ui-modal__close" data-close aria-label="Fechar">×</button>
      <h3 class="ui-modal__title">Denunciar publicação</h3>
      <p class="ui-modal__desc">Selecione o motivo. Sua identidade não é revelada ao autor — apenas nossa moderação vê a denúncia.</p>
      ${target_title ? `<p class="report-modal__target">"${target_title.replace(/[<>&]/g, "")}"</p>` : ""}
      <div class="report-modal__reasons" role="radiogroup">
        ${reasons.map(([k, label], i) => `
          <label class="report-modal__reason" data-testid="report-reason-${k}">
            <input type="radio" name="reason" value="${k}" ${i === 0 ? "checked" : ""} />
            <span>${label}</span>
          </label>
        `).join("")}
      </div>
      <label class="report-modal__notes-label">
        Detalhes (opcional):
        <textarea data-testid="report-details" maxlength="500" rows="3" placeholder="Contexto adicional para a moderação…"></textarea>
      </label>
      <div class="ui-modal__actions">
        <button type="button" class="ui-modal__btn" data-close data-testid="report-cancel">Cancelar</button>
        <button type="button" class="ui-modal__btn ui-modal__btn--primary" data-role="submit" data-testid="report-submit">Enviar denúncia</button>
      </div>
      <p class="report-modal__error" data-role="error" hidden></p>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
  document.addEventListener("keydown", function onEsc(e) {
    if (e.key === "Escape") { close(); document.removeEventListener("keydown", onEsc); }
  });

  overlay.querySelector('[data-role="submit"]').addEventListener("click", async () => {
    const reason = overlay.querySelector('input[name="reason"]:checked').value;
    const details = overlay.querySelector('textarea').value.trim();
    const errEl = overlay.querySelector('[data-role="error"]');
    errEl.hidden = true;
    try {
      const r = await apiFetch("/moderation/reports", {
        method: "POST",
        body: JSON.stringify({ target_kind, target_id, reason, details: details || null }),
      });
      if (!r.ok) {
        const { detail } = await r.json().catch(() => ({}));
        const map = {
          duplicate_report: "Você já denunciou este item — nossa moderação vai analisar.",
          own_target:       "Não é possível denunciar seu próprio conteúdo.",
          rate_limited:     "Muitas denúncias em pouco tempo. Tente novamente em uma hora.",
        };
        errEl.textContent = map[detail] || `Erro ${r.status}. Tente novamente.`;
        errEl.hidden = false;
        return;
      }
      const { alertDialog } = await import("./ui-modal.js");
      close();
      await alertDialog({
        title: "Denúncia enviada ✓",
        message: "Obrigado. Nossa equipe de moderação vai analisar em breve. Sua identidade não é revelada ao autor.",
      });
    } catch (e) {
      errEl.textContent = `Erro: ${e.message}`;
      errEl.hidden = false;
    }
  });
}

/**
 * renderCuratorPickAction — shows a small "Selecionar como destaque" pill
 * that lets an official curator (of this post's area) promote a common
 * article to the "Selecionado por Curador Oficial" state. Toggling the pill
 * calls POST /api/posts/{id}/curator-pick.
 *
 * Visible ONLY when:
 *   • Caller is logged in;
 *   • Caller is NOT the post's author;
 *   • Post is NOT already `is_official`;
 *   • Caller has post.area in curator_areas (or is admin).
 */
async function renderCuratorPickAction(p) {
  if (p.is_official) return;
  // Publications only — recommendations already have their own affordances.
  if (p.kind !== "publication") return;

  // Wait for auth
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  const me = auth.currentUser;
  if (!me) return;
  if (me.uid === p.author_uid) return;

  let profile;
  try {
    const r = await apiFetch("/users/me");
    if (!r.ok) return;
    profile = await r.json();
  } catch { return; }
  const isAdmin = !!profile.is_admin;
  const areas = Array.isArray(profile.curator_areas) ? profile.curator_areas : [];
  const isCuratorOfArea = !!profile.is_curator && areas.includes(p.area);
  if (!isAdmin && !isCuratorOfArea) return;

  const wrapper = document.getElementById("post-owner-actions");
  if (!wrapper) return;
  wrapper.hidden = false;
  let host = wrapper.querySelector('[data-role="context"]');
  if (!host) {
    wrapper.innerHTML = `
      <div class="post-view__owner-actions-context" data-role="context"></div>
      <div class="post-view__owner-actions-buttons" data-role="buttons"></div>
    `;
    host = wrapper.querySelector('[data-role="context"]');
  }

  const pickedByMe = p.picked_by_uid === me.uid;
  const pickedByOther = !!(p.picked_by_uid && p.picked_by_uid !== me.uid);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "post-view__pick-btn" + (pickedByMe ? " is-picked" : "");
  btn.dataset.testid = "post-curator-pick-btn";
  const label = pickedByMe
    ? "✦ Destacado por você — clique para remover"
    : pickedByOther
      ? `✦ Já destacado por @${p.picked_by_username || "curador"} — clique para transferir`
      : "✦ Selecionar como destaque editorial";
  btn.innerHTML = `<span>${label}</span>`;
  host.appendChild(btn);

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = "…";
    try {
      const r = await apiFetch(`/posts/${encodeURIComponent(p.id)}/curator-pick`, { method: "POST" });
      if (!r.ok) {
        btn.disabled = false;
        btn.textContent = original;
        const { alertDialog } = await import("./ui-modal.js");
        await alertDialog({ title: "Não foi possível destacar", message: `Erro ${r.status}. Tente novamente.` });
        return;
      }
      // Full page reload to re-render the seal on the fresh post payload —
      // avoids intricate optimistic patching of the DOM (area seal, popover
      // metadata, curator name, etc.).
      window.location.reload();
    } catch (e) {
      btn.disabled = false;
      btn.textContent = original;
    }
  });
}

/**
 * mountVoteWidget — Reddit-style upvote/downvote UI for publications.
 * Uses POST /posts/{id}/vote with value ∈ {-1, 0, 1}.
 * Only visible to signed-in users who aren't the author.
 */
async function mountVoteWidget(post) {
  const widget = document.getElementById("post-vote-widget");
  if (!widget || post.kind !== "publication") return;

  const upBtn = document.getElementById("vote-up-btn");
  const downBtn = document.getElementById("vote-down-btn");
  const scoreEl = document.getElementById("vote-score");

  // Everyone (signed-in or not) can vote — anonymous uses IP+UA fingerprint.
  // Post authors are the only exception: they see the widget in read-only mode.
  let user = auth.currentUser;
  try { await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); }); }
  catch { /* ignore */ }
  user = auth.currentUser;
  const isAuthor = !!user && user.uid === post.author_uid;
  if (isAuthor) {
    widget.hidden = false;
    upBtn.disabled = true;
    downBtn.disabled = true;
    scoreEl.textContent = String(post.vote_score || 0);
    return;
  }

  widget.hidden = false;

  // Fetch caller's current vote
  let myVote = 0;
  try {
    const r = await apiFetch(`/posts/${encodeURIComponent(post.id)}/vote`);
    if (r.ok) {
      const d = await r.json();
      myVote = d.my_vote || 0;
      scoreEl.textContent = String(d.vote_score || 0);
    } else {
      scoreEl.textContent = String(post.vote_score || 0);
    }
  } catch { scoreEl.textContent = String(post.vote_score || 0); }
  applyVoteVisual(upBtn, downBtn, myVote);

  const cast = async (value) => {
    upBtn.disabled = true;
    downBtn.disabled = true;
    try {
      const r = await apiFetch(`/posts/${encodeURIComponent(post.id)}/vote`, {
        method: "POST",
        body: JSON.stringify({ value }),
      });
      if (r.ok) {
        const d = await r.json();
        myVote = d.my_vote || 0;
        scoreEl.textContent = String(d.vote_score || 0);
        applyVoteVisual(upBtn, downBtn, myVote);
      }
    } finally {
      upBtn.disabled = false;
      downBtn.disabled = false;
    }
  };

  upBtn.addEventListener("click", () => cast(myVote === 1 ? 0 : 1));
  downBtn.addEventListener("click", () => cast(myVote === -1 ? 0 : -1));
}

function applyVoteVisual(upBtn, downBtn, myVote) {
  upBtn.classList.toggle("is-active", myVote === 1);
  downBtn.classList.toggle("is-active", myVote === -1);
}

