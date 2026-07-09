/*
 * office.js — Curator's workspace ("My Office").
 * Full publication + recommendation editor. Both persist to `curator_posts`
 * in Firestore via /api/posts/{publications,recommendations}.
 */
import { auth, apiFetch, mountAuthNav, API } from "./auth-lib.js";
import { mountRichEditor, sanitizeHtml } from "./editor-lib.js";
import { confirmDialog, alertDialog } from "./ui-modal.js";

mountAuthNav();

const shell     = document.getElementById("office-shell");
const loading   = document.getElementById("loading");
const denied    = document.getElementById("denied");
const areasInfo = document.getElementById("areas-info");

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };
const OFFICE_PAGE_SIZE = 5;
let allowedAreas = [];
let officialAreas = new Set();
// Per-kind pagination + full list cache (loaded once, paginated client-side)
const paneState = {
  publication:    { items: [], page: 1, editor: null, coverUrl: "" },
  recommendation: { items: [], page: 1 },
};
// Colour palette used for cover placeholders (paired for gradients).
const PLACEHOLDER_PALETTE = [
  ["#24252A", "#8B2325"],
  ["#0f172a", "#0088A9"],
  ["#7c2d12", "#f59e0b"],
  ["#064e3b", "#10b981"],
  ["#4c1d95", "#8b5cf6"],
  ["#831843", "#ec4899"],
  ["#065f46", "#22d3ee"],
  ["#3f0663", "#c026d3"],
];
export function coverPaletteFor(seed) {
  const s = (seed || "").toString();
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return PLACEHOLDER_PALETTE[h % PLACEHOLDER_PALETTE.length];
}
export function coverStyleFor(post) {
  if (post.cover_image) {
    const src = post.cover_image.startsWith("/api/") ? `${API.replace(/\/api$/, '')}${post.cover_image}` : post.cover_image;
    return `background-image: url('${src.replace(/'/g, "\\'")}');`;
  }
  const [a, b] = coverPaletteFor(post.cover_seed || post.id || post.title || "");
  return `--ph-a:${a};--ph-b:${b};`;
}

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}
function fmtDate(iso) {
  try { return new Date(iso).toLocaleString("pt-BR", { day: "numeric", month: "short", year: "numeric" }); }
  catch { return ""; }
}
function fmtDateShort(iso) {
  try { return new Date(iso).toLocaleDateString("pt-BR"); }
  catch { return ""; }
}
function stripHtml(html) {
  const tmp = document.createElement("div");
  tmp.innerHTML = html || "";
  return tmp.textContent || "";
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
        ? "Escreva ensaios, resenhas e ensaios livres. Qualquer área está liberada; curadores oficiais podem marcar o post como Artigo Oficial."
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
        <div class="office-form__row office-official-row" data-role="official-row" data-testid="office-official-row-${kind}" hidden>
          <label class="office-official-toggle" data-testid="office-official-toggle-${kind}">
            <span class="office-official-toggle__body">
              <span class="office-official-toggle__title">
                <span class="office-official-toggle__icon" aria-hidden="true">◈</span>
                Marcar como Artigo Oficial
              </span>
              <span class="office-official-toggle__hint">
                Você é curador(a) oficial desta área. Marcar concede o selo dourado
                de <em>curadoria oficial</em>. Desmarcado, o post fica como artigo comum.
              </span>
            </span>
            <span class="office-official-switch">
              <input type="checkbox" name="is_official" data-role="official-input" data-testid="office-official-input-${kind}" />
              <span class="office-official-switch__slider" aria-hidden="true"></span>
            </span>
          </label>
        </div>
        ${isPub ? `
          <div class="office-form__row">
            <label>Capa do artigo (opcional)</label>
            <div class="cover-uploader" data-role="cover-uploader" data-testid="office-cover-${kind}">
              <div class="cover-uploader__preview cover-uploader__preview--empty" data-role="preview" style="--ph-a:#24252A;--ph-b:#8B2325;">
                Sem capa — placeholder colorido será mostrado
              </div>
              <div class="cover-uploader__body">
                <p>PNG ou JPG até 8 MB. Se não enviar, um placeholder colorido é gerado a partir do título.</p>
                <div class="cover-uploader__actions">
                  <label class="cover-uploader__btn" data-testid="office-cover-choose-${kind}">
                    Escolher imagem
                    <input type="file" accept="image/*" data-role="cover-file" data-testid="office-cover-input-${kind}" />
                  </label>
                  <button type="button" class="cover-uploader__btn cover-uploader__btn--secondary" data-role="cover-clear" data-testid="office-cover-clear-${kind}" hidden>Remover</button>
                </div>
                <input type="hidden" name="cover_image" data-role="cover-hidden" />
                <span class="auth-error" data-role="cover-err" data-testid="office-cover-err-${kind}"></span>
              </div>
            </div>
          </div>
          <div class="office-form__row">
            <label>Corpo</label>
            <div data-role="rich-mount" data-testid="office-editor-mount-${kind}"></div>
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
    <div class="office-list-toolbar" data-testid="office-list-toolbar-${kind}">
      <a href="my-publications.html${isPub ? "" : "?kind=recommendation"}"
         class="office-manage-link"
         data-testid="office-manage-${kind}">
         Gerenciar todas ↗
      </a>
    </div>
    <div class="office-list" data-list="${kind}" data-testid="office-list-${kind}">
      <div class="office-empty">Carregando…</div>
    </div>
    <nav class="office-pager" data-testid="office-pager-${kind}" aria-label="Paginação">
      <button class="office-pager__btn" data-role="prev" data-testid="office-prev-${kind}" disabled aria-label="Página anterior">←</button>
      <span class="office-pager__info" data-role="info" data-testid="office-pager-info-${kind}">1 / 1</span>
      <button class="office-pager__btn" data-role="next" data-testid="office-next-${kind}" disabled aria-label="Próxima página">→</button>
    </nav>
  `;

  const form = pane.querySelector("form");
  if (form) {
    // Official toggle visibility follows the selected area — appears only
    // if the caller is an official curator of that area.
    const officialRow = form.querySelector('[data-role="official-row"]');
    const officialInput = form.querySelector('[data-role="official-input"]');
    const areaSel = form.querySelector('select[name="area"]');
    const syncOfficialRow = () => {
      const area = areaSel ? areaSel.value : "";
      const ok = officialAreas.has(area);
      if (officialRow) officialRow.hidden = !ok;
      if (!ok && officialInput) officialInput.checked = false;
    };
    if (areaSel) areaSel.addEventListener("change", syncOfficialRow);
    syncOfficialRow();
    if (isPub) {
      wireCoverUploader(form, "publication");
      const mount = form.querySelector('[data-role="rich-mount"]');
      paneState.publication.editor = mountRichEditor(mount, {
        placeholder: "Escreva sua publicação — use a barra acima para formatar.",
        testid: "office-editor-body",
        draftKey: `karaboudjan:draft:publication:${auth.currentUser ? auth.currentUser.uid : "anon"}`,
      });
      // Attach the title + area + cover to the same draft entry so a
      // recovered draft brings the whole scaffolding back, not just body.
      const titleInput = form.querySelector('input[name="title"]');
      const areaSelect = form.querySelector('select[name="area"]');
      const coverInput = form.querySelector('input[name="cover_image"]');
      paneState.publication.editor.attachDraftInput(titleInput, "title");
      const restoredArea = paneState.publication.editor.attachDraftInput(areaSelect, "area");
      paneState.publication.editor.attachDraftInput(coverInput, "cover_image");
      // If the area was restored, re-sync the official-toggle visibility.
      if (restoredArea) syncOfficialRow();
    } else {
      wireBookPicker(form);
    }
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = form.querySelector(`[data-testid="office-err-${kind}"]`);
      errEl.textContent = "";
      const fd = new FormData(form);
      const payload = { area: fd.get("area"), title: (fd.get("title") || "").trim() };
      if (isPub) {
        const html = paneState.publication.editor.getHtml();
        if (paneState.publication.editor.isEmpty() || html.length < 20) {
          errEl.textContent = "O corpo do artigo está muito curto.";
          return;
        }
        payload.body = html;
        const cov = (fd.get("cover_image") || "").trim();
        if (cov) payload.cover_image = cov;
      } else {
        payload.blurb = (fd.get("blurb") || "").trim();
        const bid = (fd.get("book_id") || "").trim();
        if (bid) payload.book_id = bid;
      }
      // Official flag — only sent if the checkbox is BOTH visible (allowed
      // area) AND checked. Backend re-validates on receipt.
      const officialAllowed = officialAreas.has(payload.area);
      const officialChecked = !!(form.querySelector('[data-role="official-input"]') && form.querySelector('[data-role="official-input"]').checked);
      payload.is_official = officialAllowed && officialChecked;
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true; btn.textContent = "Salvando…";
      try {
        const endpoint = isPub ? "/posts/publications" : "/posts/recommendations";
        const r = await apiFetch(endpoint, { method: "POST", body: JSON.stringify(payload) });
        if (!r.ok) {
          // apiFetch already shows a friendly modal for suspended / banned /
          // email-not-verified 403s — don't duplicate the raw JSON below.
          if (r.status !== 403) {
            errEl.textContent = `Erro: ${(await r.text()) || r.status}`;
          }
          return;
        }
        form.reset();
        if (isPub) {
          paneState.publication.editor.setHtml("");
          paneState.publication.editor.clearDraft();
          resetCoverUploader(form);
        }
        await loadList(kind);
      } catch (e) {
        errEl.textContent = `Erro: ${e.message}`;
      } finally {
        btn.disabled = false; btn.textContent = isPub ? "Publicar" : "Salvar recomendação";
      }
    });
  }

  // Pager wiring
  pane.querySelector('[data-role="prev"]').addEventListener("click", () => {
    paneState[kind].page = Math.max(1, paneState[kind].page - 1);
    renderList(kind);
  });
  pane.querySelector('[data-role="next"]').addEventListener("click", () => {
    paneState[kind].page += 1;
    renderList(kind);
  });

  loadList(kind);
}

