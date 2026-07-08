/*
 * undo-toast.js — Toast com botão "Desfazer" + contagem regressiva.
 *
 * Uso:
 *   import { showUndoToast } from "./undo-toast.js";
 *   showUndoToast({
 *     message: "Comentário excluído",
 *     seconds: 10,
 *     onUndo: async () => { await apiFetch(...) },
 *     onExpire: () => {},   // opcional
 *   });
 *
 * Fica ancorado no canto inferior direito (mobile: fundo, largura total).
 * Múltiplos toasts empilham do mais recente pra cima.
 */
const STACK_ID = "undo-toast-stack";

function ensureStack() {
  let stack = document.getElementById(STACK_ID);
  if (!stack) {
    stack = document.createElement("div");
    stack.id = STACK_ID;
    stack.className = "undo-toast-stack";
    stack.dataset.testid = "undo-toast-stack";
    document.body.appendChild(stack);
  }
  return stack;
}

export function showUndoToast({ message, seconds = 10, onUndo, onExpire }) {
  const stack = ensureStack();
  const toast = document.createElement("div");
  toast.className = "undo-toast";
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");
  toast.dataset.testid = "undo-toast";
  toast.innerHTML = `
    <div class="undo-toast__ring" aria-hidden="true">
      <svg viewBox="0 0 36 36" width="32" height="32">
        <circle class="undo-toast__ring-bg" cx="18" cy="18" r="15.5" fill="none" stroke-width="2.5"/>
        <circle class="undo-toast__ring-fg" cx="18" cy="18" r="15.5" fill="none" stroke-width="2.5"
                stroke-dasharray="97.4" stroke-dashoffset="0" transform="rotate(-90 18 18)" />
      </svg>
      <span class="undo-toast__ring-num" data-role="count">${seconds}</span>
    </div>
    <div class="undo-toast__body">
      <div class="undo-toast__msg">${message}</div>
    </div>
    <button type="button" class="undo-toast__undo" data-role="undo" data-testid="undo-toast-btn">Desfazer</button>
    <button type="button" class="undo-toast__close" data-role="dismiss" aria-label="Fechar">×</button>
  `;
  stack.prepend(toast);

  const ring = toast.querySelector('.undo-toast__ring-fg');
  const num  = toast.querySelector('[data-role="count"]');
  const CIRC = 2 * Math.PI * 15.5; // 97.4

  const start = Date.now();
  const totalMs = seconds * 1000;
  let raf = 0;
  let done = false;
  let dismissed = false;

  const dismiss = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    toast.classList.add("undo-toast--leaving");
    setTimeout(() => toast.remove(), 220);
  };

  const tick = () => {
    if (done) return;
    const elapsed = Date.now() - start;
    const remain = Math.max(0, totalMs - elapsed);
    const remainSec = Math.ceil(remain / 1000);
    num.textContent = String(remainSec);
    const frac = remain / totalMs;
    ring.setAttribute("stroke-dashoffset", String(CIRC * (1 - frac)));
    if (remain <= 0) {
      dismiss();
      if (!dismissed && typeof onExpire === "function") onExpire();
      return;
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  toast.querySelector('[data-role="undo"]').addEventListener("click", async () => {
    if (done) return;
    dismissed = true;
    const btn = toast.querySelector('[data-role="undo"]');
    btn.disabled = true;
    btn.textContent = "…";
    try {
      await onUndo();
      dismiss();
    } catch (e) {
      // Undo failed (window expired server-side, permission, network) — show
      // error state briefly then dismiss.
      btn.textContent = "erro";
      toast.classList.add("undo-toast--error");
      setTimeout(dismiss, 1500);
    }
  });
  // Close button — global rule: "×" = "skip the countdown, apply the deletion
  // right now". Fires onExpire (the same callback the natural timeout runs)
  // and then dismisses the toast. If the caller has no onExpire (e.g. the
  // delete was already applied server-side and the toast only offers undo),
  // it's a plain dismiss with no side effect.
  toast.querySelector('[data-role="dismiss"]').addEventListener("click", async () => {
    if (done || dismissed) { dismiss(); return; }
    dismissed = true;
    cancelAnimationFrame(raf);
    try {
      if (typeof onExpire === "function") await onExpire();
    } finally {
      dismiss();
    }
  });

  return { dismiss };
}
