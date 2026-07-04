/*
 * office.js — Curator's workspace ("My Office").
 * Full publication + recommendation editor. Both persist to `curator_posts`
 * in Firestore via /api/posts/{publications,recommendations}.
 */
import { auth, apiFetch, mountAuthNav } from "./auth-lib.js";

mountAuthNav();

const shell     = document.getElementById("office-shell");
const loading   = document.getElementById("loading");
const denied    = document.getElementById("denied");
const areasInfo = document.getElementById("areas-info");

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries" };
let allowedAreas = [];

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
function fmtDate(iso) {
  try { return new Date(iso).toLocaleString("pt-BR", { day: "numeric", month: "short", year: "numeric" }); }
  catch { return ""; }
}

function areaOptionsHTML() {
  return allowedAreas
    .map((a) => `<option value="${a}">${AREA_LABEL[a] || a}</option>`)
    .join("");
}

function renderPane(kind) {
  const pane = document.querySelector(`.office-pane[data-pane="${kind === 'publication' ? 'publications' : 'recommendations'}"]`);
  if (!pane) return;
  const isPub = kind === "publication";
  pane.innerHTML = `
    <p class="section-desc" style="margin-bottom:14px">
      ${isPub
        ? "Escreva ensaios e resenhas. Só é possível publicar em áreas liberadas pelo admin."
        : "Suas recomendações aparecem no feed dos seus seguidores e no perfil público."}
    </p>

    ${allowedAreas.length ? `
      <form class="office-form" data-testid="office-form-${kind}">
        <div class="office-form__row">
          <label>Área</label>
          <select class="input" name="area" data-testid="office-area-${kind}">${areaOptionsHTML()}</select>
        </div>
        <div class="office-form__row">
          <label>Título</label>
          <input type="text" class="input" name="title" maxlength="140" placeholder="${isPub ? 'Um título forte' : 'Ex.: Ler Dom Casmurro em voz alta'}" required data-testid="office-title-${kind}" />
        </div>
        ${isPub ? `
          <div class="office-form__row">
            <label>Corpo (Markdown simples)</label>
            <textarea class="input" name="body" rows="10" maxlength="8000" placeholder="Escreva o texto completo aqui..." required data-testid="office-body-${kind}"></textarea>
          </div>
        ` : `
          <div class="office-form__row">
            <label>Blurb (por que recomendar?)</label>
            <textarea class="input" name="blurb" rows="4" maxlength="500" placeholder="Duas ou três frases é o ideal." required data-testid="office-blurb-${kind}"></textarea>
          </div>
          <div class="office-form__row">
            <label>ID do livro (opcional)</label>
            <input type="text" class="input" name="book_id" maxlength="64" placeholder="ID do doc na coleção books" data-testid="office-bookid-${kind}" />
          </div>
        `}
        <div class="office-form__actions">
          <span class="auth-error" data-testid="office-err-${kind}"></span>
          <button type="submit" class="settings-action-btn" data-testid="office-submit-${kind}">
            ${isPub ? "Publicar" : "Salvar recomendação"}
          </button>
        </div>
      </form>
    ` : `<div class="office-empty">Nenhuma área liberada. Peça a um administrador.</div>`}

    <h3 class="office-list-title">Suas ${isPub ? "publicações" : "recomendações"}</h3>
    <div class="office-list" data-list="${kind}" data-testid="office-list-${kind}">
      <div class="office-empty">Carregando…</div>
    </div>
  `;

  const form = pane.querySelector("form");
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = form.querySelector(`[data-testid="office-err-${kind}"]`);
      errEl.textContent = "";
      const fd = new FormData(form);
      const payload = { area: fd.get("area"), title: (fd.get("title") || "").trim() };
      if (isPub) { payload.body = (fd.get("body") || "").trim(); }
      else       { payload.blurb = (fd.get("blurb") || "").trim();
                   const bid = (fd.get("book_id") || "").trim();
                   if (bid) payload.book_id = bid; }
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true; btn.textContent = "Salvando…";
      try {
        const endpoint = isPub ? "/posts/publications" : "/posts/recommendations";
        const r = await apiFetch(endpoint, { method: "POST", body: JSON.stringify(payload) });
        if (!r.ok) { errEl.textContent = `Erro: ${(await r.text()) || r.status}`; return; }
        form.reset();
        await loadList(kind);
      } catch (e) {
        errEl.textContent = `Erro: ${e.message}`;
      } finally {
        btn.disabled = false; btn.textContent = isPub ? "Publicar" : "Salvar recomendação";
      }
    });
  }
  loadList(kind);
}

async function loadList(kind) {
  const box = document.querySelector(`.office-list[data-list="${kind}"]`);
  if (!box) return;
  try {
    const r = await apiFetch(`/posts/me?kind=${encodeURIComponent(kind)}&limit=50`);
    if (!r.ok) throw new Error("load_failed");
    const { results } = await r.json();
    if (!results.length) {
      box.innerHTML = `<div class="office-empty">Nada por aqui ainda.</div>`;
      return;
    }
    box.innerHTML = results.map((p) => `
      <article class="office-item" data-id="${p.id}">
        <div class="office-item__meta">
          <span class="office-item__area">${AREA_LABEL[p.area] || p.area}</span>
          <time>${fmtDate(p.created_at)}</time>
          <button class="office-item__delete" data-id="${p.id}" data-testid="office-delete-${p.id}" aria-label="Apagar">×</button>
        </div>
        <h4>${esc(p.title)}</h4>
        <p>${esc(p.blurb || p.body || "").slice(0, 260)}${(p.blurb || p.body || "").length > 260 ? "…" : ""}</p>
      </article>
    `).join("");
    box.querySelectorAll(".office-item__delete").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Apagar este item?")) return;
        const r = await apiFetch(`/posts/${btn.dataset.id}`, { method: "DELETE" });
        if (r.ok) loadList(kind);
      });
    });
  } catch {
    box.innerHTML = `<div class="office-empty">Não foi possível carregar.</div>`;
  }
}

async function init() {
  await new Promise((r) => {
    const un = auth.onAuthStateChanged((u) => { un(); r(u); });
  });
  if (!auth.currentUser) { window.location.replace("/pages/login.html"); return; }
  try { await auth.currentUser.reload(); } catch { void 0; }
  try { await auth.currentUser.getIdToken(true); } catch { void 0; }

  const r = await apiFetch("/users/me");
  if (!r.ok) { loading.hidden = true; denied.hidden = false; return; }
  const me = await r.json();
  if (!me.is_curator) { loading.hidden = true; denied.hidden = false; return; }

  allowedAreas = me.curator_areas || [];
  const areaLabels = allowedAreas.map((a) => AREA_LABEL[a] || a);
  areasInfo.textContent = areaLabels.length
    ? `Suas áreas liberadas: ${areaLabels.join(" · ")}.`
    : "Nenhuma área liberada ainda. Fale com um administrador.";

  loading.hidden = true;
  shell.hidden = false;

  renderPane("publication");
  renderPane("recommendation");

  const tabs = document.querySelectorAll(".office-tab");
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.tab;
      tabs.forEach((t) => t.classList.toggle("is-active", t === tab));
      document.querySelectorAll(".office-pane").forEach((pane) => {
        pane.hidden = pane.dataset.pane !== target;
      });
    });
  });
}

init();