function wireCoverUploader(form, kind) {
  const wrapper = form.querySelector('[data-role="cover-uploader"]');
  if (!wrapper) return;
  const preview = wrapper.querySelector('[data-role="preview"]');
  const file    = wrapper.querySelector('[data-role="cover-file"]');
  const clear   = wrapper.querySelector('[data-role="cover-clear"]');
  const hidden  = wrapper.querySelector('[data-role="cover-hidden"]');
  const err     = wrapper.querySelector('[data-role="cover-err"]');

  file.addEventListener("change", async () => {
    err.textContent = "";
    const f = file.files && file.files[0];
    if (!f) return;
    if (!f.type.startsWith("image/")) { err.textContent = "Arquivo precisa ser uma imagem."; return; }
    if (f.size > 8 * 1024 * 1024)     { err.textContent = "Máximo 8 MB."; return; }
    // Open crop modal — user picks the 16:9 region before upload.
    try {
      const croppedBlob = await openCropModal(f);
      if (!croppedBlob) { file.value = ""; return; }
      if (!(croppedBlob instanceof Blob) || croppedBlob.size < 100) {
        err.textContent = "Falha ao gerar imagem recortada. Tente novamente.";
        return;
      }
      const fd = new FormData();
      fd.append("file", croppedBlob, "cover.jpg");
      err.textContent = "Enviando…";
      const r = await apiFetch("/posts/covers/upload", { method: "POST", body: fd });
      if (!r.ok) {
        let body = "";
        try { body = await r.text(); } catch { /* ignore */ }
        console.error("cover upload failed", { status: r.status, url: r.url, body });
        err.textContent = `Erro upload (${r.status}): ${body?.slice(0, 200) || "sem detalhes"}`;
        return;
      }
      const { cover_image } = await r.json();
      hidden.value = cover_image;
      const src = cover_image.startsWith("/api/") ? `${API.replace(/\/api$/, '')}${cover_image}` : cover_image;
      preview.style.backgroundImage = `url('${src}')`;
      preview.classList.remove("cover-uploader__preview--empty");
      preview.textContent = "";
      clear.hidden = false;
      err.textContent = "";
      paneState.publication.coverUrl = cover_image;
    } catch (e) {
      console.error("cover upload exception", e);
      err.textContent = `Erro: ${e.message}`;
    } finally {
      file.value = "";
    }
  });

  clear.addEventListener("click", () => resetCoverUploader(form));
}

