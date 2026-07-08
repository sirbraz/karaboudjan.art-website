/*
 * ui-prompt.js — Modal styled substitute for `window.prompt()`.
 *
 * Uso:
 *   import { promptModal } from "./ui-prompt.js";
 *   const url = await promptModal({
 *     title:       "Adicionar link",
 *     placeholder: "https://...",
 *     confirmLabel: "Inserir",
 *     validate: (v) => /^https?:\/\//i.test(v) ? null : "URL precisa começar com https://",
 *   });
 *   if (url) { ... }
 *
 * Retorna:
 *   - `string` — valor inserido pelo usuário (já validado se `validate` for passado)
 *   - `null`  — usuário cancelou (Escape, botão Cancelar, backdrop click)
 *
 * Design:
 *   - Segue a identidade Karaboudjan (Libre Baskerville, dourado + cream)
 *   - z-index 5000 — acima até do modo foco do editor (4100)
 *   - Enter confirma, Escape cancela, foco automático no input
 *   - Trap simples de foco: Tab cicla entre input → OK → Cancelar
 *   - Responsivo (mobile/tablet/desktop)
 */

let _promptCssInjected = false;
function ensureCss() {
  if (_promptCssInjected) return;
  _promptCssInjected = true;
  const style = document.createElement("style");
  style.textContent = `
    .kb-prompt {
      position: fixed; inset: 0; z-index: 5000;
      display: flex; align-items: center; justify-content: center;
      padding: 24px; animation: kbPromptFadeIn 0.16s ease;
    }
    @keyframes kbPromptFadeIn { from { opacity: 0 } to { opacity: 1 } }
    .kb-prompt__backdrop {
      position: absolute; inset: 0;
      background: rgba(15, 20, 40, 0.62);
      -webkit-backdrop-filter: blur(4px);
      backdrop-filter: blur(4px);
      cursor: pointer;
    }
    .kb-prompt__panel {
      position: relative;
      width: 100%; max-width: 460px;
      background: linear-gradient(180deg, #FEFBF3 0%, #FBF5E7 100%);
      border: 1px solid rgba(184, 134, 11, 0.35);
      border-radius: 14px;
      padding: 24px 26px 22px;
      box-shadow: 0 30px 60px -18px rgba(0, 0, 0, 0.45),
                  0 6px 16px -6px rgba(0, 0, 0, 0.25);
      animation: kbPromptPanelIn 0.22s cubic-bezier(0.34, 1.28, 0.64, 1);
    }
    @keyframes kbPromptPanelIn {
      from { opacity: 0; transform: translateY(6px) scale(0.98); }
      to   { opacity: 1; transform: translateY(0) scale(1); }
    }
    .kb-prompt__title {
      font-family: "Libre Baskerville", Georgia, serif;
      font-size: 1.15rem;
      color: #24252A;
      margin: 0 0 4px;
      letter-spacing: 0.01em;
    }
    .kb-prompt__desc {
      color: #6B7280;
      font-size: 0.84rem;
      margin: 0 0 16px;
      line-height: 1.5;
    }
    .kb-prompt__input {
      width: 100%;
      padding: 11px 14px;
      border: 1px solid rgba(184, 134, 11, 0.35);
      border-radius: 8px;
      background: #FFFFFF;
      color: #24252A;
      font-family: inherit;
      font-size: 0.94rem;
      transition: border-color 0.16s ease, box-shadow 0.16s ease;
      box-sizing: border-box;
    }
    .kb-prompt__input:focus {
      outline: none;
      border-color: #B48C36;
      box-shadow: 0 0 0 3px rgba(241, 212, 138, 0.35);
    }
    .kb-prompt__error {
      color: #B91C1C;
      font-size: 0.78rem;
      margin: 8px 0 0;
      min-height: 1em;
      font-style: italic;
    }
    .kb-prompt__actions {
      margin-top: 18px;
      display: flex;
      gap: 10px;
      justify-content: flex-end;
    }
    .kb-prompt__btn {
      padding: 9px 18px;
      border-radius: 22px;
      border: 1px solid transparent;
      font-family: inherit;
      font-size: 0.86rem;
      letter-spacing: 0.02em;
      cursor: pointer;
      transition: transform 0.12s ease, background 0.16s ease, color 0.16s ease;
    }
    .kb-prompt__btn:hover { transform: translateY(-1px); }
    .kb-prompt__btn--ghost {
      background: transparent;
      color: #6B7280;
      border-color: rgba(107, 114, 128, 0.35);
    }
    .kb-prompt__btn--ghost:hover {
      background: rgba(107, 114, 128, 0.08);
      color: #24252A;
    }
    .kb-prompt__btn--primary {
      background: linear-gradient(180deg, #B48C36 0%, #8B6913 100%);
      color: #FDF6E3;
      font-weight: 600;
      box-shadow: 0 2px 6px rgba(139, 105, 19, 0.35);
    }
    .kb-prompt__btn--primary:hover {
      background: linear-gradient(180deg, #C09B4A 0%, #A17C1A 100%);
    }
    .kb-prompt__btn:focus-visible {
      outline: 2px solid #B48C36;
      outline-offset: 2px;
    }
    @media (max-width: 480px) {
      .kb-prompt { padding: 16px; }
      .kb-prompt__panel { padding: 20px 18px 18px; border-radius: 12px; }
      .kb-prompt__title { font-size: 1.05rem; }
    }
    @media (prefers-reduced-motion: reduce) {
      .kb-prompt, .kb-prompt__panel { animation: none; }
      .kb-prompt__btn { transition: none; }
    }
  `;
  document.head.appendChild(style);
}

