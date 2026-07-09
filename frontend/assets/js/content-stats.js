/*
 * content-stats.js — Ratings + aggregate stats widget for book/film/series
 * detail pages. Read-safe (no auth) for anon visitors, drop-in for the
 * details page.
 *
 * Usage:
 *   import { mountContentStats } from "./content-stats.js";
 *   mountContentStats(mountElement, { kind: "book", id: bookId });
 *
 * Data flow:
 *   GET /api/content/{kind}/{id}/stats   (public)
 *   GET /api/ratings/{kind}/{id}/me      (auth)
 *   POST /api/ratings/{kind}/{id}        (auth)
 *   DELETE /api/ratings/{kind}/{id}      (auth)
 */
import { auth, apiFetch, API } from "./auth-lib.js";

function fmtNumber(n) {
  if (typeof n !== "number" || !isFinite(n)) return "—";
  if (n >= 1000000) return (n / 1000000).toFixed(1).replace(".0", "") + "M";
  if (n >= 1000) return (n / 1000).toFixed(1).replace(".0", "") + "k";
  return String(n);
}

function fmtDays(days) {
  if (days == null) return null;
  if (days < 1) {
    const h = Math.max(1, Math.round(days * 24));
    return `${h}h`;
  }
  if (days < 60) {
    return `${Math.round(days)} ${Math.round(days) === 1 ? "dia" : "dias"}`;
  }
  const months = Math.round(days / 30);
  return `${months} ${months === 1 ? "mês" : "meses"}`;
}

const KIND_LABEL = { book: "livro", film: "filme", series: "série" };

async function fetchPublic(path) {
  const res = await fetch(`${API}${path}`);
  return res.ok ? await res.json() : null;
}

/**
 * Mount the stats + rating widget inside `mount`.
 * Options:
 *   - kind: "book" | "film" | "series"
 *   - id:   content id (required)
 */
export async function mountContentStats(mount, { kind, id }) {
  if (!mount || !kind || !id) return;
  mount.innerHTML = `
    <section class="content-stats" data-testid="content-stats" aria-live="polite">
      <div class="content-stats__loading">Carregando estatísticas…</div>
    </section>
  `;
  const stats = await fetchPublic(`/content/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/stats`);
  if (!stats) {
    mount.innerHTML = `<section class="content-stats content-stats--empty" data-testid="content-stats">Sem estatísticas.</section>`;
    return;
  }
  const kindLabel = KIND_LABEL[kind] || kind;
  const avgLabel = stats.avg_rating != null ? stats.avg_rating.toFixed(1) : "—";
  const readingTime = fmtDays(stats.avg_reading_days);
  mount.innerHTML = `
    <section class="content-stats" data-testid="content-stats">
      <div class="content-stats__row">
        <div class="content-stats__rating" data-testid="content-stats-rating-block">
          <div class="content-stats__rating-number" data-testid="content-stats-avg">
            <span class="content-stats__rating-avg">${avgLabel}</span>
            <span class="content-stats__rating-slash">/ 5</span>
          </div>
          <div class="content-stats__rating-stars" aria-hidden="true">${renderStars(stats.avg_rating || 0)}</div>
          <div class="content-stats__rating-count" data-testid="content-stats-count">${fmtNumber(stats.rating_count || 0)} ${stats.rating_count === 1 ? "avaliação" : "avaliações"}</div>
        </div>
        <div class="content-stats__cards">
          ${kind === "book" ? `
            <div class="content-stats__card" data-testid="content-stats-readers">
              <span class="content-stats__card-num">${fmtNumber(stats.reader_count || 0)}</span>
              <span class="content-stats__card-label">leitor${stats.reader_count === 1 ? "" : "es"}</span>
            </div>
            <div class="content-stats__card" data-testid="content-stats-reading">
              <span class="content-stats__card-num">${fmtNumber(stats.reading_count || 0)}</span>
              <span class="content-stats__card-label">lendo agora</span>
            </div>
            <div class="content-stats__card" data-testid="content-stats-dropped">
              <span class="content-stats__card-num">${fmtNumber(stats.dropped_count || 0)}</span>
              <span class="content-stats__card-label">abandonaram</span>
            </div>
            <div class="content-stats__card" data-testid="content-stats-want">
              <span class="content-stats__card-num">${fmtNumber(stats.want_count || 0)}</span>
              <span class="content-stats__card-label">querem ler</span>
            </div>
            ${readingTime ? `
              <div class="content-stats__card content-stats__card--wide" data-testid="content-stats-time">
                <span class="content-stats__card-num">${readingTime}</span>
                <span class="content-stats__card-label">tempo médio de leitura</span>
              </div>
            ` : ""}
          ` : ""}
        </div>
      </div>
      <div class="content-stats__my-rating" data-testid="content-stats-my-rating">
        <div class="content-stats__my-rating-label">Sua avaliação:</div>
        <div class="content-stats__stars" data-role="my-stars">
          ${[1, 2, 3, 4, 5].map((n) => `
            <button type="button"
                    class="content-stats__star"
                    data-score="${n}"
                    data-testid="content-stats-star-${n}"
                    aria-label="Dar ${n} estrela${n > 1 ? "s" : ""}">★</button>
          `).join("")}
          <button type="button" class="content-stats__clear-btn" data-role="clear-rating" data-testid="content-stats-clear" hidden>Limpar</button>
        </div>
        <div class="content-stats__hint" data-role="hint">Entre para avaliar este ${kindLabel}.</div>
      </div>
    </section>
  `;
  // Wire star interactions (only if logged in)
  wireStars(mount, { kind, id });
}

