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
    </div>
    <div class="rich-editor__surface" contenteditable="true" role="textbox"
         aria-multiline="true" spellcheck="true"
         data-placeholder="${placeholder}"
         data-testid="${opts.testid || 'rich-surface'}"></div>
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

  const savedDraft = (!initial) ? readSavedDraft() : null;
  if (savedDraft && (savedDraft.body.trim() || Object.values(savedDraft.extra).some((v) => String(v || "").trim()))) {
    surface.innerHTML = sanitizeHtml(savedDraft.body || "");
    draftBar.hidden = false;
    draftBar.innerHTML = `Rascunho recuperado · <button type="button" class="rich-editor__draft-discard" data-testid="rich-draft-discard">descartar</button>`;
    const discardBtn = draftBar.querySelector(".rich-editor__draft-discard");
    discardBtn.addEventListener("click", () => {
      surface.innerHTML = "";
      // Also clear any restored extra fields.
      for (const [, el] of extraInputs) {
        if (el && "value" in el) el.value = "";
      }
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      draftBar.hidden = true;
    });
  }

  surface.addEventListener("input", () => {
    // Any typing / paste / drop can also introduce Chrome's white-text
    // injection (particularly `paste` events with rich content). Run the
    // scrubber before we schedule the draft save so the visible surface
    // is always readable.
    scrubInlineColors(surface);
    scheduleSave();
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
  };

  host.querySelectorAll(".rich-editor__toolbar button").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      const cmd = btn.dataset.cmd;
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
          const url = window.prompt("URL do link (https://...)");
          if (url && /^https?:\/\//i.test(url)) exec("createLink", url);
          break;
        }
        case "image": {
          const url = window.prompt("URL da imagem (https://...)");
          if (url && /^https?:\/\//i.test(url)) exec("insertImage", url);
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
