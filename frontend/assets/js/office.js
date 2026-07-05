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
            <label>Item (opcional) — busque o livro/filme/série</label>
            <div class="office-picker" data-testid="office-picker-${kind}">
              <input type="text" class="input office-picker__input" name="item_query"
                     placeholder="Digite o nome…" autocomplete="off"
                     data-testid="office-picker-input-${kind}" />
              <input type="hidden" name="book_id" data-testid="office-bookid-${kind}" />
              <div class="office-picker__selected" hidden data-testid="office-picker-selected-${kind}">
                <span data-role="label"></span>
                <button type="button" class="office-picker__clear" data-testid="office-picker-clear-${kind}" aria-label="Remover">×</button>
              </div>
              <p class="office-picker__disabled-msg" data-role="disabled-msg" hidden data-testid="office-picker-disabled-${kind}">
                Ainda não é possível vincular filmes/séries à recomendação — em breve.
              </p>
              <div class="office-picker__suggestions" data-role="suggestions"></div>
            </div>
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
    wireBookPicker(form);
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


// ---------------------------------------------------------------------------
// Book/film/series picker — searches the Firestore `books` collection with a
// prefix match on `name`. Curators pick an item by name instead of pasting
// raw IDs. Only used inside the recommendation form.
// ---------------------------------------------------------------------------
function wireBookPicker(form) {
  const picker = form.querySelector(".office-picker");
  if (!picker) return;
  const input = picker.querySelector(".office-picker__input");
  const hidden = picker.querySelector('input[name="book_id"]');
  const selected = picker.querySelector(".office-picker__selected");
  const label = selected.querySelector('[data-role="label"]');
  const clearBtn = selected.querySelector(".office-picker__clear");
  const suggBox = picker.querySelector('[data-role="suggestions"]');
  const disabledMsg = picker.querySelector('[data-role="disabled-msg"]');
  const areaSelect = form.querySelector('select[name="area"]');

  let debounce = null;

  function reset() {
    hidden.value = "";
    selected.hidden = true;
    input.hidden = false;
    input.value = "";
    suggBox.innerHTML = "";
  }
  clearBtn.addEventListener("click", reset);

  function applyAreaFilter() {
    const area = areaSelect ? areaSelect.value : "books";
    if (area === "books") {
      input.disabled = false;
      input.placeholder = "Digite o nome do livro…";
      if (disabledMsg) disabledMsg.hidden = true;
    } else {
      // Only `books` Firestore collection exists today; disable picker
      // for films/series until dedicated collections are seeded.
      reset();
      input.disabled = true;
      input.placeholder = "Vincular disponível apenas para Livros por enquanto.";
      if (disabledMsg) disabledMsg.hidden = false;
    }
  }
  if (areaSelect) areaSelect.addEventListener("change", applyAreaFilter);
  applyAreaFilter();

  input.addEventListener("input", () => {
    clearTimeout(debounce);
    const term = input.value.trim();
    if (!term || input.disabled) { suggBox.innerHTML = ""; return; }
    debounce = setTimeout(async () => {
      try {
        const { getFirestore, collection, query, where, orderBy, limit, getDocs } =
          await import("https://www.gstatic.com/firebasejs/9.6.1/firebase-firestore.js");
        const { app } = await import("./home-search.js");
        const db = getFirestore(app);
        const q = query(
          collection(db, "books"),
          where("name", ">=", term),
          where("name", "<=", term + "\uf8ff"),
          orderBy("name"),
          limit(8),
        );
        const snap = await getDocs(q);
        suggBox.innerHTML = "";
        if (snap.empty) {
          suggBox.innerHTML = `<div class="office-picker__empty">Nenhum item encontrado.</div>`;
          return;
        }
        snap.forEach((doc) => {
          const b = doc.data();
          const row = document.createElement("button");
          row.type = "button";
          row.className = "office-picker__row";
          row.dataset.testid = `office-picker-row-${doc.id}`;
          row.innerHTML = `<strong>${(b.name || 'Sem título').replace(/[<>&"']/g,(m)=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[m]))}</strong>${b.genre ? `<span>${b.genre}</span>` : ""}`;
          row.addEventListener("click", () => {
            hidden.value = doc.id;
            label.textContent = b.name || "Sem título";
            selected.hidden = false;
            input.hidden = true;
            suggBox.innerHTML = "";
          });
          suggBox.appendChild(row);
        });
      } catch (e) {
        console.warn("book picker search failed", e);
      }
    }, 250);
  });

  document.addEventListener("click", (e) => {
    if (!picker.contains(e.target)) suggBox.innerHTML = "";
  });
}
