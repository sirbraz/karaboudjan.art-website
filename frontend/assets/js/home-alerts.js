/*
 * home-alerts.js — Post-login banners rendered on the Home page:
 *  - Email not verified (offers "Reenviar email de verificação" action)
 *  - (Future) 3-strike warning banner triggered by /api/me/warnings
 *
 * We render inline banners because the previous UX showed these on the
 * login/register screen, but the immediate redirect made them invisible.
 */
import { auth, apiFetch, actionCodeSettings } from "./auth-lib.js";
import { sendEmailVerification } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

const container = document.getElementById("home-alerts");
if (container) {
  auth.onAuthStateChanged(async (u) => {
    container.innerHTML = "";
    if (!u) return;

    // 1) Email verification banner — show whenever emailVerified is false.
    if (!u.emailVerified) {
      renderVerifyBanner(u);
    }

    // 2) Warnings (3-strike system placeholder — endpoint may not exist yet)
    try {
      const r = await apiFetch("/me/warnings");
      if (r.ok) {
        const { warnings } = await r.json();
        renderWarnings(warnings || []);
      }
    } catch { /* endpoint may not exist yet — silent */ }
  });
}

/** Render warnings with a compact 3-max view. If there are more, show a
 *  "Ver os outros N avisos" toggle that expands the full list. */
function renderWarnings(list) {
  if (!list.length) return;
  const MAX = 3;
  const first = list.slice(0, MAX);
  const rest  = list.slice(MAX);

  first.forEach(renderWarningBanner);
  if (rest.length === 0) return;

  const more = document.createElement("button");
  more.type = "button";
  more.className = "home-alerts__more";
  more.dataset.testid = "home-alerts-more";
  more.textContent = `Ver os outros ${rest.length} avisos`;
  more.addEventListener("click", () => {
    more.remove();
    rest.forEach(renderWarningBanner);
  });
  container.appendChild(more);
}

function renderVerifyBanner(user) {
  const wrap = document.createElement("div");
  wrap.className = "home-alert home-alert--warning";
  wrap.dataset.testid = "home-alert-verify";
  wrap.innerHTML = `
    <div class="home-alert__icon" aria-hidden="true">✉︎</div>
    <div class="home-alert__body">
      <div class="home-alert__title">Verifique seu email</div>
      <div class="home-alert__msg">
        Sua conta está criada, mas o email <strong>${user.email || ""}</strong> ainda não foi verificado.
        Algumas ações (comentar, salvar) exigem verificação.
      </div>
    </div>
    <div class="home-alert__actions">
      <button type="button" class="home-alert__btn" data-testid="home-alert-resend">Reenviar email</button>
      <button type="button" class="home-alert__close" data-testid="home-alert-close" aria-label="Fechar">×</button>
    </div>
  `;
  container.appendChild(wrap);

  wrap.querySelector('[data-testid="home-alert-resend"]').addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "Enviando…";
    try {
      await sendEmailVerification(user, actionCodeSettings);
      btn.textContent = "Enviado ✓";
    } catch {
      btn.textContent = "Erro. Tente de novo.";
      btn.disabled = false;
    }
  });
  wrap.querySelector('[data-testid="home-alert-close"]').addEventListener("click", () => wrap.remove());
  try { sessionStorage.removeItem("kar_verify_sent"); } catch { /* ignore */ }
}

function renderWarningBanner(w) {
  const wrap = document.createElement("div");
  wrap.className = "home-alert home-alert--danger";
  wrap.dataset.testid = `home-alert-warning-${w.id || 'x'}`;
  wrap.innerHTML = `
    <div class="home-alert__icon" aria-hidden="true">⚠</div>
    <div class="home-alert__body">
      <div class="home-alert__title">${escapeHtml(w.title || "Aviso da moderação")}</div>
      <div class="home-alert__msg">${escapeHtml(w.message || "")}</div>
    </div>
    <div class="home-alert__actions">
      <button type="button" class="home-alert__close" data-testid="home-alert-close-${w.id || 'x'}" aria-label="Fechar">×</button>
    </div>
  `;
  container.appendChild(wrap);
  wrap.querySelector(".home-alert__close").addEventListener("click", async () => {
    // Ack the warning server-side so it doesn't come back on next login
    try { await apiFetch(`/me/warnings/${encodeURIComponent(w.id)}/ack`, { method: "POST" }); }
    catch { /* silent */ }
    wrap.remove();
  });
}

function escapeHtml(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
