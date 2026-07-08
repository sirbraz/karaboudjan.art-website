/*
 * editor-lib.js — Small vanilla-JS rich text editor used by the curator
 * publication form (new + edit). Renders a contenteditable surface with a
 * compact toolbar (Bold/Italic/Underline, H2/H3, link, list, image inline).
 *
 * Also exports `sanitizeHtml(str)` — a strict whitelist-based sanitizer
 * applied on read so untrusted HTML from Firestore never runs scripts.
 */

const ALLOWED_TAGS = new Set([
  "P", "BR", "STRONG", "B", "EM", "I", "U",
  "H2", "H3", "H4",
  "A", "IMG", "BLOCKQUOTE",
  "UL", "OL", "LI",
  "SPAN", "DIV",
]);

// Local HTML escape — used by the draft-history preview chips and any
// other spot that inlines untrusted text into innerHTML.
function escapeHtml(s) {
  return (s == null ? "" : String(s)).replace(/[<>&"']/g, (m) => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;",
  }[m]));
}
const ALLOWED_ATTRS = {
  A:   ["href", "title", "target", "rel"],
  IMG: ["src", "alt", "title"],
  SPAN: ["style"],
  DIV: [],
  P: [],
};

// Whitelist of *CSS properties* allowed inside inline `style` attributes.
// Everything else — most importantly `color` and `background*` — is stripped.
// This defeats a well-known Chrome bug where execCommand('bold') or
// formatBlock injects <span style="color: rgb(255,255,255); background-color: ...">
// pulled from computed selection styles, producing invisible white text.
const ALLOWED_STYLE_PROPS = new Set([
  "font-weight",
  "font-style",
  "text-decoration",
  "text-decoration-line",
  "text-align",
]);

function sanitizeStyleAttr(styleValue) {
  if (!styleValue) return "";
  const kept = [];
  for (const decl of String(styleValue).split(";")) {
    const [rawProp, ...rest] = decl.split(":");
    if (!rawProp || !rest.length) continue;
    const prop = rawProp.trim().toLowerCase();
    if (!ALLOWED_STYLE_PROPS.has(prop)) continue;
    // Drop values that reference url() / expression() defensively.
    const val = rest.join(":").trim();
    if (/url\s*\(|expression\s*\(|javascript:/i.test(val)) continue;
    kept.push(`${prop}: ${val}`);
  }
  return kept.join("; ");
}

/**
 * Strict whitelist HTML sanitizer. Removes any tag not in ALLOWED_TAGS and
 * strips attributes not on the ALLOWED_ATTRS list. Also normalises anchor
 * targets to `_blank` + `rel="noopener noreferrer"` for external links.
 */
export function sanitizeHtml(html) {
  if (!html || typeof html !== "string") return "";
  const tpl = document.createElement("template");
  tpl.innerHTML = html;

  const walk = (node) => {
    // NodeIterator handles removal via a live list carefully
    const kids = Array.from(node.childNodes);
    for (const child of kids) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const tag = child.tagName;
        if (!ALLOWED_TAGS.has(tag)) {
          // Replace disallowed tag with its text content
          const text = document.createTextNode(child.textContent || "");
          node.replaceChild(text, child);
          continue;
        }
        // Strip attributes not on the whitelist
        const allowed = new Set(ALLOWED_ATTRS[tag] || []);
        for (const attr of Array.from(child.attributes)) {
          if (!allowed.has(attr.name.toLowerCase())) {
            child.removeAttribute(attr.name);
          }
        }
        // Whitelist-filter the surviving `style` attribute: drop color,
        // background-color, background, and anything else that could hide
        // text or leak layout from a pasted document.
        if (child.hasAttribute("style")) {
          const cleaned = sanitizeStyleAttr(child.getAttribute("style"));
          if (cleaned) child.setAttribute("style", cleaned);
          else child.removeAttribute("style");
        }
        // For anchors: force safe target/rel + block javascript:
        if (tag === "A") {
          const href = (child.getAttribute("href") || "").trim();
          if (!/^(https?:|mailto:|\/)/i.test(href)) {
            child.removeAttribute("href");
          } else {
            if (!/^\//.test(href)) {
              child.setAttribute("target", "_blank");
              child.setAttribute("rel", "noopener noreferrer");
            }
          }
        }
        // For images: block javascript: and data: with scripts
        if (tag === "IMG") {
          const src = (child.getAttribute("src") || "").trim();
          if (!/^(https?:|\/)/i.test(src)) {
            child.remove();
            continue;
          }
        }
        walk(child);
      }
    }
  };
  walk(tpl.content);
  return tpl.innerHTML;
}

