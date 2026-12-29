/*
 * verify.js — landing for Firebase Auth email links.
 *
 * Firebase appends `?mode=<op>&oobCode=<code>&apiKey=...&lang=pt-BR` to our URL.
 * Modes we handle:
 *   - verifyEmail             (from sendEmailVerification)
 *   - resetPassword           (from sendPasswordResetEmail)
 *   - verifyAndChangeEmail    (from verifyBeforeUpdateEmail)
 *   - recoverEmail            (from sendEmailVerification when email change is reverted)
 */
import { auth, mountAuthNav } from "./auth-lib.js";
import {
  applyActionCode,
  checkActionCode,
  confirmPasswordReset,
  verifyPasswordResetCode,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

mountAuthNav();

const params = new URLSearchParams(window.location.search);
const mode = params.get("mode");
const oobCode = params.get("oobCode");

const title = document.getElementById("verify-title");
const subtitle = document.getElementById("verify-subtitle");
const err = document.getElementById("err");
const info = document.getElementById("info");
const resetForm = document.getElementById("reset-form");
const footer = document.getElementById("verify-footer");

function show(state) {
  title.textContent = state.title;
  subtitle.textContent = state.subtitle || "";
  if (state.error) {
    err.textContent = state.error;
    info.hidden = true;
  } else if (state.info) {
    info.hidden = false;
    info.textContent = state.info;
    err.textContent = "";
  }
  if (state.showReset) resetForm.hidden = false;
  if (state.showFooter) footer.hidden = false;
}

async function run() {
  if (!mode || !oobCode) {
    show({
      title: "Link inválido",
      subtitle: "O link parece incompleto ou já foi usado.",
      error: "Faltam parâmetros na URL.",
      showFooter: true,
    });
    return;
  }

  try {
    switch (mode) {
      case "verifyEmail": {
        await applyActionCode(auth, oobCode);
        // Force refresh so subsequent ID tokens carry email_verified: true.
        if (auth.currentUser) {
          try { await auth.currentUser.reload(); } catch { void 0; }
          try { await auth.currentUser.getIdToken(true); } catch { void 0; }
        }
        show({
          title: "Email verificado ✓",
          subtitle: "Sua conta está pronta.",
          info: "Tudo certo! Você já pode salvar livros, seguir leitores e usar todas as funcionalidades.",
          showFooter: true,
        });
        break;
      }
      case "verifyAndChangeEmail": {
        const inf = await checkActionCode(auth, oobCode);
        const newEmail = inf.data && inf.data.email;
        await applyActionCode(auth, oobCode);
        if (auth.currentUser) {
          try { await auth.currentUser.reload(); } catch { void 0; }
          try { await auth.currentUser.getIdToken(true); } catch { void 0; }
        }
        show({
          title: "Email atualizado ✓",
          subtitle: newEmail ? `Seu novo email é ${newEmail}.` : "",
          info: "Pronto! Da próxima vez que entrar, use o novo email.",
          showFooter: true,
        });
        break;
      }
      case "recoverEmail": {
        const inf = await checkActionCode(auth, oobCode);
        const restoredEmail = inf.data && inf.data.email;
        await applyActionCode(auth, oobCode);
        show({
          title: "Email restaurado",
          subtitle: restoredEmail ? `Sua conta voltou a usar ${restoredEmail}.` : "",
          info: "Você recuperou o email anterior. Considere trocar sua senha imediatamente.",
          showFooter: true,
        });
        break;
      }
      case "resetPassword": {
        const emailForPwReset = await verifyPasswordResetCode(auth, oobCode);
        show({
          title: "Nova senha",
          subtitle: `Escolha uma nova senha para ${emailForPwReset}.`,
          showReset: true,
        });
        break;
      }
      default:
        show({
          title: "Modo desconhecido",
          subtitle: `Não sabemos processar "${mode}".`,
          error: "Link não reconhecido.",
          showFooter: true,
        });
    }
  } catch (e) {
    const codeMap = {
      "auth/expired-action-code": "Este link expirou. Solicite um novo.",
      "auth/invalid-action-code": "Este link é inválido ou já foi usado.",
      "auth/user-disabled":       "Esta conta foi desativada.",
      "auth/user-not-found":      "Conta não encontrada.",
    };
    show({
      title: "Não foi possível verificar",
      subtitle: "Solicite um novo link e tente novamente.",
      error: codeMap[e.code] || e.message,
      showFooter: true,
    });
  }
}

resetForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  err.textContent = "";
  const p1 = document.getElementById("new-password").value;
  const p2 = document.getElementById("new-password-2").value;
  if (p1.length < 8) { err.textContent = "Mínimo 8 caracteres."; return; }
  if (p1 !== p2)      { err.textContent = "As senhas não conferem."; return; }
  const submit = resetForm.querySelector("[data-testid='verify-reset-submit']");
  submit.disabled = true;
  submit.textContent = "Salvando…";
  try {
    await confirmPasswordReset(auth, oobCode, p1);
    resetForm.hidden = true;
    show({
      title: "Senha atualizada ✓",
      subtitle: "Você já pode entrar com a nova senha.",
      info: "Faça login para continuar.",
      showFooter: true,
    });
  } catch (e) {
    err.textContent = e.code === "auth/weak-password"
      ? "Senha muito fraca. Tente algo mais complexo."
      : "Não foi possível salvar. O link pode ter expirado.";
    submit.disabled = false;
    submit.textContent = "Salvar nova senha";
  }
});

run();
