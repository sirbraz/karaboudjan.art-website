/*
 * register.js
 *   1. Validate username (client-side + backend availability check with debounce).
 *   2. Create Firebase user with email/password.
 *   3. Send verification email (Firebase built-in) with our verify.html redirect.
 *   4. Call backend POST /api/auth/init-profile to reserve the username.
 *   5. Redirect to home with a "verify your email" banner via ?verify=sent.
 */
import {
  auth,
  actionCodeSettings,
  API,
  apiFetch,
  mountAuthNav,
  validateUsername,
} from "./auth-lib.js";
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

mountAuthNav();

const form = document.getElementById("register-form");
const err = document.getElementById("err");
const submit = form.querySelector("[data-testid='register-submit']");

const uInput = document.getElementById("username");
const uHint = document.getElementById("username-hint");

let checkTimer = null;
let lastCheckedUsername = "";
let usernameAvailable = null;

async function checkAvailability() {
  const raw = uInput.value.trim();
  const client = validateUsername(raw);
  if (!client.ok) {
    uHint.textContent = client.reason;
    uHint.className = "field-hint field-hint--err";
    usernameAvailable = false;
    return;
  }
  if (raw === lastCheckedUsername) return;
  lastCheckedUsername = raw;
  uHint.textContent = "Verificando disponibilidade…";
  uHint.className = "field-hint";
  try {
    const r = await fetch(`${API}/auth/username-available?u=${encodeURIComponent(raw)}`);
    const d = await r.json();
    if (raw !== uInput.value.trim()) return; // stale
    if (d.available) {
      uHint.textContent = `@${d.normalized} está disponível ✓`;
      uHint.className = "field-hint field-hint--ok";
      usernameAvailable = true;
    } else if (d.reason === "taken") {
      uHint.textContent = "Este nome de usuário já está em uso.";
      uHint.className = "field-hint field-hint--err";
      usernameAvailable = false;
    } else {
      uHint.textContent = "Nome de usuário inválido.";
      uHint.className = "field-hint field-hint--err";
      usernameAvailable = false;
    }
  } catch {
    uHint.textContent = "Erro ao verificar. Tente novamente.";
    uHint.className = "field-hint field-hint--warn";
    usernameAvailable = null;
  }
}

uInput.addEventListener("input", () => {
  clearTimeout(checkTimer);
  if (!uInput.value.trim()) {
    uHint.textContent = "3–20 letras, números, ponto (.) ou underline (_).";
    uHint.className = "field-hint";
    usernameAvailable = null;
    return;
  }
  checkTimer = setTimeout(checkAvailability, 350);
});

function friendlyError(code) {
  switch (code) {
    case "auth/email-already-in-use": return "Este email já está cadastrado. Faça login.";
    case "auth/invalid-email":        return "Email inválido.";
    case "auth/weak-password":        return "Senha muito fraca. Use pelo menos 8 caracteres.";
    case "auth/network-request-failed": return "Falha de rede. Verifique sua conexão.";
    default:                          return "Não foi possível criar a conta. Tente novamente.";
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  err.textContent = "";
  const username = uInput.value.trim();
  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;

  const v = validateUsername(username);
  if (!v.ok) {
    err.textContent = v.reason;
    return;
  }
  if (usernameAvailable === false) {
    err.textContent = "Escolha outro nome de usuário.";
    return;
  }
  if (password.length < 8) {
    err.textContent = "Senha deve ter pelo menos 8 caracteres.";
    return;
  }

  submit.disabled = true;
  submit.textContent = "Criando conta…";

  try {
    // Race check: verify availability at submit time
    const availR = await fetch(`${API}/auth/username-available?u=${encodeURIComponent(username)}`);
    const avail = await availR.json();
    if (!avail.available) {
      err.textContent = "Nome de usuário indisponível. Escolha outro.";
      submit.disabled = false;
      submit.textContent = "Criar conta";
      return;
    }

    const cred = await createUserWithEmailAndPassword(auth, email, password);

    // Set displayName so Firebase console + token show the username
    try { await updateProfile(cred.user, { displayName: username }); } catch { void 0; }

    // Send verification email
    try { await sendEmailVerification(cred.user, actionCodeSettings); } catch (e) {
      console.warn("sendEmailVerification failed:", e);
    }

    // Reserve username server-side (idempotent)
    const reserveR = await apiFetch("/auth/init-profile", {
      method: "POST",
      body: JSON.stringify({ username, display_name: username }),
    });
    if (!reserveR.ok) {
      // Rollback: delete the auth user since we couldn't reserve. Otherwise the
      // account exists but has no username.
      try { await cred.user.delete(); } catch { void 0; }
      const errText = await reserveR.text();
      err.textContent = errText.includes("taken")
        ? "Este nome de usuário foi pego enquanto você preenchia. Escolha outro."
        : "Erro ao reservar nome de usuário. Tente novamente.";
      submit.disabled = false;
      submit.textContent = "Criar conta";
      return;
    }

    window.location.replace("/?verify=sent");
  } catch (e) {
    err.textContent = friendlyError(e.code);
    submit.disabled = false;
    submit.textContent = "Criar conta";
  }
});
