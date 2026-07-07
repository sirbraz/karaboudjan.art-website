/*
 * settings-export.js — LGPD data-portability request page.
 * Kicks off /api/me/export, then polls /api/me/export/{job_id} until done
 * or failed, and surfaces status/error inline.
 */
import { auth, apiFetch, mountAuthNav } from "./auth-lib.js";
import { alertDialog } from "./ui-modal.js";
mountAuthNav();

const btn = document.getElementById("request-export-btn");
const statusEl = document.getElementById("export-status");

auth.onAuthStateChanged((u) => {
  if (!u) window.location.href = "/pages/login.html";
});

btn.addEventListener("click", async () => {
  btn.disabled = true;
  btn.textContent = "Preparando…";
  statusEl.hidden = false;
  statusEl.className = "export-status export-status--processing";
  statusEl.textContent = "Iniciando exportação — isso pode levar alguns segundos.";
  try {
    const r = await apiFetch("/me/export", { method: "POST" });
    if (r.status === 409) {
      statusEl.textContent = "Você já tem uma exportação em andamento. Volte aqui daqui a pouco.";
      btn.textContent = "Preparar exportação";
      btn.disabled = false;
      return;
    }
    if (!r.ok) throw new Error(await r.text());
    const { job_id } = await r.json();
    await pollJob(job_id);
  } catch (e) {
    statusEl.className = "export-status export-status--error";
    statusEl.textContent = `Não foi possível iniciar: ${e.message || "erro desconhecido"}`;
    btn.textContent = "Tentar de novo";
    btn.disabled = false;
  }
});

async function pollJob(job_id) {
  const MAX_ATTEMPTS = 40; // 40 * 3s = 2min
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    await new Promise((res) => setTimeout(res, 3000));
    const r = await apiFetch(`/me/export/${encodeURIComponent(job_id)}`);
    if (!r.ok) continue;
    const j = await r.json();
    if (j.status === "done") {
      statusEl.className = "export-status export-status--done";
      const sizeMb = j.size_bytes ? (j.size_bytes / 1_048_576).toFixed(2) : "?";
      statusEl.innerHTML = `
        <div class="export-status__title">Prontinho! Seu arquivo tem ${sizeMb} MB.</div>
        <div class="export-status__actions">
          <a class="settings-action-btn" href="${j.download_url}" data-testid="export-download-link" download>Baixar agora</a>
        </div>
        <div class="export-status__note">Também enviamos o link para o email cadastrado. Ele é válido por 48 horas.</div>
      `;
      btn.textContent = "Preparar nova exportação";
      btn.disabled = false;
      return;
    }
    if (j.status === "failed") {
      statusEl.className = "export-status export-status--error";
      statusEl.textContent = `Falhou: ${j.error || "erro desconhecido"}`;
      btn.textContent = "Tentar de novo";
      btn.disabled = false;
      return;
    }
    statusEl.textContent = "Processando… (isso pode levar alguns segundos)";
  }
  // Timeout — user can retry manually
  statusEl.className = "export-status export-status--error";
  statusEl.textContent = "A exportação está demorando mais que o esperado. Tente novamente daqui a pouco — a operação continua rodando em segundo plano.";
  btn.textContent = "Verificar novamente";
  btn.disabled = false;
}
