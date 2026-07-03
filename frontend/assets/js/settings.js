/*
 * settings.js — profile fields, list visibility, security actions.
 * Requires authenticated + verified user.
 */
import { auth, apiFetch, mountAuthNav, actionCodeSettings } from "./auth-lib.js";
import {
  sendEmailVerification,
  sendPasswordResetEmail,
  verifyBeforeUpdateEmail,
} from "https://www.gstatic.com/firebasejs/9.6.1/firebase-auth.js";

mountAuthNav();

const app = document.getElementById("app");
const loading = document.getElementById("loading");
const err = document.getElementById("err");
const info = document.getElementById("info");

function say(message, isError = false) {
  if (isError) {
    err.textContent = message;
    info.hidden = true;
  } else {
    info.hidden = false;
    info.textContent = message;
    err.textContent = "";
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function init() {
  // Wait for auth state
  await new Promise((resolve) => {
    const unsub = auth.onAuthStateChanged((u) => { unsub(); resolve(u); });
  });
  if (!auth.currentUser) {
    window.location.replace("/pages/login.html");
    return;
  }

  const r = await apiFetch("/users/me");
  if (!r.ok) {
    say("Não foi possível carregar seu perfil. Tente novamente.", true);
    loading.hidden = true;
    app.hidden = false;
    return;
  }
  const me = await r.json();

  if (me.needs_setup) {
    // Extremely rare (should have been done at signup). Push them to register flow.
    say("Sua conta ainda não tem nome de usuário. Faça logout e refaça o cadastro.", true);
  }

  document.getElementById("username-readonly").value = me.username || "";
  document.getElementById("display-name").value = me.display_name || "";
  document.getElementById("bio").value = me.bio || "";
  document.getElementById("email-current").value = me.email || auth.currentUser.email || "";

  const emailVerified = !!auth.currentUser.emailVerified;
  const hint = document.getElementById("email-verified-hint");
  hint.textContent = emailVerified ? "Email verificado ✓" : "Email ainda não verificado.";
  hint.className = emailVerified ? "field-hint field-hint--ok" : "field-hint field-hint--warn";
  if (!emailVerified) document.getElementById("resend-verify-btn").hidden = false;

  const vis = me.list_visibility || {};
  document.getElementById("vis-read").checked = !!vis.read;
  document.getElementById("vis-reading").checked = !!vis.reading;
  document.getElementById("vis-dropped").checked = !!vis.dropped;
  document.getElementById("vis-want").checked = !!vis.want;

  loading.hidden = true;
  app.hidden = false;
}

document.getElementById("save-profile-btn").addEventListener("click", async (e) => {
  e.preventDefault();
  const btn = e.currentTarget;
  btn.disabled = true; btn.textContent = "Salvando…";
  const display_name = document.getElementById("display-name").value.trim();
  const bio = document.getElementById("bio").value.trim();
  try {
    const r = await apiFetch("/users/me", {
      method: "PATCH",
      body: JSON.stringify({ display_name, bio }),
    });
    if (!r.ok) throw new Error(await r.text());
    say("Perfil atualizado ✓");
  } catch (e) {
    say(`Não foi possível salvar: ${e.message}`, true);
  } finally {
    btn.disabled = false; btn.textContent = "Salvar";
  }
});

async function updateVisibility(key, value) {
  try {
    const r = await apiFetch("/users/me", {
      method: "PATCH",
      body: JSON.stringify({ list_visibility: { [key]: value } }),
    });
    if (!r.ok) throw new Error(await r.text());
  } catch (e) {
    say(`Não foi possível atualizar a visibilidade: ${e.message}`, true);
    // rollback UI
    document.getElementById(`vis-${key}`).checked = !value;
  }
}

["read","reading","dropped","want"].forEach((k) => {
  const box = document.getElementById(`vis-${k}`);
  box.addEventListener("change", () => updateVisibility(k, box.checked));
});

document.getElementById("change-password-btn").addEventListener("click", async (e) => {
  e.preventDefault();
  const btn = e.currentTarget;
  btn.disabled = true; btn.textContent = "Enviando…";
  try {
    await sendPasswordResetEmail(auth, auth.currentUser.email, actionCodeSettings);
    say("Enviamos um link para trocar sua senha. Cheque sua caixa de entrada.");
  } catch (e) {
    say(`Erro ao enviar email: ${e.code || e.message}`, true);
  } finally {
    btn.disabled = false; btn.textContent = "Trocar senha";
  }
});

document.getElementById("change-email-btn").addEventListener("click", async (e) => {
  e.preventDefault();
  const newEmail = prompt("Digite o novo email:");
  if (!newEmail) return;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
    say("Email inválido.", true);
    return;
  }
  const btn = e.currentTarget;
  btn.disabled = true; btn.textContent = "Enviando…";
  try {
    // verifyBeforeUpdateEmail sends a confirmation link to the NEW email.
    // The email is only updated after the link is clicked (verify.html handles it).
    await verifyBeforeUpdateEmail(auth.currentUser, newEmail, actionCodeSettings);
    say(`Enviamos um link para ${newEmail}. Clique nele para confirmar a troca.`);
  } catch (e) {
    const codeMap = {
      "auth/requires-recent-login": "Por segurança, entre novamente antes de trocar o email.",
      "auth/invalid-email": "Email inválido.",
      "auth/email-already-in-use": "Este email já está em uso por outra conta.",
    };
    say(codeMap[e.code] || `Erro: ${e.code || e.message}`, true);
  } finally {
    btn.disabled = false; btn.textContent = "Trocar email";
  }
});

document.getElementById("resend-verify-btn").addEventListener("click", async (e) => {
  e.preventDefault();
  const btn = e.currentTarget;
  btn.disabled = true; btn.textContent = "Enviando…";
  try {
    await sendEmailVerification(auth.currentUser, actionCodeSettings);
    say("Link de verificação reenviado.");
  } catch (e) {
    say(`Erro ao enviar: ${e.code || e.message}`, true);
  } finally {
    btn.disabled = false; btn.textContent = "Reenviar verificação";
  }
});

init();