function resetCoverUploader(form) {
  const wrapper = form.querySelector('[data-role="cover-uploader"]');
  if (!wrapper) return;
  const preview = wrapper.querySelector('[data-role="preview"]');
  const file    = wrapper.querySelector('[data-role="cover-file"]');
  const clear   = wrapper.querySelector('[data-role="cover-clear"]');
  const hidden  = wrapper.querySelector('[data-role="cover-hidden"]');
  preview.style.backgroundImage = "";
  preview.classList.add("cover-uploader__preview--empty");
  preview.textContent = "Sem capa — placeholder colorido será mostrado";
  file.value = "";
  hidden.value = "";
  clear.hidden = true;
  paneState.publication.coverUrl = "";
}

async function loadList(kind) {
  const pane = document.querySelector(`.office-pane[data-pane="${kind === 'publication' ? 'publications' : 'recommendations'}"]`);
  const box = pane.querySelector(`.office-list[data-list="${kind}"]`);
  if (!box) return;
  try {
    const r = await apiFetch(`/posts/me?kind=${encodeURIComponent(kind)}&limit=100`);
    if (!r.ok) throw new Error("load_failed");
    const { results } = await r.json();
    paneState[kind].items = results || [];
    paneState[kind].page = 1;
    renderList(kind);
  } catch {
    box.innerHTML = `<div class="office-empty">Não foi possível carregar.</div>`;
  }
}

function renderList(kind) {
  const pane = document.querySelector(`.office-pane[data-pane="${kind === 'publication' ? 'publications' : 'recommendations'}"]`);
  const box = pane.querySelector(`.office-list[data-list="${kind}"]`);
  const prev = pane.querySelector('[data-role="prev"]');
  const next = pane.querySelector('[data-role="next"]');
  const info = pane.querySelector('[data-role="info"]');
  const items = paneState[kind].items;
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / OFFICE_PAGE_SIZE));
  if (paneState[kind].page > totalPages) paneState[kind].page = totalPages;
  if (paneState[kind].page < 1) paneState[kind].page = 1;
  const start = (paneState[kind].page - 1) * OFFICE_PAGE_SIZE;
  const slice = items.slice(start, start + OFFICE_PAGE_SIZE);

  if (!slice.length) {
    box.innerHTML = `<div class="office-empty" data-testid="office-empty-${kind}">Nada por aqui ainda.</div>`;
  } else {
    box.innerHTML = slice.map((p) => renderOfficeCard(p, kind)).join("");
    wireOfficeCardActions(box, kind);
  }
  info.textContent = `${paneState[kind].page} / ${totalPages}`;
  prev.disabled = paneState[kind].page <= 1;
  next.disabled = paneState[kind].page >= totalPages;
}

function renderOfficeCard(p, kind) {
  const isPub = kind === "publication";
  const snippet = isPub
    ? stripHtml(p.body || "").slice(0, 220) + ((stripHtml(p.body || "").length > 220) ? "…" : "")
    : (p.blurb || "").slice(0, 220);
  const permalink = `post.html?id=${encodeURIComponent(p.id)}`;
  const archived = p.archived
    ? `<span class="office-item__archived-label" data-testid="office-archived-${p.id}">Arquivado</span>`
    : "";
  return `
    <article class="office-item ${p.archived ? 'is-archived' : ''}" data-id="${p.id}" data-testid="office-item-${p.id}">
      <a class="office-item__cover" href="${permalink}" style="${coverStyleFor(p)}" data-testid="office-item-cover-${p.id}"></a>
      <div class="office-item__body">
        <div class="office-item__meta">
          <span class="office-item__area">${AREA_LABEL[p.area] || p.area}</span>
          <time>${fmtDate(p.created_at)}</time>
          ${archived}
        </div>
        <a class="office-item__link" href="${permalink}" data-testid="office-item-link-${p.id}">
          <h4 class="office-item__title">${esc(p.title || "(sem título)")}</h4>
        </a>
        <p class="office-item__snippet">${esc(snippet)}</p>
        <div class="office-item__actions">
          ${isPub ? `<button class="office-item__btn" data-action="edit"    data-id="${p.id}" data-testid="office-edit-${p.id}">Editar</button>` : ""}
          ${isPub ? `<button class="office-item__btn" data-action="archive" data-id="${p.id}" data-testid="office-archive-${p.id}">${p.archived ? "Desarquivar" : "Arquivar"}</button>` : ""}
          <button class="office-item__btn office-item__btn--danger" data-action="delete" data-id="${p.id}" data-testid="office-delete-${p.id}">Apagar</button>
        </div>
      </div>
    </article>
  `;
}

function wireOfficeCardActions(box, kind) {
  box.querySelectorAll("button[data-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const action = btn.dataset.action;
      const id = btn.dataset.id;
      const item = paneState[kind].items.find((x) => x.id === id);
      if (!item) return;
      if (action === "delete") {
        const ok = await confirmDialog({
          title: "Apagar publicação",
          message: "Este conteúdo será removido permanentemente e não poderá ser recuperado.",
          confirmLabel: "Apagar",
          cancelLabel: "Cancelar",
          danger: true,
        });
        if (!ok) return;
        const r = await apiFetch(`/posts/${id}`, { method: "DELETE" });
        if (r.ok) { paneState[kind].items = paneState[kind].items.filter((x) => x.id !== id); renderList(kind); }
      } else if (action === "archive") {
        const r = await apiFetch(`/posts/${id}`, { method: "PATCH", body: JSON.stringify({ archived: !item.archived }) });
        if (r.ok) { const updated = await r.json(); Object.assign(item, updated); renderList(kind); }
      } else if (action === "edit") {
        openEditModal(item, kind);
      }
    });
  });
}

