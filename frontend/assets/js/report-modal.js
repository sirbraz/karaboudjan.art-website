/*
 * report-modal.js — Modal compartilhado de "Denunciar" (posts, comments, users).
 *
 * Uso:
 *   import { openReportModal } from "./report-modal.js";
 *   openReportModal({ target_kind: "user", target_id: "qa_bob", target_title: "@qa_bob" });
 *
 * Target ids:
 *   - post:    o id do post (POSTS_COL/{id})
 *   - comment: "<post_id>:<comment_id>"  (formato aceito por moderation.py)
 *   - user:    o username público (não o uid), para o snapshot ficar legível.
 *              Nota: o backend também aceita o uid diretamente — mas os
 *              consumidores tipicamente têm apenas o username. Passamos o
 *              username; se necessário no futuro migramos p/ uid.
 */
import { apiFetch } from "./auth-lib.js";

const REASONS = [
  ["spam",       "Spam ou repetição"],
  ["harassment", "Assédio / agressão pessoal"],
  ["hate",       "Discurso de ódio / preconceito"],
  ["porn",       "Conteúdo sexual explícito / nudez"],
  ["illegal",    "Ilegal (pirataria, ameaças, etc.)"],
  ["misinfo",    "Desinformação / fake news"],
  ["off_topic", "Fora do escopo da plataforma"],
  ["other",      "Outro motivo (explique abaixo)"],
];

const TITLE_BY_KIND = {
  post:    "Denunciar publicação",
  comment: "Denunciar comentário",
  user:    "Denunciar perfil",
};

function escapeHtml(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

export async function openReportModal({ target_kind, target_id, target_title }) {
  const title = TITLE_BY_KIND[target_kind] || "Denunciar";
  const overlay = document.createElement("div");
  overlay.className = "ui-modal report-modal";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.dataset.testid = "report-modal";
  overlay.innerHTML = `
    <div class="ui-modal__backdrop" data-close></div>
    <div class="ui-modal__panel report-modal__panel">
      <button type="button" class="ui-modal__close" data-close aria-label="Fechar">×</button>
      <h3 class="ui-modal__title">${title}</h3>
      <p class="ui-modal__desc">Selecione o motivo. Sua identidade não é revelada — apenas nossa moderação vê a denúncia.</p>
      ${target_title ? `<p class="report-modal__target">"${escapeHtml(target_title)}"</p>` : ""}
      <div class="report-modal__reasons" role="radiogroup">
        ${REASONS.map(([k, label], i) => `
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
        message: "Obrigado. Nossa equipe de moderação vai analisar em breve. Sua identidade não é revelada.",
      });
    } catch (e) {
      errEl.textContent = `Erro: ${e.message}`;
      errEl.hidden = false;
    }
  });
}
