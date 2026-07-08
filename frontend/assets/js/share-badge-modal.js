/*
 * share-badge-modal.js — "Compartilhar conquista"
 *
 * Uso:
 *   import { openShareBadgeModal } from "./share-badge-modal.js";
 *   openShareBadgeModal({ username, badgeId, badgeName, badgeDesc });
 *
 * Reutiliza as classes CSS de `.share-streak-modal__…` (mesmo padrão visual
 * do modal de ofensiva) — a estética e a responsividade já estão maduras.
 *
 * Fluxo:
 *   1) Preview do PNG 1200×630 gerado por
 *      `/api/users/{username}/badges/{badge_id}/trophy-og.png`
 *   2) Web Share API quando o browser suporta (mobile → WhatsApp/etc.)
 *   3) Fallback com links diretos: WhatsApp, X, copiar link, baixar PNG.
 */
import { API } from "./auth-lib.js";

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

export async function openShareBadgeModal({ username, badgeId, badgeName, badgeDesc }) {
  // Use the backend social HTML endpoint so crawlers (WhatsApp/X/Discord)
  // render a rich preview. Humans get an instant meta-refresh to the
  // static profile page — no perceptible latency vs. sharing the direct URL.
  // Absolute origin required: the URL is consumed by external services.
  const shareUrl = `${window.location.origin}/api/u/${encodeURIComponent(username)}`;
  const imgUrl   = `${API}/users/${encodeURIComponent(username)}/badges/${encodeURIComponent(badgeId)}/trophy-og.png?t=${Date.now()}`;
  const name = badgeName || "Conquista";
  const desc = badgeDesc || "";
  const message = `Desbloqueei "${name}" no Karaboudjan.art. ${desc}`.trim();

  const overlay = document.createElement("div");
  // Reaproveita a classe `.share-streak-modal` — mesmo estilo/responsividade.
  overlay.className = "ui-modal share-streak-modal share-badge-modal";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.dataset.testid = "share-badge-modal";
  overlay.innerHTML = `
    <div class="ui-modal__backdrop" data-close></div>
    <div class="ui-modal__panel share-streak-modal__panel">
      <button type="button" class="ui-modal__close" data-close aria-label="Fechar">×</button>
      <h3 class="ui-modal__title">Compartilhar conquista</h3>
      <p class="ui-modal__desc"><strong>${esc(name)}</strong>${desc ? ` — ${esc(desc)}` : ""}</p>

      <div class="share-streak-modal__preview" data-testid="share-badge-preview">
        <img src="${imgUrl}" alt="Conquista ${esc(name)} de @${esc(username)}" loading="eager" />
      </div>

      <div class="share-streak-modal__actions">
        <button type="button" class="share-streak-modal__btn share-streak-modal__btn--primary" data-role="native" data-testid="share-badge-native" hidden>
          Compartilhar…
        </button>
        <a class="share-streak-modal__btn share-streak-modal__btn--wa" href="https://api.whatsapp.com/send?text=${encodeURIComponent(message + " " + shareUrl)}" target="_blank" rel="noopener" data-testid="share-badge-wa">
          WhatsApp
        </a>
        <a class="share-streak-modal__btn share-streak-modal__btn--x" href="https://x.com/intent/tweet?text=${encodeURIComponent(message)}&url=${encodeURIComponent(shareUrl)}" target="_blank" rel="noopener" data-testid="share-badge-x" aria-label="Compartilhar no X">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
        </a>
        <button type="button" class="share-streak-modal__btn" data-role="copy" data-testid="share-badge-copy">
          Copiar link
        </button>
        <a class="share-streak-modal__btn share-streak-modal__btn--dl" href="${imgUrl}" download="${esc(username)}-${esc(badgeId)}-conquista.png" data-testid="share-badge-download">
          Baixar PNG
        </a>
      </div>
      <p class="share-streak-modal__hint" data-role="hint" data-testid="share-badge-hint" hidden></p>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
  const onEsc = (e) => {
    if (e.key === "Escape") { close(); document.removeEventListener("keydown", onEsc); }
  };
  document.addEventListener("keydown", onEsc);

  const hint = overlay.querySelector('[data-role="hint"]');
  const setHint = (t, kind = "ok") => {
    hint.hidden = false;
    hint.textContent = t;
    hint.dataset.kind = kind;
    setTimeout(() => { hint.hidden = true; }, 2500);
  };

  // Web Share API — same pattern do share-streak. Só oferece quando o
  // browser suporta E consegue anexar arquivo (mobile principalmente).
  const nativeBtn = overlay.querySelector('[data-role="native"]');
  if (navigator.share) {
    nativeBtn.hidden = false;
    nativeBtn.addEventListener("click", async () => {
      try {
        const canFiles = typeof navigator.canShare === "function";
        if (canFiles) {
          try {
            const r = await fetch(imgUrl);
            const blob = await r.blob();
            const file = new File([blob], `${username}-${badgeId}-conquista.png`, { type: "image/png" });
            if (navigator.canShare({ files: [file] })) {
              await navigator.share({ files: [file], title: `Conquista "${name}" no Karaboudjan.art`, text: message, url: shareUrl });
              return;
            }
          } catch { /* fallthrough to url share */ }
        }
        await navigator.share({ title: "Karaboudjan.art", text: message, url: shareUrl });
      } catch (e) {
        if (e && e.name !== "AbortError") setHint("Não foi possível abrir o compartilhamento.", "err");
      }
    });
  }

  overlay.querySelector('[data-role="copy"]').addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(`${message} ${shareUrl}`);
      setHint("Link copiado ✓");
    } catch { setHint("Não foi possível copiar.", "err"); }
  });
}
