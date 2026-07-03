/*
 * login.js — Email/password sign-in flow.
 * If email is unverified we still let them in and warn them + offer to resend.
 */
import {
  auth,
  actionCodeSettings,
  mountAuthNav,
  onAuthReady,
} from "./auth-lib.js";
import {
  signInWithEmailAndPassword,
  sendEmailVerification,
} from "https://www.gstatic.com/firebasejs/9.6.1/firebase-auth.js";

mountAuthNav();

// If already signed in, bounce to home
onAuthReady((u) => {
  if (u) {
    // stay on page briefly so nav updates, but redirect if verified
    if (u.emailVerified && window.location.pathname.endsWith("login.html")) {
      window.location.replace("/");
    }
  }
});

const form = document.getElementById("login-form");
const err = document.getElementById("err");
const info = document.getElementById("info");
const submit = form.querySelector("[data-testid='login-submit']");

function friendlyError(code) {
  switch (code) {
    case "auth/invalid-email":       return "Email inválido.";
    case "auth/user-disabled":       return "Esta conta foi desativada.";
    case "auth/user-not-found":      return "Nenhuma conta encontrada com esse email.";
    case "auth/wrong-password":
    case "auth/invalid-credential":  return "Email ou senha incorretos.";
    case "auth/too-many-requests":   return "Muitas tentativas. Aguarde alguns minutos.";
    case "auth/network-request-failed": return "Falha de rede. Verifique sua conexão.";
    default:                         return "Não foi possível entrar. Tente novamente.";
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  err.textContent = "";
  info.hidden = true;
  info.textContent = "";
  submit.disabled = true;
  submit.textContent = "Entrando…";

  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;

  try {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    if (!cred.user.emailVerified) {
      try { await sendEmailVerification(cred.user, actionCodeSettings); } catch { void 0; }
      info.hidden = false;
      info.textContent = "Seu email ainda não foi verificado. Reenviamos o link — cheque sua caixa de entrada. Você já pode navegar, mas algumas ações exigem verificação.";
      submit.disabled = false;
      submit.textContent = "Entrar";
      setTimeout(() => { window.location.replace("/"); }, 2500);
      return;
    }
    window.location.replace("/");
  } catch (e) {
    err.textContent = friendlyError(e.code);
    submit.disabled = false;
    submit.textContent = "Entrar";
  }
});
