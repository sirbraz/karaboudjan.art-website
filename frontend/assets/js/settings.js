/*
 * settings.js — profile fields, list visibility, security actions.
 * Requires authenticated + verified user.
 */
import { auth, apiFetch, mountAuthNav, actionCodeSettings } from "./auth-lib.js";
import { proxied } from "./proxied.js";
import { subscribePush, unsubscribePush, getPushState, isPushSupported } from "./push-lib.js";
import { confirmDialog, alertDialog, promptDialog } from "./ui-modal.js";
import {
  sendEmailVerification,
  sendPasswordResetEmail,
  verifyBeforeUpdateEmail,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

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
  const newEmail = await promptDialog({
    title: "Trocar email",
    message: "Vamos enviar um link de confirmação para o novo endereço. Só depois de clicar nele a troca é efetivada.",
    placeholder: "novo@email.com",
    inputType: "email",
    confirmLabel: "Enviar link",
    validate: (v) => {
      if (!v || !v.trim()) return "Digite um email.";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())) return "Email inválido.";
      return null;
    },
  });
  if (!newEmail) return;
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

  // Open the shared crop modal so the user can frame their avatar. The
  // circular avatar is displayed inside a 1:1 slot everywhere on the site,
  // so we lock the aspect ratio and target 640x640 (retina-friendly).
  const { openCropModal } = await import("./crop-lib.js");
  photoStatus.textContent = "Ajuste o recorte…";
  let cropped;
  try {
    cropped = await openCropModal(file, {
      aspectRatio: 1,
      targetWidth:  640,
      targetHeight: 640,
      title: "Recorte sua foto de perfil",
      hint:  "Enquadre seu rosto no centro. O avatar aparece como círculo em todo o site.",
      confirmLabel: "Salvar foto",
    });
  } catch { cropped = file; }
  if (!cropped) {
    photoStatus.textContent = "";
    photoInput.value = "";
    return;
  }

  photoStatus.textContent = "Enviando…";
  photoChoose.disabled = true;
  try {
    // Cropper already delivers a normalised 640x640 JPEG blob — no need to
    // downscale again. Keep the downscale as a fallback if cropping was
    // skipped (e.g. CropperJS failed to load and we got the raw file back).
    let blob = cropped;
    if (!(cropped instanceof Blob) || cropped === file) {
      try { blob = await downscaleToBlob(file); } catch { blob = file; }
    }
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
  const ok = await confirmDialog({
    title: "Remover foto de perfil",
    message: "Sua foto atual será apagada. Você pode enviar outra a qualquer momento.",
    confirmLabel: "Remover",
    cancelLabel: "Cancelar",
    danger: true,
  });
  if (!ok) return;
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
  pushToggle.disabled = false;
  pushToggle.checked = state === "granted";
  if (state === "granted") {
    pushDesc.textContent = "Notificações push ativas.";
  } else if (state === "denied") {
    pushDesc.innerHTML = 'Bloqueado pelo navegador. Clique para tentar de novo — se persistir, libere pelo <strong>cadeado ao lado do endereço</strong>.';
  } else {
    pushDesc.textContent = "Clique para ativar. Vamos pedir permissão do navegador.";
  }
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
        if (r.reason === "denied") {
          await alertDialog({
            title: "Notificações bloqueadas",
            message: "Seu navegador está bloqueando notificações push. Para habilitar:\n\n• Chrome/Edge/Brave: clique no cadeado 🔒 ao lado do endereço → Notificações → Permitir.\n• Firefox: clique no cadeado 🔒 → Permissões → Notificações → remover 'Bloquear'.\n• Safari: Ajustes → Sites → Notificações → permita karaboudjan.art.\n\nDepois recarregue esta página e clique de novo.",
            confirmLabel: "Entendi",
          });
        } else {
          pushStatus.hidden = false;
          pushStatus.textContent = r.reason === "unsupported"
            ? "Seu navegador não suporta notificações push."
            : "Não foi possível ativar as notificações push.";
        }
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

// ---------------------------------------------------------------------------
// Minha atividade — streak + freezes + strikes + Modo Férias
// ---------------------------------------------------------------------------
async function loadActivity() {
  // Wait for Firebase auth so apiFetch attaches the Bearer token.
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (!auth.currentUser) return;
  try {
    const [sR, mR] = await Promise.all([
      apiFetch("/users/me/streak"),
      apiFetch("/users/me/strikes"),
    ]);
    if (sR.ok) {
      const s = await sR.json();
      const cur = Number(s.current || 0);
      const longest = Number(s.longest || 0);
      const curEl  = document.getElementById("activity-streak-current");
      const longEl = document.getElementById("activity-streak-longest");
      const frzEl  = document.getElementById("activity-freeze-state");
      curEl.textContent  = `${cur} ${cur === 1 ? "dia" : "dias"}`;
      longEl.textContent = `Recorde: ${longest} ${longest === 1 ? "dia" : "dias"}`;
      if (s.freeze_available) {
        frzEl.textContent = "1 disponível";
      } else if (s.next_freeze_at) {
        const nextDt = new Date(s.next_freeze_at);
        const now = new Date();
        const diffDays = Math.max(0, Math.ceil((nextDt - now) / 86400000));
        frzEl.textContent = diffDays > 0 ? `0 · recarrega em ${diffDays}d` : "Recarregando…";
      } else {
        frzEl.textContent = "1 disponível";
      }

      // Sync vacation-mode UI
      const vt = document.getElementById("vacation-toggle");
      const dateRow = document.getElementById("vacation-date-row");
      const dateInput = document.getElementById("vacation-until");
      const statusEl = document.getElementById("vacation-status");
      vt.checked = !!s.vacation_active;
      dateRow.hidden = !s.vacation_active;
      if (s.vacation_until) {
        try { dateInput.value = s.vacation_until.slice(0, 10); } catch { void 0; }
        statusEl.textContent = `Volta automaticamente em ${new Date(s.vacation_until).toLocaleDateString("pt-BR")}.`;
      } else {
        statusEl.textContent = s.vacation_active ? "Sem data limite — desligue manualmente quando voltar." : "";
      }
    }
    if (mR.ok) {
      const m = await mR.json();
      const count = Number(m.strikes_count || 0);
      const el = document.getElementById("activity-strikes-count");
      const hint = document.getElementById("activity-strikes-hint");
      el.textContent = count;
      if (m.banned) {
        hint.textContent = "⚠ Sua conta está banida. Ações limitadas.";
      } else if (m.suspended_until) {
        const untilTxt = new Date(m.suspended_until).toLocaleDateString("pt-BR");
        hint.textContent = `⚠ Conta suspensa até ${untilTxt}.`;
      } else if (count === 0) {
        hint.textContent = "Sem strikes recentes. Continue assim.";
      } else if (count === 1) {
        hint.textContent = "1 aviso. Ao 2º strike, sua conta é suspensa por 7 dias.";
      } else if (count === 2) {
        hint.textContent = "2 strikes. O próximo suspende sua conta por 30 dias.";
      } else {
        hint.textContent = `${count} strikes. Sua conta está em risco de banimento.`;
      }
    }
  } catch (e) {
    console.warn("activity load failed", e);
  }
}

async function wireVacation() {
  // Wait for auth so the PATCH request has the Bearer token too.
  await new Promise((r) => { const un = auth.onAuthStateChanged((u) => { un(); r(u); }); });
  if (!auth.currentUser) return;
  const toggle = document.getElementById("vacation-toggle");
  const dateRow = document.getElementById("vacation-date-row");
  const dateInput = document.getElementById("vacation-until");
  const saveBtn = document.getElementById("vacation-save-btn");
  const statusEl = document.getElementById("vacation-status");
  if (!toggle) return;

  toggle.addEventListener("change", async () => {
    const active = toggle.checked;
    toggle.disabled = true;
    try {
      const r = await apiFetch("/users/me/vacation", {
        method: "PATCH",
        body: JSON.stringify({ active, until: active ? (dateInput.value || null) : null }),
      });
      if (!r.ok) throw new Error(await r.text());
      const d = await r.json();
      dateRow.hidden = !active;
      if (active) {
        statusEl.textContent = d.vacation_until
          ? `Volta automaticamente em ${new Date(d.vacation_until).toLocaleDateString("pt-BR")}.`
          : "Sem data limite — desligue manualmente quando voltar.";
        say("Modo férias ativado. Sua ofensiva está pausada. 🌴");
      } else {
        dateInput.value = "";
        statusEl.textContent = "";
        say("Modo férias desligado. Sua ofensiva voltou a contar.");
      }
      // Repaint header pill on next navigation.
      try { sessionStorage.removeItem("kbr:streak_pinged"); } catch { void 0; }
    } catch (e) {
      toggle.checked = !active;
      say(`Não foi possível salvar: ${e.message}`, true);
    } finally { toggle.disabled = false; }
  });

  saveBtn.addEventListener("click", async () => {
    if (!toggle.checked) return;
    saveBtn.disabled = true;
    try {
      const r = await apiFetch("/users/me/vacation", {
        method: "PATCH",
        body: JSON.stringify({ active: true, until: dateInput.value || null }),
      });
      if (!r.ok) throw new Error(await r.text());
      const d = await r.json();
      statusEl.textContent = d.vacation_until
        ? `Volta automaticamente em ${new Date(d.vacation_until).toLocaleDateString("pt-BR")}.`
        : "Sem data limite — desligue manualmente quando voltar.";
      say("Data de retorno atualizada.");
    } catch (e) {
      say(`Não foi possível salvar: ${e.message}`, true);
    } finally { saveBtn.disabled = false; }
  });
}

// Fire after init() promises the profile is loaded (so apiFetch has token).
setTimeout(() => { loadActivity(); wireVacation(); }, 400);

// ---------------------------------------------------------------------------
// Danger Zone — deactivate & delete-with-7-day-grace flows
// ---------------------------------------------------------------------------
const deactivateBtn = document.getElementById("deactivate-btn");
const deleteBtn     = document.getElementById("delete-btn");

if (deactivateBtn) {
  deactivateBtn.addEventListener("click", async () => {
    const ok = await confirmDialog({
      title: "Desativar conta temporariamente?",
      message: "Seu perfil ficará invisível para todos e você deixará de aparecer em buscas ou feeds. Suas listas, comentários e coleções continuam salvos. Ao entrar novamente, sua conta é reativada automaticamente.",
      confirmLabel: "Desativar agora",
      cancelLabel: "Cancelar",
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await apiFetch("/me/deactivate", { method: "POST" });
      if (!r.ok) throw new Error(await r.text());
      await alertDialog({
        title: "Conta desativada",
        message: "Sua conta foi desativada. Você será deslogado agora. Ao entrar de novo, sua conta será reativada automaticamente.",
        confirmLabel: "Ok, sair",
      });
      const { signOut } = await import("./auth-lib.js");
      await signOut();
      window.location.href = "/pages/login.html";
    } catch (e) {
      await alertDialog({ title: "Não foi possível desativar", message: e.message || "Tente novamente em instantes." });
    }
  });
}

if (deleteBtn) {
  deleteBtn.addEventListener("click", () => openDeleteAccountFlow());
}

async function openDeleteAccountFlow() {
  // Step 1 — offer deactivation as a lighter alternative first.
  const offerDeactivate = await confirmDialog({
    title: "Antes de deletar…",
    message: "Que tal desativar temporariamente? Sua conta some da plataforma, mas você pode voltar quando quiser. Se ainda assim quiser deletar de vez, siga em frente.",
    confirmLabel: "Desativar em vez disso",
    cancelLabel: "Continuar para deletar",
  });
  if (offerDeactivate) {
    deactivateBtn.click();
    return;
  }
  await openDeletePhraseModal();
}

/** Step 2 — user must type "DELETAR MINHA CONTA" exactly. */
function openDeletePhraseModal() {
  return new Promise((resolve) => {
    const REQUIRED = "DELETAR MINHA CONTA";
    const modal = document.createElement("div");
    modal.className = "ui-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.dataset.testid = "delete-account-modal";
    modal.innerHTML = `
      <div class="ui-modal__backdrop" data-close></div>
      <div class="ui-modal__panel">
        <button type="button" class="ui-modal__close" data-close aria-label="Fechar">×</button>
        <h3 class="ui-modal__title">Deletar conta permanentemente</h3>
        <p class="ui-modal__message">
          Você tem <strong>7 dias corridos</strong> a partir da confirmação para reverter — enviaremos um link único para desfazer.
          Após esse período, sua conta é apagada de vez.<br/><br/>
          Para prosseguir, digite exatamente o texto abaixo:
        </p>
        <div class="ui-modal__confirm-phrase" data-testid="delete-phrase-required">${REQUIRED}</div>
        <input type="text" class="ui-modal__phrase-input" data-testid="delete-phrase-input"
               placeholder="Digite aqui…" autocomplete="off" spellcheck="false" />
        <div class="ui-modal__actions">
          <button type="button" class="ui-modal__btn" data-close data-testid="delete-cancel">Cancelar</button>
          <button type="button" class="ui-modal__btn ui-modal__btn--danger" data-testid="delete-confirm" disabled>Deletar conta</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    const input = modal.querySelector('[data-testid="delete-phrase-input"]');
    const confirmBtn = modal.querySelector('[data-testid="delete-confirm"]');
    input.focus();

    const close = (result) => {
      modal.remove();
      resolve(result);
    };
    modal.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", () => close(false)));
    input.addEventListener("input", () => {
      confirmBtn.disabled = input.value !== REQUIRED;
    });
    confirmBtn.addEventListener("click", async () => {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Processando…";
      try {
        const r = await apiFetch("/me/delete", { method: "POST" });
        if (!r.ok) throw new Error(await r.text());
        const { restore_url, grace_days } = await r.json();
        modal.remove();
        await alertDialog({
          title: "Conta em processo de exclusão",
          message: `Sua conta ficou invisível. Você tem ${grace_days} dias corridos para reverter clicando no link abaixo — salve-o em algum lugar seguro:\n\n${restore_url}\n\nEnviamos também um email (se configurado) para confirmar. Após esse prazo, a exclusão é definitiva.`,
          confirmLabel: "Copiar link e sair",
        });
        try { await navigator.clipboard.writeText(restore_url); } catch { /* ignore */ }
        const { signOut } = await import("./auth-lib.js");
        await signOut();
        window.location.href = "/pages/login.html";
        close(true);
      } catch (e) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = "Deletar conta";
        await alertDialog({ title: "Erro", message: e.message || "Tente novamente." });
      }
    });
  });
}
