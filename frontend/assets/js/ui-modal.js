/*
 * ui-modal.js — Reusable pretty modal dialogs.
 * Exports:
 *   confirmDialog({title, message, confirmLabel, cancelLabel, danger}) → Promise<bool>
 *   alertDialog({title, message}) → Promise<void>
 *
 * Styles are in auth.css under .ui-modal*.
 */

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}

function buildModal({ title, message, confirmLabel, cancelLabel, danger, hideCancel }) {
  const wrap = document.createElement("div");
  wrap.className = "ui-modal";
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "true");
  wrap.dataset.testid = "ui-modal";
  wrap.innerHTML = `
    <div class="ui-modal__backdrop" data-close="cancel"></div>
    <div class="ui-modal__panel">
      <button type="button" class="ui-modal__close" data-close="cancel" aria-label="Fechar">×</button>
      <h3 class="ui-modal__title">${esc(title || "Confirmar")}</h3>
      <p class="ui-modal__message">${(message || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\n/g,"<br/>")}</p>
      <div class="ui-modal__actions">
        ${hideCancel ? "" : `<button type="button" class="ui-modal__btn" data-close="cancel" data-testid="ui-modal-cancel">${esc(cancelLabel || "Cancelar")}</button>`}
        <button type="button" class="ui-modal__btn ui-modal__btn--${danger ? "danger" : "primary"}" data-close="confirm" data-testid="ui-modal-confirm">${esc(confirmLabel || "Confirmar")}</button>
      </div>
    </div>
  `;
  return wrap;
}

export function confirmDialog(opts = {}) {
  return new Promise((resolve) => {
    const modal = buildModal(opts);
    document.body.appendChild(modal);
    const onEsc = (e) => { if (e.key === "Escape") { close("cancel"); } };
    document.addEventListener("keydown", onEsc);
    // Focus the confirm button for keyboard users
    setTimeout(() => {
      const btn = modal.querySelector('[data-testid="ui-modal-confirm"]');
      if (btn) btn.focus();
    }, 20);

    function close(reason) {
      document.removeEventListener("keydown", onEsc);
      modal.remove();
      resolve(reason === "confirm");
    }
    modal.querySelectorAll("[data-close]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        close(el.dataset.close);
      });
    });
  });
}

export function alertDialog(opts = {}) {
  return confirmDialog({ ...opts, hideCancel: true, confirmLabel: opts.confirmLabel || "OK" });
}

/**
 * promptDialog — pretty replacement for window.prompt().
 * Returns the entered string, or null if cancelled.
 * opts: { title, message, placeholder, confirmLabel, cancelLabel, defaultValue, inputType, validate }
 * `validate(v)` — optional; return string error to show, or falsy to accept.
 */
export function promptDialog(opts = {}) {
  return new Promise((resolve) => {
    const modal = document.createElement("div");
    modal.className = "ui-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.dataset.testid = "ui-prompt-modal";
    modal.innerHTML = `
      <div class="ui-modal__backdrop" data-close="cancel"></div>
      <div class="ui-modal__panel">
        <button type="button" class="ui-modal__close" data-close="cancel" aria-label="Fechar">×</button>
        <h3 class="ui-modal__title">${esc(opts.title || "Digite:")}</h3>
        ${opts.message ? `<p class="ui-modal__message">${esc(opts.message).replace(/\n/g, "<br/>")}</p>` : ""}
        <input type="${opts.inputType || 'text'}"
               class="ui-modal__input"
               data-testid="ui-prompt-input"
               placeholder="${esc(opts.placeholder || '')}"
               value="${esc(opts.defaultValue || '')}"
               autocomplete="off"
               spellcheck="false" />
        <div class="ui-modal__error" data-testid="ui-prompt-error" hidden></div>
        <div class="ui-modal__actions">
          <button type="button" class="ui-modal__btn" data-close="cancel" data-testid="ui-prompt-cancel">${esc(opts.cancelLabel || "Cancelar")}</button>
          <button type="button" class="ui-modal__btn ui-modal__btn--primary" data-testid="ui-prompt-confirm">${esc(opts.confirmLabel || "Confirmar")}</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    const input   = modal.querySelector('[data-testid="ui-prompt-input"]');
    const errEl   = modal.querySelector('[data-testid="ui-prompt-error"]');
    const confirm = modal.querySelector('[data-testid="ui-prompt-confirm"]');
    setTimeout(() => input.focus(), 30);

    const close = (val) => {
      document.removeEventListener("keydown", onKey);
      modal.remove();
      resolve(val);
    };
    const submit = () => {
      const v = input.value;
      const err = opts.validate ? opts.validate(v) : null;
      if (err) {
        errEl.textContent = err;
        errEl.hidden = false;
        return;
      }
      close(v);
    };
    const onKey = (e) => {
      if (e.key === "Escape") close(null);
      else if (e.key === "Enter") { e.preventDefault(); submit(); }
    };
    document.addEventListener("keydown", onKey);
    modal.querySelectorAll('[data-close]').forEach((el) => el.addEventListener("click", (e) => { e.preventDefault(); close(null); }));
    confirm.addEventListener("click", (e) => { e.preventDefault(); submit(); });
  });
}