function openEditModal(item, kind) {
  document.querySelectorAll(".edit-modal").forEach((m) => m.remove());
  const modal = document.createElement("div");
  modal.className = "edit-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.dataset.testid = "edit-modal";
  modal.innerHTML = `
    <div class="edit-modal__backdrop" data-close></div>
    <div class="edit-modal__panel">
      <button type="button" class="edit-modal__close" data-close aria-label="Fechar">×</button>
      <h3>Editar publicação</h3>
      <div class="office-form__row">
        <label>Título</label>
        <input type="text" class="input" id="edit-title" value="${esc(item.title || "")}" data-testid="edit-title" />
      </div>
      <div class="office-form__row">
        <label>Área</label>
        <div class="collection-area-toggle" role="radiogroup">
          ${["books","films","series","people"].map((a) => `
            <label class="collection-area-toggle__opt">
              <input type="radio" name="edit-area" value="${a}" ${item.area === a ? "checked" : ""} data-testid="edit-area-${a}" />
              <span>${AREA_LABEL[a]}</span>
            </label>
          `).join("")}
        </div>
      </div>
      <div class="office-form__row office-official-row" data-role="edit-official-row" data-testid="edit-official-row" hidden>
        <label class="office-official-toggle" data-testid="edit-official-toggle">
          <span class="office-official-toggle__body">
            <span class="office-official-toggle__title">
              <span class="office-official-toggle__icon" aria-hidden="true">◈</span>
              Marcar como Artigo Oficial
            </span>
            <span class="office-official-toggle__hint">
              Como curador(a) oficial desta área, você pode conceder o selo dourado
              de <em>curadoria oficial</em>. Desmarcado, o post fica como artigo comum.
            </span>
          </span>
          <span class="office-official-switch">
            <input type="checkbox" id="edit-official" ${item.is_official ? "checked" : ""} data-testid="edit-official-input" />
            <span class="office-official-switch__slider" aria-hidden="true"></span>
          </span>
        </label>
      </div>
      <div class="office-form__row">
        <label>Corpo</label>
        <div id="edit-body-mount" data-testid="edit-body-mount"></div>
      </div>
      <div class="office-form__row">
        <label>Imagem de capa</label>
        <div class="edit-cover-block">
          ${item.cover_image ? `<img class="edit-cover-preview" id="edit-cover-preview" src="${esc(item.cover_image.startsWith('/api/') ? item.cover_image : item.cover_image)}" alt="capa atual" />` : `<div class="edit-cover-preview edit-cover-preview--empty" id="edit-cover-preview">Sem capa</div>`}
          <div class="edit-cover-actions">
            <label class="office-item__btn" style="cursor:pointer">
              📷 Trocar imagem
              <input type="file" accept="image/*" id="edit-cover-file" style="display:none" data-testid="edit-cover-file" />
            </label>
            <button type="button" class="office-item__btn" id="edit-cover-remove" data-testid="edit-cover-remove">Remover capa</button>
          </div>
          <input type="hidden" id="edit-cover" value="${esc(item.cover_image || "")}" data-testid="edit-cover" />
          <div class="edit-cover-hint" id="edit-cover-hint"></div>
        </div>
      </div>
      <span class="auth-error" id="edit-err"></span>
      <div class="edit-modal__actions">
        <button type="button" class="office-item__btn" data-close data-testid="edit-cancel">Cancelar</button>
        <button type="button" class="settings-action-btn" id="edit-save" data-testid="edit-save">Salvar alterações</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  const mount = modal.querySelector("#edit-body-mount");
  const editor = mountRichEditor(mount, {
    initialHtml: item.body || "",
    placeholder: "Escreva sua publicação…",
    testid: "edit-body-surface",
  });

  // Cover image upload — reuse the same /posts/covers/upload endpoint
  const coverFile = modal.querySelector("#edit-cover-file");
  const coverInput = modal.querySelector("#edit-cover");
  const coverPreview = modal.querySelector("#edit-cover-preview");
  const coverHint = modal.querySelector("#edit-cover-hint");
  coverFile.addEventListener("change", async () => {
    const file = coverFile.files && coverFile.files[0];
    if (!file) return;
    coverHint.textContent = "Enviando…";
    const fd = new FormData();
    fd.append("file", file);
    try {
      const r = await apiFetch("/posts/covers/upload", { method: "POST", body: fd });
      if (!r.ok) { coverHint.textContent = "Erro no upload."; return; }
      const data = await r.json();
      // Backend /posts/covers/upload returns { cover_image, path, ... }.
      const url = data.cover_image || data.url;
      if (!url) { coverHint.textContent = "Erro no upload."; return; }
      coverInput.value = url;
      // Update preview
      if (coverPreview.tagName === "IMG") coverPreview.src = url;
      else {
        const img = document.createElement("img");
        img.className = "edit-cover-preview";
        img.id = "edit-cover-preview";
        img.src = url;
        coverPreview.replaceWith(img);
      }
      coverHint.textContent = "Nova capa carregada. Clique em Salvar alterações para aplicar.";
    } catch { coverHint.textContent = "Erro no upload."; }
  });
  modal.querySelector("#edit-cover-remove").addEventListener("click", () => {
    coverInput.value = "";
    const empty = document.createElement("div");
    empty.className = "edit-cover-preview edit-cover-preview--empty";
    empty.id = "edit-cover-preview";
    empty.textContent = "Sem capa";
    const cur = modal.querySelector("#edit-cover-preview");
    if (cur) cur.replaceWith(empty);
    coverHint.textContent = "Capa removida.";
  });

  const close = () => modal.remove();
  modal.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
  document.addEventListener("keydown", function onEsc(e) {
    if (e.key === "Escape") { close(); document.removeEventListener("keydown", onEsc); }
  });

  // Official toggle visibility follows the currently selected area — mirrors
  // the same rules as the create form.
  const editOfficialRow   = modal.querySelector('[data-role="edit-official-row"]');
  const editOfficialInput = modal.querySelector('#edit-official');
  const syncEditOfficialVisibility = () => {
    const areaSel = modal.querySelector("input[name='edit-area']:checked");
    const area = areaSel ? areaSel.value : "";
    const ok = officialAreas.has(area);
    if (editOfficialRow) editOfficialRow.hidden = !ok;
    if (!ok && editOfficialInput) editOfficialInput.checked = false;
  };
  modal.querySelectorAll("input[name='edit-area']").forEach((radio) => {
    radio.addEventListener("change", syncEditOfficialVisibility);
  });
  syncEditOfficialVisibility();

  modal.querySelector("#edit-save").addEventListener("click", async () => {
    const err = modal.querySelector("#edit-err");
    err.textContent = "";
    const title = modal.querySelector("#edit-title").value.trim();
    const body = editor.getHtml();
    const cover = coverInput.value.trim();
    const newArea = modal.querySelector("input[name='edit-area']:checked")?.value;
    const payload = {};
    if (title !== item.title)   payload.title = title;
    if (sanitizeHtml(body) !== sanitizeHtml(item.body || "")) payload.body  = body;
    if (cover !== (item.cover_image || "")) payload.cover_image = cover;
    if (newArea && newArea !== item.area) {
      const ok = await confirmDialog({
        title: "Trocar a área da publicação?",
        message: `Vai mudar de "${AREA_LABEL[item.area] || item.area}" para "${AREA_LABEL[newArea]}". Isso pode alterar onde a publicação aparece nas listagens.`,
        confirmLabel: "Trocar área",
        cancelLabel: "Cancelar",
        danger: true,
      });
      if (!ok) return;
      payload.area = newArea;
    }
    // Official flag — only include when the toggle is visible (allowed area
    // for the caller) and the value actually changed. Backend re-validates.
    const officialVisible = editOfficialRow && !editOfficialRow.hidden;
    if (officialVisible) {
      const nextOfficial = !!(editOfficialInput && editOfficialInput.checked);
      if (nextOfficial !== !!item.is_official) payload.is_official = nextOfficial;
    } else if (item.is_official) {
      payload.is_official = false;
    }
    if (!Object.keys(payload).length) { close(); return; }
    const r = await apiFetch(`/posts/${item.id}`, { method: "PATCH", body: JSON.stringify(payload) });
    if (!r.ok) { err.textContent = `Erro: ${await r.text() || r.status}`; return; }
    const updated = await r.json();
    Object.assign(item, updated);
    close();
    renderList(kind);
  });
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
  // My Office is now open to ALL logged-in users — everyone can post in any
  // area. The distinction of an "Artigo Oficial" is a per-post toggle,
  // rendered only when the selected area matches the caller's `curator_areas`.
  allowedAreas = ["books", "films", "series", "people"];
  officialAreas = new Set(Array.isArray(me.curator_areas) ? me.curator_areas : []);
  if (me.is_admin) {
    // Admins are curators of every area for the purposes of the toggle.
    ["books", "films", "series", "people"].forEach((a) => officialAreas.add(a));
  }
  const officialLabels = [...officialAreas].map((a) => AREA_LABEL[a] || a);
  areasInfo.textContent = officialLabels.length
    ? `◈ Curadoria oficial liberada em: ${officialLabels.join(" · ")}. Nos demais posts, seu artigo é comum.`
    : "Publique em qualquer área. Curadoria oficial é liberada por um admin.";

  // Verification banner — proactively warns users whose email is not yet
  // confirmed. The backend already blocks the underlying POSTs, but this
  // banner surfaces the reason before the user wastes typing effort.
  if (me.email_verified === false) {
    const banner = document.createElement("div");
    banner.className = "office-verify-banner";
    banner.dataset.testid = "office-verify-banner";
    banner.innerHTML = `
      <span class="office-verify-banner__icon" aria-hidden="true">✉</span>
      <span class="office-verify-banner__body">
        <strong>Verifique seu email para publicar.</strong>
        Enviamos um link de confirmação para
        <span class="office-verify-banner__email">${(me.email || "seu email").replace(/[<>&"']/g,(m)=>({"<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;"}[m]))}</span>.
      </span>
      <a href="/pages/settings.html#email-verification" class="office-verify-banner__cta" data-testid="office-verify-cta">
        Reenviar link
      </a>
    `;
    areasInfo.insertAdjacentElement("afterend", banner);
  }

  loading.hidden = true;
  shell.hidden = false;

  // Show the Fiscalização tab for admins
  if (me.is_admin) {
    const fiscTab = document.querySelector('.office-tab--admin');
    if (fiscTab) fiscTab.hidden = false;
  }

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
      if (target === "fiscalization") loadFiscalization();
    });
  });
}

// ---------------------------------------------------------------------------
// Admin fiscalization tab — lists ALL curator posts with status badges and
// countdown to hard-delete when applicable.
// ---------------------------------------------------------------------------
let currentFiscFilter = "all";
let currentFiscCurator = "";  // "" = all curators
let currentFiscAuthorType = "curators";  // "curators" | "users" | "all"
let fiscPosts = [];
let fiscCountdownTimer = null;
// Fiscalização — paginação + modo seleção
const FISC_PAGE_SIZE = 20;
let fiscPage = 1;
let fiscSelectionMode = false;
const fiscSelected = new Set();
// Última linha clicada — usada para shift+click range-select.
let fiscLastSelectedId = null;
// Snapshot da lista visível atual (pós-filtros + pós-paginação) para o
// range-select saber qual é a ordem "de cima pra baixo" na tela.
let fiscVisibleOrder = [];

async function loadFiscalization() {
  const listEl = document.getElementById("fisc-list");
  if (!listEl) return;
  listEl.innerHTML = `<div class="fisc-loading">Carregando…</div>`;
  const qs = new URLSearchParams();
  if (currentFiscFilter !== "all") qs.set("state", currentFiscFilter);
  // author_type é sempre enviado para clareza no request (mesmo que
  // "curators" seja o default no backend por compatibilidade).
  qs.set("author_type", currentFiscAuthorType);
  const stateParam = qs.toString() ? `?${qs.toString()}` : "";
  try {
    const r = await apiFetch(`/admin/posts/all${stateParam}`);
    if (!r.ok) throw new Error("fail");
    fiscPosts = (await r.json()).results || [];
    populateCuratorFilter();
    fiscPage = 1;
    fiscSelected.clear();
    renderFiscList();
    if (fiscCountdownTimer) clearInterval(fiscCountdownTimer);
    fiscCountdownTimer = setInterval(updateFiscCountdowns, 1000);
  } catch {
    listEl.innerHTML = `<div class="fisc-loading">Erro ao carregar.</div>`;
  }
}

function populateCuratorFilter() {
  const sel = document.getElementById("fisc-curator-select");
  if (!sel) return;
  // Build sorted, unique list of curators from the current fisc payload
  const map = new Map(); // username -> displayName
  for (const p of fiscPosts) {
    const u = (p.author_username || "").trim();
    if (!u) continue;
    if (!map.has(u)) map.set(u, p.author_name || u);
  }
  const options = [...map.entries()].sort((a, b) =>
    a[1].localeCompare(b[1], "pt-BR", { sensitivity: "base" })
  );
  const prev = currentFiscCurator;
  sel.innerHTML =
    `<option value="">Todos</option>` +
    options.map(([u, name]) =>
      `<option value="${escapeHtml(u)}">${escapeHtml(name)} (@${escapeHtml(u)})</option>`
    ).join("");
  // Preserve current selection if it still exists in the list
  if (prev && map.has(prev)) sel.value = prev;
  else if (prev) currentFiscCurator = "";
}

function fmtGrace(deletedAt) {
  // Return { label, cls } for the countdown pill
  try {
    const deleted = new Date(deletedAt).getTime();
    const expiresAt = deleted + 7 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const remaining = expiresAt - now;
    if (remaining <= 0) return { label: "Expirado — pronto para purga", cls: "is-expired" };
    const seconds = Math.floor(remaining / 1000);
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    let label;
    if (days > 0) label = `Deleta-se em ${days} ${days === 1 ? "dia" : "dias"}`;
    else if (hours > 0) label = `Deleta-se em ${hours}h ${minutes}min`;
    else if (minutes > 0) label = `Deleta-se em ${minutes}min ${secs}s`;
    else label = `Deleta-se em ${secs}s`;
    const cls = days === 0 && hours < 2 ? "is-urgent" : "";
    return { label, cls };
  } catch { return { label: "?", cls: "" }; }
}

function updateFiscCountdowns() {
  document.querySelectorAll("[data-grace-until]").forEach((el) => {
    const iso = el.dataset.graceUntil;
    const { label, cls } = fmtGrace(iso);
    el.textContent = label;
    el.classList.remove("is-urgent", "is-expired");
    if (cls) el.classList.add(cls);
  });
}

function renderFiscList() {
  const listEl = document.getElementById("fisc-list");
  const pagWrap = document.getElementById("fisc-pagination");
  const visible = currentFiscCurator
    ? fiscPosts.filter((p) => (p.author_username || "") === currentFiscCurator)
    : fiscPosts;

  if (!visible.length) {
    const msg = currentFiscCurator
      ? `Nenhum post de @${currentFiscCurator} nesta categoria.`
      : "Nenhum post nesta categoria.";
    listEl.innerHTML = `<div class="fisc-loading" data-testid="fisc-empty">${escapeHtml(msg)}</div>`;
    if (pagWrap) pagWrap.hidden = true;
    updateBulkBar();
    return;
  }

  // Pagination — 20 per page, controls at the bottom
  const totalPages = Math.max(1, Math.ceil(visible.length / FISC_PAGE_SIZE));
  if (fiscPage > totalPages) fiscPage = totalPages;
  if (fiscPage < 1) fiscPage = 1;
  const start = (fiscPage - 1) * FISC_PAGE_SIZE;
  const slice = visible.slice(start, start + FISC_PAGE_SIZE);

  listEl.innerHTML = slice.map((p) => {
    let statusPill, actions;
    if (p.pending_delete_at) {
      const { label, cls } = fmtGrace(p.pending_delete_at);
      statusPill = `<span class="fisc-status fisc-status--trash ${cls}" data-grace-until="${p.pending_delete_at}" data-testid="fisc-status-${p.id}">🗑 ${label}</span>`;
      actions = `
        <button class="fisc-btn fisc-btn--restore" data-post="${p.id}" data-action="restore" data-testid="fisc-restore-${p.id}">↺ Restaurar</button>
        <button class="fisc-btn fisc-btn--purge" data-post="${p.id}" data-action="purge" data-testid="fisc-purge-${p.id}">⚡ Purgar agora</button>`;
    } else if (p.archived) {
      statusPill = `<button type="button" class="fisc-status fisc-status--archived fisc-status--action" data-post="${p.id}" data-action="unarchive" data-testid="fisc-status-${p.id}" title="Clique para desarquivar" aria-label="Arquivado — clique para desarquivar">
        <span class="fisc-status__default">📦 Arquivado</span>
        <span class="fisc-status__hover">↺ Desarquivar</span>
      </button>`;
      actions = `<a class="fisc-btn" href="post.html?id=${encodeURIComponent(p.id)}" data-testid="fisc-open-${p.id}">Abrir</a>`;
    } else {
      statusPill = `<span class="fisc-status fisc-status--published" data-testid="fisc-status-${p.id}">✅ Publicado</span>`;
      actions = `<a class="fisc-btn" href="post.html?id=${encodeURIComponent(p.id)}" data-testid="fisc-open-${p.id}">Abrir</a>`;
    }
    const checkbox = `<label class="fisc-item__check" data-role="fisc-check-label">
           <input type="checkbox" data-role="fisc-row-check" data-post="${p.id}"
                  ${fiscSelected.has(p.id) ? 'checked' : ''}
                  data-testid="fisc-row-check-${p.id}" />
         </label>`;
    return `
      <article class="fisc-item fisc-item--selectable ${fiscSelected.has(p.id) ? 'is-selected' : ''}" data-testid="fisc-item-${p.id}" data-post="${p.id}">
        ${checkbox}
        <div class="fisc-item__meta">
          <strong class="fisc-item__title">${escapeHtml(p.title || "(sem título)")}</strong>
          <span class="fisc-item__sub">@${escapeHtml(p.author_username || "")} · ${AREA_LABEL[p.area] || p.area}</span>
        </div>
        ${statusPill}
        <div class="fisc-item__actions">${actions}</div>
      </article>`;
  }).join("");

  // Persist the exact order the user sees now so shift+click range-select
  // can figure out "everyone between A and B".
  fiscVisibleOrder = slice.map((p) => p.id);

  // Pagination
  if (pagWrap) {
    pagWrap.hidden = totalPages <= 1;
    const info = pagWrap.querySelector('[data-role="fisc-info"]');
    if (info) info.textContent = `${fiscPage} / ${totalPages}  ·  ${visible.length} posts`;
    pagWrap.querySelector('[data-role="fisc-prev"]').disabled = fiscPage <= 1;
    pagWrap.querySelector('[data-role="fisc-next"]').disabled = fiscPage >= totalPages;
  }

  // Wire restore/purge buttons
  listEl.querySelectorAll(".fisc-btn[data-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.post;
      const action = btn.dataset.action;
      if (action === "purge") {
        const ok = await confirmDialog({
          title: "Purgar permanentemente?",
          message: "Este post será apagado do banco AGORA e não poderá ser recuperado. Deseja continuar?",
          confirmLabel: "Purgar agora",
          cancelLabel: "Cancelar",
          danger: true,
        });
        if (!ok) return;
      }
      btn.disabled = true;
      try {
        const r = await apiFetch(`/admin/posts/${encodeURIComponent(pid)}/${action}`, { method: "POST" });
        if (r.ok) loadFiscalization();
        else btn.disabled = false;
      } catch { btn.disabled = false; }
    });
  });

  // Wire "Desarquivar" swap button on archived rows
  listEl.querySelectorAll('.fisc-status[data-action="unarchive"]').forEach((btn) => {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.post;
      btn.disabled = true;
      btn.classList.add("is-working");
      try {
        const r = await apiFetch(`/posts/${encodeURIComponent(pid)}`, {
          method: "PATCH",
          body: JSON.stringify({ archived: false }),
        });
        if (r.ok) loadFiscalization();
        else { btn.disabled = false; btn.classList.remove("is-working"); }
      } catch { btn.disabled = false; btn.classList.remove("is-working"); }
    });
  });

  // Selection wiring — three interaction modes on each fisc-item:
  //   1. Click no checkbox (ou no label) → toggle simples
  //   2. Click no card (fora dos botões de ação) → toggle simples
  //   3. Shift+click no card ou checkbox → range-select entre o último
  //      item clicado e o atual (padrão "gerente de arquivos").
  // Qualquer interação entra automaticamente em selection mode — não é
  // preciso mais clicar em "◻ Selecionar" antes.
  const applySelection = (pid, shouldSelect) => {
    if (shouldSelect) fiscSelected.add(pid);
    else fiscSelected.delete(pid);
  };
  const handleSelectionClick = (pid, shiftKey) => {
    // Range-select: aplica o mesmo estado do ancoragem ao intervalo inteiro.
    if (shiftKey && fiscLastSelectedId && fiscLastSelectedId !== pid) {
      const from = fiscVisibleOrder.indexOf(fiscLastSelectedId);
      const to   = fiscVisibleOrder.indexOf(pid);
      if (from >= 0 && to >= 0) {
        const [lo, hi] = from < to ? [from, to] : [to, from];
        const wantOn = fiscSelected.has(fiscLastSelectedId);
        for (let i = lo; i <= hi; i++) applySelection(fiscVisibleOrder[i], wantOn);
        fiscLastSelectedId = pid;
        // Ensure selection mode is on so the toolbar renders
        fiscSelectionMode = true;
        renderFiscList();
        return;
      }
    }
    // Toggle simples.
    if (fiscSelected.has(pid)) fiscSelected.delete(pid);
    else fiscSelected.add(pid);
    fiscLastSelectedId = pid;
    fiscSelectionMode = true;
    renderFiscList();
  };

  listEl.querySelectorAll('[data-role="fisc-row-check"]').forEach((cb) => {
    // Handle click (not change) so we can read shiftKey. preventDefault
    // stops the native toggle — we'll set `checked` ourselves via re-render.
    cb.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      handleSelectionClick(cb.dataset.post, e.shiftKey);
    });
  });

  listEl.querySelectorAll(".fisc-item").forEach((row) => {
    row.addEventListener("click", (e) => {
      // Ignore clicks on interactive children — action buttons, status
      // toggles, links, and the checkbox label handle themselves.
      if (e.target.closest('a, button, input, [data-role="fisc-check-label"]')) return;
      handleSelectionClick(row.dataset.post, e.shiftKey);
    });
  });

  updateBulkBar();
}

function updateBulkBar() {
  const bar = document.getElementById("fisc-bulk-bar");
  if (!bar) return;
  // Floating action bar now lives as a SIBLING of `#fisc-bulk-bar` (moved
  // out of the toolbar so it can be `position: fixed` at the bottom of the
  // viewport). Look it up at document scope.
  const actions = document.querySelector('[data-role="fisc-bulk-actions"]');
  const toggleLabel = bar.querySelector("[data-toggle-label]");
  const count = document.querySelector('[data-testid="fisc-bulk-count"]');
  // Toolbar visible whenever selection mode is on OR at least one item is
  // selected — the new UX auto-enables selection mode on the first click.
  const active = fiscSelectionMode || fiscSelected.size > 0;
  if (actions) actions.hidden = !active;
  if (toggleLabel) toggleLabel.textContent = active ? "✕ Sair da seleção" : "◻ Selecionar";
  if (count) {
    const n = fiscSelected.size;
    count.textContent = n === 1 ? "1 selecionado" : `${n} selecionados`;
  }
  // Auto-close the "Ações" dropdown when the bar hides (avoids the menu
  // hanging in mid-air when the user cancels selection).
  if (!active) {
    const panel = document.querySelector('[data-role="fisc-actions-panel"]');
    if (panel) panel.hidden = true;
  }
}

// Dropdown "Ações ▾" — toggles the menu above the action bar. Follows the
// same interaction pattern as the Estante's "Mover para…" dropdown.
document.addEventListener("click", (e) => {
  const toggle = e.target.closest('[data-role="fisc-actions-toggle"]');
  const panel = document.querySelector('[data-role="fisc-actions-panel"]');
  if (toggle) {
    if (panel) panel.hidden = !panel.hidden;
    return;
  }
  // Close on outside click.
  if (panel && !panel.hidden && !e.target.closest('[data-role="fisc-actions-panel"]')) {
    panel.hidden = true;
  }
});

// Filter buttons — 2 mutually-exclusive groups:
//   * State filters use `data-filter` (all / published / archived / pending_delete).
//   * Author type filters use `data-author-filter` (curators / users / all).
// Clicking a button in a group updates only that group's `.is-active` state
// so state and author type filters can be combined freely.
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".fisc-filter");
  if (!btn) return;
  if (btn.dataset.filter !== undefined) {
    currentFiscFilter = btn.dataset.filter;
    document.querySelectorAll(".fisc-filter[data-filter]").forEach((b) =>
      b.classList.toggle("is-active", b === btn));
    loadFiscalization();
  } else if (btn.dataset.authorFilter !== undefined) {
    currentFiscAuthorType = btn.dataset.authorFilter;
    document.querySelectorAll(".fisc-filter[data-author-filter]").forEach((b) =>
      b.classList.toggle("is-active", b === btn));
    // Reset the curator dropdown when switching author types — the curator
    // list belongs to the previously-loaded payload and won't match anymore.
    currentFiscCurator = "";
    loadFiscalization();
  }
});