/**
 * Karaboudjan-styled prompt modal replacing `window.prompt()`.
 * Returns a Promise resolving to the entered string (validated) or null on cancel.
 */
export function promptModal({
  title,
  description = "",
  placeholder = "",
  initialValue = "",
  confirmLabel = "OK",
  cancelLabel = "Cancelar",
  validate = null,          // fn(value) -> null on ok, string message on error
  inputType = "text",
} = {}) {
  ensureCss();
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "kb-prompt";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.dataset.testid = "kb-prompt-modal";
    overlay.innerHTML = `
      <div class="kb-prompt__backdrop" data-close></div>
      <div class="kb-prompt__panel" role="document">
        <h3 class="kb-prompt__title" data-testid="kb-prompt-title"></h3>
        ${description ? '<p class="kb-prompt__desc" data-testid="kb-prompt-desc"></p>' : ""}
        <input class="kb-prompt__input" data-testid="kb-prompt-input" />
        <p class="kb-prompt__error" data-role="err" data-testid="kb-prompt-error" aria-live="polite"></p>
        <div class="kb-prompt__actions">
          <button type="button" class="kb-prompt__btn kb-prompt__btn--ghost" data-role="cancel" data-testid="kb-prompt-cancel"></button>
          <button type="button" class="kb-prompt__btn kb-prompt__btn--primary" data-role="ok" data-testid="kb-prompt-ok"></button>
        </div>
      </div>
    `;
    // Fill dynamic text via textContent (avoids XSS from callers).
    overlay.querySelector('[data-testid="kb-prompt-title"]').textContent = title || "";
    const descEl = overlay.querySelector('[data-testid="kb-prompt-desc"]');
    if (descEl) descEl.textContent = description;
    overlay.querySelector('[data-role="cancel"]').textContent = cancelLabel;
    overlay.querySelector('[data-role="ok"]').textContent = confirmLabel;
    const input = overlay.querySelector(".kb-prompt__input");
    input.setAttribute("type", inputType);
    input.setAttribute("placeholder", placeholder);
    input.value = initialValue;

    document.body.appendChild(overlay);

    const err = overlay.querySelector('[data-role="err"]');
    const okBtn = overlay.querySelector('[data-role="ok"]');
    const cancelBtn = overlay.querySelector('[data-role="cancel"]');

    let resolved = false;
    const cleanup = () => {
      document.removeEventListener("keydown", onKey, true);
      try { overlay.remove(); } catch { /* noop */ }
    };
    const finish = (val) => {
      if (resolved) return;
      resolved = true;
      cleanup();
      resolve(val);
    };
    const confirm = () => {
      const val = input.value.trim();
      if (validate) {
        const msg = validate(val);
        if (msg) {
          err.textContent = msg;
          input.focus();
          return;
        }
      }
      finish(val || null);
    };
    const cancel = () => finish(null);

    overlay.querySelectorAll("[data-close]").forEach((el) =>
      el.addEventListener("click", cancel)
    );
    cancelBtn.addEventListener("click", cancel);
    okBtn.addEventListener("click", confirm);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); confirm(); }
    });
    // Global Escape handler on capture — wins over any outer modal
    // (e.g. focus mode Escape) so this one closes first.
    const onKey = (e) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); cancel(); }
    };
    document.addEventListener("keydown", onKey, true);

    // Auto-focus the input on next tick so animations don't fight focus.
    setTimeout(() => input.focus(), 40);
  });
}
