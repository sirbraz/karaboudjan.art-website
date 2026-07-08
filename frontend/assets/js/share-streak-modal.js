/*
 * share-streak-modal.js — Modal "Compartilhar minha ofensiva"
 *
 * Uso:
 *   import { openShareStreakModal } from "./share-streak-modal.js";
 *   openShareStreakModal({ username, current, longest });
 *
 * Fluxo:
 *  1) Preview do PNG 1200×630 gerado por /api/users/{username}/access-streak-og.png
 *  2) Botão de download direto
 *  3) Web Share API quando disponível (mobile → WhatsApp/Telegram/etc.)
 *  4) Fallback com links diretos: WhatsApp, X, copiar-link
 */
import { API } from "./auth-lib.js";

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

export async function openShareStreakModal({ username, current, longest }) {
  // Use the backend social HTML endpoint so WhatsApp/X/Discord render a
  // rich preview with the user's streak OG image + display name + bio.
  // Human browsers hit the same URL, get a meta-refresh in <100ms, and
  // land on the static profile page as if they'd clicked the direct link.
  // Absolute origin required — this URL is copied/pasted/rendered by
  // external services that don't know our page's base.
  const shareUrl = `${window.location.origin}/api/u/${encodeURIComponent(username)}`;
  const imgUrl   = `${API}/users/${encodeURIComponent(username)}/access-streak-og.png?t=${Date.now()}`;
  const cur = Number(current || 0);
  const lng = Number(longest || 0);
  const message = cur > 0
    ? `🔥 Estou com ${cur} ${cur === 1 ? "dia" : "dias"} de ofensiva no Karaboudjan.art (recorde: ${lng}). Leia comigo:`
    : `Curadoria diária de livros, filmes e séries no Karaboudjan.art:`;

  const overlay = document.createElement("div");
  overlay.className = "ui-modal share-streak-modal";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.dataset.testid = "share-streak-modal";
  overlay.innerHTML = `
    <div class="ui-modal__backdrop" data-close></div>
    <div class="ui-modal__panel share-streak-modal__panel">
      <button type="button" class="ui-modal__close" data-close aria-label="Fechar">×</button>
      <h3 class="ui-modal__title">Compartilhar sua ofensiva</h3>
      <p class="ui-modal__desc">Baixe a imagem ou compartilhe direto nas suas redes. Zero fricção.</p>

      <div class="share-streak-modal__preview" data-testid="share-streak-preview">
        <img src="${imgUrl}" alt="Ofensiva de @${esc(username)}" loading="eager" />
      </div>

      <div class="share-streak-modal__actions">
        <button type="button" class="share-streak-modal__btn share-streak-modal__btn--primary" data-role="native" data-testid="share-streak-native" hidden>
          Compartilhar…
        </button>
        <a class="share-streak-modal__btn share-streak-modal__btn--wa" href="https://api.whatsapp.com/send?text=${encodeURIComponent(message + " " + shareUrl)}" target="_blank" rel="noopener" data-testid="share-streak-wa">
          WhatsApp
        </a>
        <a class="share-streak-modal__btn share-streak-modal__btn--x" href="https://x.com/intent/tweet?text=${encodeURIComponent(message)}&url=${encodeURIComponent(shareUrl)}" target="_blank" rel="noopener" data-testid="share-streak-x" aria-label="Compartilhar no X">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
        </a>
        <button type="button" class="share-streak-modal__btn" data-role="copy" data-testid="share-streak-copy">
          Copiar link
        </button>
        <a class="share-streak-modal__btn share-streak-modal__btn--dl" href="${imgUrl}" download="${esc(username)}-ofensiva.png" data-testid="share-streak-download">
          Baixar PNG
        </a>
      </div>
      <p class="share-streak-modal__hint" data-role="hint" data-testid="share-streak-hint" hidden></p>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
  document.addEventListener("keydown", function onEsc(e) {
    if (e.key === "Escape") { close(); document.removeEventListener("keydown", onEsc); }
  });

  const hint = overlay.querySelector('[data-role="hint"]');
  const setHint = (t, kind = "ok") => {
    hint.hidden = false;
    hint.textContent = t;
    hint.dataset.kind = kind;
    setTimeout(() => { hint.hidden = true; }, 2500);
  };

  // Web Share API — only offer when the browser supports it AND file sharing
  // (so we can attach the PNG). Fallback to link-only share otherwise.
  const nativeBtn = overlay.querySelector('[data-role="native"]');
  if (navigator.share) {
    nativeBtn.hidden = false;
    nativeBtn.addEventListener("click", async () => {
      try {
        // Try to share the image as a file — falls back to URL if not supported.
        const canFiles = typeof navigator.canShare === "function";
        if (canFiles) {
          try {
            const r = await fetch(imgUrl);
            const blob = await r.blob();
            const file = new File([blob], `${username}-ofensiva.png`, { type: "image/png" });
            if (navigator.canShare({ files: [file] })) {
              await navigator.share({ files: [file], title: "Minha ofensiva no Karaboudjan.art", text: message, url: shareUrl });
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
