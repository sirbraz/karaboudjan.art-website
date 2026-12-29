/*
 * forgot.js — email password reset via Firebase built-in email link.
 */
import { auth, actionCodeSettings, mountAuthNav } from "./auth-lib.js";
import { sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

mountAuthNav();

const form = document.getElementById("forgot-form");
const err = document.getElementById("err");
const info = document.getElementById("info");
const submit = form.querySelector("[data-testid='forgot-submit']");

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  err.textContent = "";
  info.hidden = true;
  const email = document.getElementById("email").value.trim();
  if (!email) { err.textContent = "Informe o email."; return; }

  submit.disabled = true;
  submit.textContent = "Enviando…";
  try {
    await sendPasswordResetEmail(auth, email, actionCodeSettings);
    info.hidden = false;
    info.textContent = `Se existir uma conta com esse email, um link foi enviado. Verifique sua caixa de entrada (e a pasta de spam).`;
    form.reset();
  } catch (e) {
    // For privacy, don't reveal whether the email exists.
    if (e.code === "auth/invalid-email") {
      err.textContent = "Email inválido.";
    } else if (e.code === "auth/too-many-requests") {
      err.textContent = "Muitas tentativas. Aguarde alguns minutos.";
    } else {
      // Keep the exact same generic message as the success path so the UI
      // never reveals whether an account exists for the submitted email.
      info.hidden = false;
      info.textContent = `Se existir uma conta com esse email, um link foi enviado. Verifique sua caixa de entrada (e a pasta de spam).`;
    }
  } finally {
    submit.disabled = false;
    submit.textContent = "Enviar link de recuperação";
  }
});