function renderStars(score) {
  const full = Math.floor(score);
  const half = (score - full) >= 0.5;
  const stars = [];
  for (let i = 0; i < 5; i++) {
    if (i < full) stars.push('<span class="content-stats__disp-star content-stats__disp-star--full">★</span>');
    else if (i === full && half) stars.push('<span class="content-stats__disp-star content-stats__disp-star--half">★</span>');
    else stars.push('<span class="content-stats__disp-star">★</span>');
  }
  return stars.join("");
}

function wireStars(mount, { kind, id }) {
  const stars = mount.querySelectorAll('[data-role="my-stars"] .content-stats__star');
  const clearBtn = mount.querySelector('[data-role="clear-rating"]');
  const hint = mount.querySelector('[data-role="hint"]');

  // Local savedScore mirrors the server-side rating. All UI transitions
  // (hover preview, click, clear) update this in-memory value so we don't
  // race a stale GET against an in-flight POST.
  let savedScore = null;

  const paintScore = (score) => {
    stars.forEach((s) => {
      const n = Number(s.dataset.score);
      s.classList.toggle("is-selected", score != null && n <= score);
    });
    if (clearBtn) clearBtn.hidden = score == null;
  };

  const currentUser = auth.currentUser;
  if (!currentUser) {
    stars.forEach((s) => { s.disabled = true; s.classList.add("is-disabled"); });
    return;
  }
  hint.textContent = "Toque nas estrelas para avaliar.";

  // Fetch initial rating from the server ONCE, then keep state locally.
  apiFetch(`/ratings/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/me`, { silent403: true })
    .then((r) => (r.ok ? r.json() : { score: null }))
    .then((data) => { savedScore = data.score; paintScore(savedScore); })
    .catch(() => paintScore(savedScore));

  // Hover preview only makes sense on devices with a real pointing device.
  // On touch (mobile/tablet), the first tap fires `mouseenter` which used to
  // paint the star without committing — user had to tap twice. Gate the
  // preview behind `hover: hover` so a single tap on mobile goes straight
  // to `click`.
  const supportsHover = typeof window !== "undefined"
    && window.matchMedia
    && window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  stars.forEach((s) => {
    if (supportsHover) {
      s.addEventListener("mouseenter", () => paintScore(Number(s.dataset.score)));
      s.addEventListener("mouseleave", () => paintScore(savedScore));
    }
    s.addEventListener("click", async () => {
      const score = Number(s.dataset.score);
      // Optimistically paint and store — POST failure will revert.
      const prev = savedScore;
      savedScore = score;
      paintScore(savedScore);
      hint.textContent = "Salvando…";
      const r = await apiFetch(`/ratings/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`, {
        method: "POST",
        body: JSON.stringify({ score }),
      });
      if (r.ok) {
        hint.textContent = "Avaliação registrada!";
        // Refresh the AGGREGATE numbers only (not the star widget itself)
        // so we don't blow away the click state or race the POST.
        refreshAggregate(mount, { kind, id });
      } else {
        // Revert local state on failure so the UI matches the server.
        savedScore = prev;
        paintScore(savedScore);
        hint.textContent = "Não foi possível salvar. Tente novamente.";
      }
    });
  });

  if (clearBtn) {
    clearBtn.addEventListener("click", async () => {
      const prev = savedScore;
      savedScore = null;
      paintScore(null);
      hint.textContent = "Removendo…";
      const r = await apiFetch(`/ratings/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (r.ok) {
        hint.textContent = "Avaliação removida.";
        refreshAggregate(mount, { kind, id });
      } else {
        savedScore = prev;
        paintScore(savedScore);
        hint.textContent = "Não foi possível remover. Tente novamente.";
      }
    });
  }
}

/**
 * Refresh only the aggregate numbers (avg/counts) inside the widget, without
 * remounting the rating stars — so we never clobber the user's in-progress
 * interaction or race a fresh GET against their POST.
 */
async function refreshAggregate(mount, { kind, id }) {
  const stats = await fetchPublic(`/content/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/stats`);
  if (!stats) return;
  const avgEl   = mount.querySelector('.content-stats__rating-avg');
  const starsEl = mount.querySelector('.content-stats__rating-stars');
  const countEl = mount.querySelector('[data-testid="content-stats-count"]');
  if (avgEl)   avgEl.textContent = stats.avg_rating != null ? stats.avg_rating.toFixed(1) : "—";
  if (starsEl) starsEl.innerHTML = renderStars(stats.avg_rating || 0);
  if (countEl) countEl.textContent = `${fmtNumber(stats.rating_count || 0)} ${stats.rating_count === 1 ? "avaliação" : "avaliações"}`;

  if (kind === "book") {
    const map = {
      "content-stats-readers": stats.reader_count,
      "content-stats-reading": stats.reading_count,
      "content-stats-dropped": stats.dropped_count,
      "content-stats-want":    stats.want_count,
    };
    Object.entries(map).forEach(([tid, val]) => {
      const el = mount.querySelector(`[data-testid="${tid}"] .content-stats__card-num`);
      if (el) el.textContent = fmtNumber(val || 0);
    });
  }
}