/**
 * scrubInlineColors — walk a live DOM subtree and strip `color`, `background`
 * and `background-color` from every inline `style` attribute. Called after
 * each execCommand to counter Chrome's habit of injecting inherited white
 * text colors into the newly-inserted format wrappers. Preserves the current
 * text selection.
 */
export function scrubInlineColors(root) {
  if (!root) return;
  const nodes = root.querySelectorAll("[style]");
  for (const el of nodes) {
    const s = el.style;
    // Direct property removal — cheaper than serialising/parsing the string.
    s.removeProperty("color");
    s.removeProperty("background");
    s.removeProperty("background-color");
    // Also cleanse text-shadow which some sources use to hide text.
    s.removeProperty("text-shadow");
    // Remove now-empty style attributes so the DOM stays tidy.
    if (!el.getAttribute("style") || !el.getAttribute("style").trim()) {
      el.removeAttribute("style");
    }
  }
}


/**
 * Mount a rich editor into `host` (a container div). Returns an object with
 * `.getHtml()` / `.setHtml(v)` / `.focus()` methods. The editor persists its
 * state via the contenteditable surface only — the caller reads the HTML at
 * submit time.
 */
export function mountRichEditor(host, opts = {}) {
  const initial = opts.initialHtml || "";
  const placeholder = opts.placeholder || "Escreva seu texto…";
  host.classList.add("rich-editor");
  host.innerHTML = `
    <div class="rich-editor__toolbar" role="toolbar" aria-label="Formatação">
      <button type="button" data-cmd="bold"        title="Negrito (Ctrl+B)"  data-testid="rich-bold"><b>B</b></button>
      <button type="button" data-cmd="italic"      title="Itálico (Ctrl+I)"  data-testid="rich-italic"><i>I</i></button>
      <button type="button" data-cmd="underline"   title="Sublinhado"        data-testid="rich-underline"><u>U</u></button>
      <span class="rich-editor__sep" aria-hidden="true"></span>
      <button type="button" data-cmd="h2"          title="Título grande"     data-testid="rich-h2">H2</button>
      <button type="button" data-cmd="h3"          title="Subtítulo"         data-testid="rich-h3">H3</button>
      <button type="button" data-cmd="paragraph"   title="Parágrafo"         data-testid="rich-p">¶</button>
      <span class="rich-editor__sep" aria-hidden="true"></span>
      <button type="button" data-cmd="ul"          title="Lista"             data-testid="rich-ul">•</button>
      <button type="button" data-cmd="ol"          title="Lista numerada"    data-testid="rich-ol">1.</button>
      <button type="button" data-cmd="quote"       title="Citação"           data-testid="rich-quote">❝</button>
      <span class="rich-editor__sep" aria-hidden="true"></span>
      <button type="button" data-cmd="link"        title="Adicionar link"    data-testid="rich-link">🔗</button>
      <button type="button" data-cmd="image"       title="Inserir imagem"    data-testid="rich-image">🖼</button>
      <button type="button" data-cmd="clear"       title="Limpar formatação" data-testid="rich-clear">✕</button>
      <span class="rich-editor__sep" aria-hidden="true"></span>
      <button type="button" data-cmd="preview"     class="rich-editor__preview-toggle" title="Alternar preview lado a lado" data-testid="rich-preview-toggle" aria-pressed="false">
        <span aria-hidden="true">👁</span> <span class="rich-editor__preview-label">Preview</span>
      </button>
      <button type="button" data-cmd="focus"       class="rich-editor__focus-toggle"   title="Modo foco — tela cheia" data-testid="rich-focus-toggle" aria-pressed="false">
        <span aria-hidden="true">⛶</span> <span class="rich-editor__focus-label">Foco</span>
      </button>
    </div>
    <div class="rich-editor__pane">
      <div class="rich-editor__surface" contenteditable="true" role="textbox"
           aria-multiline="true" spellcheck="true"
           data-placeholder="${placeholder}"
           data-testid="${opts.testid || 'rich-surface'}"></div>
      <div class="rich-editor__preview post-view__body" data-role="preview" data-testid="rich-preview" hidden></div>
    </div>
  `;

  const surface = host.querySelector(".rich-editor__surface");
  surface.innerHTML = sanitizeHtml(initial);

  // ---- Draft auto-save (localStorage, 3s throttle) ----
  // The draft payload is a JSON object so the caller can attach *extra*
  // fields (e.g. the article title, the cover URL) via
  // `attachDraftInput(el, key)`. Legacy string-only drafts saved before
  // this iteration are still restored — we treat them as body-only.
  const draftKey = opts.draftKey || null;
  let draftTimer = null;
  const draftBar = document.createElement("div");
  draftBar.className = "rich-editor__draft";
  draftBar.hidden = true;
  host.appendChild(draftBar);

  // Map of extra input elements to preserve alongside the body. Each entry
  // is { key -> HTMLInputElement }; the value is `.value` on save, and
  // written back on restore.
  const extraInputs = new Map();
  // Draft history — keep the last N discarded payloads so the user can
  // undo an accidental "descartar" click. Stored as a JSON array under a
  // sibling localStorage key. Bounded to HISTORY_MAX to cap footprint.
  const HISTORY_MAX = 3;
  const historyKey = draftKey ? `${draftKey}:history` : null;

  const readHistory = () => {
    if (!historyKey) return [];
    try {
      const raw = localStorage.getItem(historyKey);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.slice(0, HISTORY_MAX) : [];
    } catch { return []; }
  };
  const writeHistory = (arr) => {
    if (!historyKey) return;
    try {
      localStorage.setItem(historyKey, JSON.stringify(arr.slice(0, HISTORY_MAX)));
    } catch { /* quota exceeded — silent */ }
  };
  const pushHistory = (payload) => {
    if (!historyKey || !payload) return;
    // Ignore empty snapshots — no point offering to restore nothing.
    const bodyText = (payload.body || "").replace(/<[^>]+>/g, "").trim();
    const extraNonEmpty = Object.values(payload.extra || {}).some((v) => String(v || "").trim());
    if (!bodyText && !extraNonEmpty) return;
    const entry = { payload, discardedAt: new Date().toISOString() };
    const hist = [entry, ...readHistory()].slice(0, HISTORY_MAX);
    writeHistory(hist);
  };

  const buildDraftPayload = () => {
    const extra = {};
    for (const [key, el] of extraInputs) {
      extra[key] = (el && typeof el.value === "string") ? el.value : "";
    }
    return { body: surface.innerHTML, extra };
  };

  const saveDraft = () => {
    if (!draftKey) return;
    try {
      const payload = buildDraftPayload();
      // Elide empty payloads so we don't spam localStorage with "{body:''}".
      const empty = !payload.body.trim() && Object.values(payload.extra).every((v) => !String(v || "").trim());
      if (empty) {
        localStorage.removeItem(draftKey);
        draftBar.hidden = true;
        return;
      }
      localStorage.setItem(draftKey, JSON.stringify(payload));
      draftBar.hidden = false;
      draftBar.textContent = `Rascunho salvo · ${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
    } catch {
      // storage full / disabled — silent
    }
  };
  const scheduleSave = () => {
    if (!draftKey) return;
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 3000);
  };

  const readSavedDraft = () => {
    if (!draftKey) return null;
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw || !raw.trim()) return null;
      // JSON payload — the modern format.
      if (raw.startsWith("{")) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            return {
              body: typeof parsed.body === "string" ? parsed.body : "",
              extra: (parsed.extra && typeof parsed.extra === "object") ? parsed.extra : {},
            };
          }
        } catch { /* fall through */ }
      }
      // Legacy: body-only HTML string.
      return { body: raw, extra: {} };
    } catch { return null; }
  };

  const applyPayload = (payload) => {
    if (!payload) return;
    surface.innerHTML = sanitizeHtml(payload.body || "");
    for (const [key, el] of extraInputs) {
      if (!el || !("value" in el)) continue;
      const v = (payload.extra && Object.prototype.hasOwnProperty.call(payload.extra, key)) ? payload.extra[key] : "";
      el.value = typeof v === "string" ? v : "";
    }
    schedulePreview();
  };

  // ---- Live preview (Ghost/Notion style) ---------------------------------
  // The preview panel mirrors the editor's sanitised HTML, styled with the
  // same `.post-view__body` CSS as the public article view. On desktop we
  // show editor + preview side-by-side (split-pane); on mobile the toggle
  // swaps the visible pane (editor OR preview) so we don't split a phone
  // screen into unreadable halves. A 120ms debounce keeps typing snappy.
  const preview = host.querySelector('[data-role="preview"]');
  const pane = host.querySelector(".rich-editor__pane");
  const previewBtn = host.querySelector('[data-cmd="preview"]');
  let previewTimer = null;

  const isPreviewOn = () => host.classList.contains("rich-editor--preview");
  const renderPreview = () => {
    if (!preview) return;
    const html = sanitizeHtml(surface.innerHTML);
    // Render an empty-state placeholder when there's no content — pure
    // whitespace looks bugged.
    if (!html.replace(/<[^>]+>/g, "").trim()) {
      preview.innerHTML = `<p class="rich-editor__preview-empty">O preview aparecerá aqui conforme você escreve…</p>`;
      return;
    }
    preview.innerHTML = html;
  };
  const schedulePreview = () => {
    if (!preview) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, 120);
  };
  const setPreview = (on) => {
    host.classList.toggle("rich-editor--preview", !!on);
    if (previewBtn) {
      previewBtn.setAttribute("aria-pressed", on ? "true" : "false");
      previewBtn.classList.toggle("is-active", !!on);
    }
    if (preview) preview.hidden = !on;
    if (on) renderPreview();
    // Persist the user's preference so they don't have to re-toggle every
    // time they open a form. Fails silently in private mode.
    try {
      if (on) localStorage.setItem("karaboudjan:editor:preview", "1");
      else    localStorage.removeItem("karaboudjan:editor:preview");
    } catch { /* ignore */ }
  };
  if (previewBtn) {
    previewBtn.addEventListener("click", (e) => {
      e.preventDefault();
      setPreview(!isPreviewOn());
    });
  }
  // Restore the preview preference on mount (silent if quota-restricted).
  try {
    if (localStorage.getItem("karaboudjan:editor:preview") === "1") setPreview(true);
  } catch { /* ignore */ }

  // ---- Focus mode (fullscreen writing studio) ----------------------------
  // Toggles a fixed-position overlay that fills the viewport, hiding the
  // page header/sidebar so the caller can concentrate on long-form text.
  // Works great combined with preview split-pane. Escape exits. A single
  // <div class="rich-editor-focus-backdrop"> is added to body when active.
  //
  // ⚠️ Portal: when focus is turned on we relocate the editor host to
  //   `document.body`. This escapes any ancestor stacking context /
  //   containing-block trap (e.g. a parent `.edit-modal` with z-index 220
  //   + `backdrop-filter` on its own backdrop, which used to render our
  //   fixed-positioned focus panel *behind* the blurred backdrop). On exit
  //   we restore the host to its original DOM position so the caller's
  //   layout keeps working. Event listeners survive DOM moves.
  const focusBtn = host.querySelector('[data-cmd="focus"]');
  let focusBackdrop = null;
  let focusOrigin = null;  // { parent, nextSibling } snapshot for restore
  const isFocusOn = () => host.classList.contains("rich-editor--focus");
  const setFocus = (on) => {
    host.classList.toggle("rich-editor--focus", !!on);
    if (focusBtn) {
      focusBtn.setAttribute("aria-pressed", on ? "true" : "false");
      focusBtn.classList.toggle("is-active", !!on);
    }
    if (on) {
      // Snapshot original DOM position before we portal to body.
      focusOrigin = { parent: host.parentNode, nextSibling: host.nextSibling };
      // Prevent background scroll while focused — feels natural for a modal.
      document.documentElement.classList.add("rich-editor-focus-lock");
      if (!focusBackdrop) {
        focusBackdrop = document.createElement("div");
        focusBackdrop.className = "rich-editor-focus-backdrop";
        focusBackdrop.dataset.testid = "rich-focus-backdrop";
      }
      // Append backdrop first, then host — so both sit at the end of body
      // and the host paints ABOVE the backdrop naturally (z-index still
      // handles the exact layering, but this also avoids ancestor traps).
      document.body.appendChild(focusBackdrop);
      focusBackdrop.hidden = false;
      if (host.parentNode !== document.body) {
        document.body.appendChild(host);
      }
      // Focus into the surface so the caret is ready to type immediately.
      setTimeout(() => surface.focus(), 40);
    } else {
      document.documentElement.classList.remove("rich-editor-focus-lock");
      if (focusBackdrop) focusBackdrop.hidden = true;
      // Restore original DOM position if we portaled.
      if (focusOrigin && focusOrigin.parent) {
        try {
          focusOrigin.parent.insertBefore(host, focusOrigin.nextSibling || null);
        } catch { /* parent unmounted — leave host wherever it is */ }
        focusOrigin = null;
      }
    }
    // Note: focus mode is NOT persisted between mounts on purpose — opening
    // the editor and being slapped into fullscreen would feel disruptive.
  };
  if (focusBtn) {
    focusBtn.addEventListener("click", (e) => {
      e.preventDefault();
      setFocus(!isFocusOn());
    });
  }
  // Escape exits focus mode if it's active — even if the caret is deep
  // inside a nested element. Only intercepts when we're actually the
  // active focus target, so we don't steal Escape from unrelated modals.
  // Also stops propagation so the outer modal (if any) doesn't also close
  // on the same key press — Escape should exit ONE layer at a time.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isFocusOn()) {
      // Only exit if the event target is inside our host — avoids stealing
      // Escape from unrelated modals that may be layered above.
      if (host.contains(e.target) || document.activeElement === document.body) {
        e.preventDefault();
        e.stopPropagation();
        setFocus(false);
      }
    }
  }, true);  // capture phase so we win before outer modal handlers fire
  void pane;

  const renderHistoryBar = () => {
    const hist = readHistory();
    if (!hist.length || !historyKey) {
      const existing = host.querySelector(".rich-editor__history");
      if (existing) existing.remove();
      return;
    }
    let bar = host.querySelector(".rich-editor__history");
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "rich-editor__history";
      bar.dataset.testid = "rich-draft-history";
      draftBar.insertAdjacentElement("afterend", bar);
    }
    // Render up to HISTORY_MAX entries with timestamp + first 40 chars of the
    // discarded body. Click a chip to restore it (and push the CURRENT
    // payload to history so the user can bounce back and forth).
    bar.innerHTML = `<span class="rich-editor__history-label">Descartados recentemente:</span>` +
      hist.map((h, i) => {
        const preview = (h.payload && h.payload.body ? h.payload.body : "")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 42) || "(sem corpo)";
        const when = h.discardedAt ? new Date(h.discardedAt) : null;
        const stamp = when ? when.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "";
        return `<button type="button" class="rich-editor__history-chip" data-idx="${i}" data-testid="rich-draft-history-chip-${i}" title="Restaurar rascunho descartado às ${stamp}">
                  <span class="rich-editor__history-chip-time">${stamp}</span>
                  <span class="rich-editor__history-chip-preview">${escapeHtml(preview)}</span>
                </button>`;
      }).join("");
    bar.querySelectorAll(".rich-editor__history-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.idx || "0");
        const hist2 = readHistory();
        const entry = hist2[idx];
        if (!entry) return;
        // Snapshot the CURRENT payload before overwriting so a mistaken
        // restore is itself undoable.
        pushHistory(buildDraftPayload());
        applyPayload(entry.payload);
        // Remove this entry from the history — user just consumed it.
        const remaining = hist2.filter((_, j) => j !== idx);
        writeHistory(remaining);
        // Persist as the active draft.
        saveDraft();
        renderHistoryBar();
      });
    });
  };

  const savedDraft = (!initial) ? readSavedDraft() : null;
  if (savedDraft && (savedDraft.body.trim() || Object.values(savedDraft.extra).some((v) => String(v || "").trim()))) {
    surface.innerHTML = sanitizeHtml(savedDraft.body || "");
    draftBar.hidden = false;
    draftBar.innerHTML = `Rascunho recuperado · <button type="button" class="rich-editor__draft-discard" data-testid="rich-draft-discard">descartar</button>`;
    const discardBtn = draftBar.querySelector(".rich-editor__draft-discard");
    discardBtn.addEventListener("click", () => {
      // Push the current payload into history BEFORE wiping so it can be
      // recovered via the history chips.
      pushHistory(buildDraftPayload());
      surface.innerHTML = "";
      for (const [, el] of extraInputs) {
        if (el && "value" in el) el.value = "";
      }
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      draftBar.hidden = true;
      renderHistoryBar();
    });
  }
  // Always render the history bar on mount — even without an active draft,
  // discarded ones from prior sessions should still be one click away.
  renderHistoryBar();

  surface.addEventListener("input", () => {
    // Any typing / paste / drop can also introduce Chrome's white-text
    // injection (particularly `paste` events with rich content). Run the
    // scrubber before we schedule the draft save so the visible surface
    // is always readable.
    scrubInlineColors(surface);
    scheduleSave();
    schedulePreview();
  });

  const exec = (cmd, val = null) => {
    surface.focus();
    // execCommand is deprecated but still the shortest working path for
    // vanilla-JS contenteditable formatting across browsers. TipTap/Quill
    // are heavier deps we don't want to add just for a few buttons.
    document.execCommand(cmd, false, val);
    // Chrome sometimes injects <span style="color: rgb(255,255,255);
    // background-color: ..."> around the formatted text (inherited from
    // the selection's computed styles) — producing invisible white text.
    // Rewrite the surface through the sanitizer to strip those inline
    // colors on the spot. We preserve caret via saveSelection/restore.
    scrubInlineColors(surface);
    schedulePreview();
  };

  host.querySelectorAll(".rich-editor__toolbar button").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const cmd = btn.dataset.cmd;
      // Preview + focus toggles have dedicated handlers above — don't run
      // execCommand and don't preventDefault twice.
      if (cmd === "preview" || cmd === "focus") return;
      e.preventDefault();
      switch (cmd) {
        case "bold":      exec("bold"); break;
        case "italic":    exec("italic"); break;
        case "underline": exec("underline"); break;
        case "h2":        exec("formatBlock", "H2"); break;
        case "h3":        exec("formatBlock", "H3"); break;
        case "paragraph": exec("formatBlock", "P"); break;
        case "ul":        exec("insertUnorderedList"); break;
        case "ol":        exec("insertOrderedList"); break;
        case "quote":     exec("formatBlock", "BLOCKQUOTE"); break;
        case "link": {
          // Deferred import — keeps the ui-prompt module out of the
          // hot path for editors that never open a link dialog.
          import("./ui-prompt.js").then(({ promptModal }) => {
            promptModal({
              title:        "Adicionar link",
              description:  "Cole a URL completa (com https://).",
              placeholder:  "https://exemplo.com/artigo",
              confirmLabel: "Inserir",
              validate: (v) => {
                if (!v) return "Digite uma URL.";
                if (!/^https?:\/\//i.test(v)) return "A URL precisa começar com http:// ou https://.";
                return null;
              },
            }).then((url) => {
              if (url) exec("createLink", url);
              // Restore selection focus so the link ends up around the
              // originally-selected text (or at caret) after the modal closes.
              surface.focus();
            });
          });
          break;
        }
        case "image": {
          import("./ui-prompt.js").then(({ promptModal }) => {
            promptModal({
              title:        "Inserir imagem",
              description:  "Cole a URL pública da imagem (com https://).",
              placeholder:  "https://exemplo.com/imagem.jpg",
              confirmLabel: "Inserir",
              validate: (v) => {
                if (!v) return "Digite uma URL.";
                if (!/^https?:\/\//i.test(v)) return "A URL precisa começar com http:// ou https://.";
                return null;
              },
            }).then((url) => {
              if (url) exec("insertImage", url);
              surface.focus();
            });
          });
          break;
        }
        case "clear":     exec("removeFormat"); break;
        default: break;
      }
    });
  });

  // Keep Enter producing <p> not <div>
  surface.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      // Let default browser behaviour handle it; formatBlock 'P' ensures
      // most modern browsers wrap new lines in <p>.
    }
  });

  return {
    getHtml() { return sanitizeHtml(surface.innerHTML); },
    setHtml(v) {
      surface.innerHTML = sanitizeHtml(v || "");
      if (draftTimer) clearTimeout(draftTimer);
      schedulePreview();
    },
    focus() { surface.focus(); },
    isEmpty() { return !surface.textContent.trim(); },
    clearDraft() {
      if (draftKey) {
        try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      }
      draftBar.hidden = true;
    },
    /**
     * Attach an extra text-like input (title, cover URL, blurb, etc.) to
     * the same draft entry. Its `.value` is snapshotted on the same 3s
     * throttle as the body, and restored when the draft is recovered.
     * Returns the restored value (or null) so the caller can e.g. bring
     * back a title into the field without a page reload.
     *
     *    ed.attachDraftInput(document.getElementById("post-title"), "title");
     */
    attachDraftInput(el, key) {
      if (!el || !key) return null;
      extraInputs.set(key, el);
      let restored = null;
      if (savedDraft && savedDraft.extra && Object.prototype.hasOwnProperty.call(savedDraft.extra, key)) {
        const v = savedDraft.extra[key];
        if (typeof v === "string" && "value" in el) {
          el.value = v;
          restored = v;
        }
      }
      // Reuse the existing 3s throttle — any keystroke in this input is
      // treated like a body edit and schedules a full-payload save.
      el.addEventListener("input", scheduleSave);
      // Some paste/select flows on mobile fire 'change' but not 'input'.
      el.addEventListener("change", scheduleSave);
      return restored;
    },
  };
}
