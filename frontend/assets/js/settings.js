/*
 * settings.js — profile fields, list visibility, security actions.
 * Requires authenticated + verified user.
 */
import { auth, apiFetch, mountAuthNav, actionCodeSettings } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { subscribePush, unsubscribePush, getPushState, isPushSupported } from "./push-lib.js";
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
  document.getElementById("display-name").value = me.name || "";
  document.getElementById("bio").value = me.userbio || "";
  document.getElementById("email-current").value = me.email || auth.currentUser.email || "";

  updatePhotoPreview(me.image, me.name || me.username);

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
  const followersPrivate = document.getElementById("vis-followers-private");
  if (followersPrivate) followersPrivate.checked = !!me.followers_private;

  // Only wire the visibility toggles AFTER we have a valid session + profile
  // hydrated. Otherwise a rapid click before the ID token is ready sends a
  // PATCH without Authorization and gets 401.
  ["read","reading","dropped","want"].forEach((k) => {
    const box = document.getElementById(`vis-${k}`);
    box.disabled = false;
    box.addEventListener("change", () => updateVisibility(k, box.checked));
  });

  if (followersPrivate) {
    followersPrivate.disabled = false;
    followersPrivate.addEventListener("change", () => updateFollowersPrivate(followersPrivate.checked));
  }

  loading.hidden = true;
  app.hidden = false;
}

document.getElementById("save-profile-btn").addEventListener("click", async (e) => {
  e.preventDefault();
  const btn = e.currentTarget;
  btn.disabled = true; btn.textContent = "Salvando…";
  const name = document.getElementById("display-name").value.trim();
  const userbio = document.getElementById("bio").value.trim();
  try {
    const r = await apiFetch("/users/me", {
      method: "PATCH",
      body: JSON.stringify({ name, userbio }),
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

async function updateFollowersPrivate(value) {
  const box = document.getElementById("vis-followers-private");
  try {
    const r = await apiFetch("/users/me", {
      method: "PATCH",
      body: JSON.stringify({ followers_private: value }),
    });
    if (!r.ok) throw new Error(await r.text());
    say(value ? "Sua lista de seguidores está privada." : "Sua lista de seguidores está pública.");
  } catch (e) {
    say(`Não foi possível atualizar: ${e.message}`, true);
    if (box) box.checked = !value;
  }
}

["read","reading","dropped","want"].forEach((k) => {
  // Start disabled — init() will enable and wire the change handler after
  // the profile is loaded and Firebase ID token is ready.
  const box = document.getElementById(`vis-${k}`);
  if (box) box.disabled = true;
});
const _fp = document.getElementById("vis-followers-private");
if (_fp) _fp.disabled = true;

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

// ---------------------------------------------------------------------------
// Profile photo upload
// ---------------------------------------------------------------------------
const photoInput   = document.getElementById("photo-input");
const photoChoose  = document.getElementById("photo-choose-btn");
const photoRemove  = document.getElementById("photo-remove-btn");
const photoPreview = document.getElementById("photo-preview");
const photoStatus  = document.getElementById("photo-status");

function updatePhotoPreview(url, displayName) {
  const initial = (displayName || "?").trim().slice(0, 1).toUpperCase();
  if (url) {
    const src = url.startsWith("/api/") ? url : proxied(url, { w: 240, q: 82 });
    photoPreview.innerHTML = `<img src="${src}" alt="" data-testid="settings-photo-current" />`;
    photoRemove.hidden = false;
  } else {
    photoPreview.textContent = initial;
    photoRemove.hidden = true;
  }
}

async function downscaleToBlob(file, maxDim = 512, quality = 0.85) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(maxDim / bmp.width, maxDim / bmp.height, 1);
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bmp, 0, 0, w, h);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

photoChoose.addEventListener("click", () => photoInput.click());

photoInput.addEventListener("change", async () => {
  const file = photoInput.files && photoInput.files[0];
  if (!file) return;
  if (!file.type.startsWith("image/")) { say("Arquivo não é uma imagem.", true); return; }
  if (file.size > 8 * 1024 * 1024) { say("Imagem muito grande (máx 8 MB).", true); return; }

  photoStatus.textContent = "Enviando…";
  photoChoose.disabled = true;
  try {
    let blob;
    try { blob = await downscaleToBlob(file); } catch { blob = file; }
    const fd = new FormData();
    fd.append("file", blob, "avatar.jpg");
    const r = await apiFetch("/users/me/photo", { method: "POST", body: fd });
    if (!r.ok) throw new Error((await r.text()) || "upload_failed");
    const data = await r.json();
    updatePhotoPreview(data.image, document.getElementById("display-name").value || document.getElementById("username-readonly").value);
    photoStatus.textContent = "Foto atualizada ✓";
    say("Foto de perfil atualizada.");
  } catch (e) {
    photoStatus.textContent = "";
    say(`Erro ao enviar foto: ${e.message}`, true);
  } finally {
    photoChoose.disabled = false;
    photoInput.value = "";
  }
});

photoRemove.addEventListener("click", async () => {
  if (!confirm("Remover sua foto de perfil?")) return;
  photoStatus.textContent = "Removendo…";
  try {
    const r = await apiFetch("/users/me/photo", { method: "DELETE" });
    if (!r.ok) throw new Error(await r.text());
    updatePhotoPreview("", document.getElementById("display-name").value || document.getElementById("username-readonly").value);
    photoStatus.textContent = "Foto removida.";
  } catch (e) {
    photoStatus.textContent = "";
    say(`Erro ao remover: ${e.message}`, true);
  }
});

// ---------------------------------------------------------------------------
// Push notification toggle
// ---------------------------------------------------------------------------
const pushToggle = document.getElementById("push-toggle");
const pushDesc   = document.getElementById("push-desc");
const pushStatus = document.getElementById("push-status");

function refreshPushUI() {
  if (!isPushSupported()) {
    pushToggle.disabled = true;
    pushToggle.checked = false;
    pushDesc.textContent = "Não suportado neste navegador.";
    return;
  }
  const state = getPushState();
  if (state === "denied") {
    pushToggle.disabled = true;
    pushToggle.checked = false;
    pushDesc.textContent = "Permissão negada. Habilite nas configurações do navegador.";
    return;
  }
  pushToggle.disabled = false;
  pushToggle.checked = state === "granted";
  pushDesc.textContent = state === "granted"
    ? "Notificações push ativas."
    : "Clique para ativar. Vamos pedir permissão do navegador.";
}
refreshPushUI();

pushToggle.addEventListener("change", async () => {
  pushStatus.hidden = true;
  const want = pushToggle.checked;
  pushToggle.disabled = true;
  try {
    if (want) {
      const r = await subscribePush();
      if (!r.ok) {
        pushToggle.checked = false;
        pushStatus.hidden = false;
        pushStatus.textContent = r.reason === "denied"
          ? "Permissão negada pelo navegador."
          : "Não foi possível ativar as notificações push.";
      } else {
        pushStatus.hidden = false;
        pushStatus.textContent = "Notificações push ativadas ✓";
      }
    } else {
      await unsubscribePush();
      pushStatus.hidden = false;
      pushStatus.textContent = "Notificações push desativadas.";
    }
  } finally {
    pushToggle.disabled = false;
    refreshPushUI();
  }
});

init();
