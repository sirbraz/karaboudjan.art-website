/*
 * share-modal.js — Modal genérico "Compartilhar" reutilizável.
 *
 * Uso:
 *   import { openShareModal } from "./share-modal.js";
 *   openShareModal({
 *     title:       "Compartilhar publicação",
 *     subtitle:    "«Título do post»",
 *     shareUrl:    "https://.../api/p/<id>",   // absoluto, requerido
 *     imgUrl:      "https://.../api/posts/<id>/og.png",
 *     imgAlt:      "OG preview",
 *     imgFilename: "post-<id>.png",
 *     message:     "Vale a pena esta leitura no Karaboudjan.art:",
 *     shareTitle:  "Publicação no Karaboudjan.art",
 *   });
 *
 * Reutiliza as classes CSS `.share-streak-modal__…` já polidas para
 * mobile/desktop — bastam parâmetros pra ter o mesmo visual em qualquer
 * tipo de conteúdo (streak, badge, post, coleção, futuro).
 */

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

export function openShareModal({
  title,
  subtitle = "",
  shareUrl,
  imgUrl,
  imgAlt = "",
  imgFilename = "karaboudjan-share.png",
  message = "",
  shareTitle = "Karaboudjan.art",
  testidPrefix = "share",
}) {
  if (!shareUrl || !imgUrl) {
    throw new Error("openShareModal requires shareUrl and imgUrl");
  }

  const overlay = document.createElement("div");
  overlay.className = "ui-modal share-streak-modal";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.dataset.testid = `${testidPrefix}-modal`;
  overlay.innerHTML = `
    <div class="ui-modal__backdrop" data-close></div>
    <div class="ui-modal__panel share-streak-modal__panel">
      <button type="button" class="ui-modal__close" data-close aria-label="Fechar">×</button>
      <h3 class="ui-modal__title">${esc(title)}</h3>
      ${subtitle ? `<p class="ui-modal__desc">${esc(subtitle)}</p>` : ""}

      <div class="share-streak-modal__preview" data-testid="${testidPrefix}-preview">
        <img src="${esc(imgUrl)}" alt="${esc(imgAlt || title)}" loading="eager" />
      </div>

      <div class="share-streak-modal__actions">
        <button type="button" class="share-streak-modal__btn share-streak-modal__btn--primary" data-role="native" data-testid="${testidPrefix}-native" hidden>
          Compartilhar…
        </button>
        <a class="share-streak-modal__btn share-streak-modal__btn--wa" href="https://api.whatsapp.com/send?text=${encodeURIComponent(message + " " + shareUrl)}" target="_blank" rel="noopener" data-testid="${testidPrefix}-wa">
          WhatsApp
        </a>
        <a class="share-streak-modal__btn share-streak-modal__btn--x" href="https://x.com/intent/tweet?text=${encodeURIComponent(message)}&url=${encodeURIComponent(shareUrl)}" target="_blank" rel="noopener" data-testid="${testidPrefix}-x" aria-label="Compartilhar no X">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
        </a>
        <button type="button" class="share-streak-modal__btn" data-role="copy" data-testid="${testidPrefix}-copy">
          Copiar link
        </button>
        <a class="share-streak-modal__btn share-streak-modal__btn--dl" href="${esc(imgUrl)}" download="${esc(imgFilename)}" data-testid="${testidPrefix}-download">
          Baixar PNG
        </a>
      </div>
      <p class="share-streak-modal__hint" data-role="hint" data-testid="${testidPrefix}-hint" hidden></p>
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

  // Web Share API — only offer when the browser supports it.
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
            const file = new File([blob], imgFilename, { type: "image/png" });
            if (navigator.canShare({ files: [file] })) {
              await navigator.share({ files: [file], title: shareTitle, text: message, url: shareUrl });
              return;
            }
          } catch { /* fallthrough to url share */ }
        }
        await navigator.share({ title: shareTitle, text: message, url: shareUrl });
      } catch (e) {
        if (e && e.name !== "AbortError") setHint("Não foi possível abrir o compartilhamento.", "err");
      }
    });
  }

  overlay.querySelector('[data-role="copy"]').addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(`${message} ${shareUrl}`.trim());
      setHint("Link copiado ✓");
    } catch { setHint("Não foi possível copiar.", "err"); }
  });

  return { close };
}