// Curator dropdown filter — client-side only (no reload)
document.addEventListener("change", (e) => {
  const sel = e.target.closest('[data-role="curator-filter"]');
  if (!sel) return;
  currentFiscCurator = sel.value || "";
  fiscPage = 1;
  fiscSelected.clear();
  renderFiscList();
});

// --- Fiscalização: modo seleção + paginação + ações em lote --------------
document.addEventListener("click", async (e) => {
  const roleBtn = e.target.closest("[data-role]");
  if (!roleBtn) return;
  const role = roleBtn.dataset.role;

  if (role === "fisc-toggle-select") {
    // Sair da seleção quando ativa; entrar quando inativa. Sair limpa tudo.
    if (fiscSelectionMode || fiscSelected.size > 0) {
      fiscSelectionMode = false;
      fiscSelected.clear();
      fiscLastSelectedId = null;
    } else {
      fiscSelectionMode = true;
    }
    renderFiscList();
    return;
  }
  if (role === "fisc-clear-selection") {
    fiscSelected.clear();
    fiscLastSelectedId = null;
    renderFiscList();
    return;
  }

  if (role === "fisc-select-all-page") {
    const visible = currentFiscCurator
      ? fiscPosts.filter((p) => (p.author_username || "") === currentFiscCurator)
      : fiscPosts;
    const start = (fiscPage - 1) * FISC_PAGE_SIZE;
    const slice = visible.slice(start, start + FISC_PAGE_SIZE);
    // Toggle: if everyone on page already selected, clear this page instead
    const allSelected = slice.length > 0 && slice.every((p) => fiscSelected.has(p.id));
    for (const p of slice) {
      if (allSelected) fiscSelected.delete(p.id);
      else fiscSelected.add(p.id);
    }
    renderFiscList();
    return;
  }

  if (role === "fisc-prev") { fiscPage = Math.max(1, fiscPage - 1); renderFiscList(); return; }
  if (role === "fisc-next") { fiscPage += 1; renderFiscList(); return; }

  if (role === "fisc-bulk-archive" || role === "fisc-bulk-unarchive" || role === "fisc-bulk-delete" || role === "fisc-bulk-purge") {
    if (fiscSelected.size === 0) return;
    const ids = [...fiscSelected];
    if (role === "fisc-bulk-delete") {
      const ok = await confirmDialog({
        title: "Excluir publicações?",
        message: `${ids.length} publicaç${ids.length === 1 ? "ão" : "ões"} irão para a lixeira (7 dias). Você poderá restaurar dentro desse prazo antes que sejam apagadas de vez.`,
        confirmLabel: `Excluir ${ids.length}`,
        cancelLabel: "Cancelar",
        danger: true,
      });
      if (!ok) return;
    } else if (role === "fisc-bulk-purge") {
      const ok = await confirmDialog({
        title: "⚠️ Purgar permanentemente?",
        message: `Você está prestes a APAGAR PERMANENTEMENTE ${ids.length} publicaç${ids.length === 1 ? "ão" : "ões"} do banco de dados AGORA. Esta ação NÃO PODE ser desfeita, os posts não irão para a lixeira. Comentários, votos e itens em coleções também serão perdidos. Tem certeza absoluta que deseja continuar?`,
        confirmLabel: `Purgar ${ids.length} definitivamente`,
        cancelLabel: "Cancelar",
        danger: true,
      });
      if (!ok) return;  // Selection is preserved on cancel by design.
    }
    roleBtn.disabled = true;
    const archivedFlag = role === "fisc-bulk-archive";
    try {
      const tasks = ids.map((pid) => {
        if (role === "fisc-bulk-delete") {
          return apiFetch(`/posts/${encodeURIComponent(pid)}`, { method: "DELETE" });
        }
        if (role === "fisc-bulk-purge") {
          return apiFetch(`/admin/posts/${encodeURIComponent(pid)}/purge`, { method: "POST" });
        }
        return apiFetch(`/posts/${encodeURIComponent(pid)}`, {
          method: "PATCH",
          body: JSON.stringify({ archived: archivedFlag }),
        });
      });
      const results = await Promise.all(tasks);
      const failed = results.filter((r) => !r.ok).length;
      if (failed) {
        await alertDialog({
          title: "Algumas ações falharam",
          message: `${failed} de ${ids.length} operação(ões) não puderam ser aplicadas. A lista será recarregada com o estado atual.`,
        });
      }
      fiscSelected.clear();
      await loadFiscalization();
    } finally {
      roleBtn.disabled = false;
    }
  }
});

function escapeHtml(s) { const d = document.createElement("div"); d.textContent = String(s ?? ""); return d.innerHTML; }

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

// ---------------------------------------------------------------------------
// Cover image cropper — see /app/frontend/assets/js/crop-lib.js. Kept here
// as a thin re-export for legacy call sites that used the local symbol.
// ---------------------------------------------------------------------------
import { openCropModal as _openCropModal } from "./crop-lib.js";
function openCropModal(file) { return _openCropModal(file); }

