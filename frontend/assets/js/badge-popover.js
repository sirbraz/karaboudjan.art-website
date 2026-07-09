/*
 * badge-popover.js — Universal X/Twitter-style popover for every Karaboudjan
 * badge/seal. Uses global event delegation, so no per-render wiring is
 * required: any `.verified-badge`, `.curator-badge`, `.karaboudjan-badge` or
 * `.post-view__official-seal` DOM node — including elements injected later —
 * gets the popover automatically.
 *
 * Behaviour:
 *   • Desktop (fine pointer): hover-in with a small delay opens; mouseleave
 *     closes with a grace period so the cursor can travel into the popover
 *     without dismissing it. Focus/blur are honoured for keyboard users.
 *   • Mobile (coarse pointer): tap opens, tap outside / ✕ / Esc closes.
 *
 * The badge nodes are usually inert <span>s. On first interaction we upgrade
 * them to accessible controls (role="button", tabindex="0"). Any element with
 * `data-popover-off` opts out.
 *
 * Type resolution:
 *   • `.post-view__official-seal` → "official-post"
 *   • `.verified-badge`           → "verified"
 *   • `.curator-badge`            → "curator"
 *   • `.karaboudjan-badge`        → "achievement" (id via `data-badge-id`)
 *
 * Custom overrides via data attrs on the anchor:
 *   • data-popover-title   — heading override
 *   • data-popover-desc    — body override
 *   • data-popover-eyebrow — small kicker text above the title
 *   • data-popover-cta-href / data-popover-cta-label — call-to-action link
 */

const POPOVER_ID = "kbr-badge-popover";
const OPEN_DELAY_MS = 120;
const CLOSE_DELAY_MS = 180;

const BADGE_SELECTOR = [
  ".post-view__official-seal",
  ".post-view__pick-seal",
  ".verified-badge",
  ".curator-badge",
  ".karaboudjan-badge",
].join(",");

// Catalog of default copy per badge type. Achievement badges are looked up
// dynamically via `data-badge-id`.
const TYPE_DEFAULTS = {
  "official-post": {
    eyebrow: "Selo editorial",
    title: "Curadoria oficial",
    desc: "Este artigo foi publicado por um(a) curador(a) credenciado(a) como voz oficial da Karaboudjan.art para esta área. Curadores(as) oficiais são selecionados(as) manualmente pela editoria por consistência, profundidade e qualidade editorial.",
    footer: "Posts sem este selo são artigos comuns — qualquer usuário(a) pode publicá-los livremente na Escrivaninha.",
    ctaHref: "/pages/curators.html",
    ctaLabel: "Ver curadores oficiais →",
  },
  "curator-pick": {
    eyebrow: "Escolha editorial",
    title: "Selecionado por Curador Oficial",
    desc: "Um(a) curador(a) oficial da Karaboudjan.art destacou este artigo — escrito por qualquer usuário(a) da comunidade — como leitura recomendada da área. Diferente da <em>curadoria oficial</em>, o(a) autor(a) do post não precisa ser curador; a promoção é feita por reconhecimento editorial.",
    footer: "Curadores oficiais podem promover ou remover a promoção a qualquer momento. Um post pode ser 'selecionado' por um curador de cada vez.",
    ctaHref: "/pages/curators.html",
    ctaLabel: "Ver curadores →",
  },
  "verified": {
    eyebrow: "Selo de perfil",
    title: "Perfil verificado",
    desc: "A editoria da Karaboudjan.art verificou este perfil como uma pessoa real da comunidade — não é um curador oficial, mas é um perfil autêntico com contribuições consistentes na plataforma.",
    footer: "A verificação é concedida manualmente após revisão do histórico de posts, coleções e engajamento.",
  },
  "curator": {
    eyebrow: "Selo editorial",
    title: "Curador(a) oficial",
    desc: "Perfil credenciado pela editoria como voz oficial da Karaboudjan.art em uma ou mais áreas (Livros, Filmes, Séries ou Pessoas). Curadores podem marcar publicações como <em>Artigo Oficial</em>, o que concede o selo dourado ◈.",
    footer: "Curadoria oficial é atribuída manualmente. Qualquer usuário pode escrever na Escrivaninha; só os oficiais concedem selo editorial aos próprios posts.",
    ctaHref: "/pages/curators.html",
    ctaLabel: "Ver todos os curadores →",
  },
  "achievement": {
    eyebrow: "Conquista",
    title: "Conquista desbloqueada",
    desc: "Este selo é uma conquista de progresso na Karaboudjan.art, exibida junto do nome pelo(a) próprio(a) usuário(a).",
    footer: "Você também pode desbloquear conquistas publicando, salvando itens, seguindo pessoas e mantendo streaks semanais.",
    ctaHref: "/pages/profile.html",
    ctaLabel: "Ver suas conquistas →",
  },
};

// Achievement copy: id → { title, desc }. Keep in sync with backend catalog.
const ACHIEVEMENT_COPY = {
  first_post:    { title: "Estreante",              desc: "Publicou o primeiro artigo ou recomendação na Escrivaninha." },
  creator_5:     { title: "Escritor(a)",            desc: "Alcançou 5 publicações — pegou o hábito de escrever para o público." },
  creator_25:    { title: "Voz da casa",            desc: "Publicou 25 artigos — presença editorial constante na plataforma." },
  saver_10:      { title: "Colecionador(a)",        desc: "Salvou 10 itens em suas listas — está montando um repertório." },
  saver_50:      { title: "Bibliomaníaco(a)",       desc: "Salvou 50 itens — sua estante virtual já é impressionante." },
  collector_1:   { title: "Primeira coleção",       desc: "Criou a primeira coleção temática de favoritos." },
  collector_5:   { title: "Organizador(a)",         desc: "Mantém 5+ coleções temáticas ativas." },
  follower_10:   { title: "Comunidade",             desc: "Conquistou 10 seguidores — sua voz encontrou audiência." },
  follower_100:  { title: "Influente",              desc: "Chegou a 100 seguidores — referência da comunidade." },
  book_lover:    { title: "Amante de livros",       desc: "Marcou dedicação especial à área de Livros da plataforma." },
  streak_hunter: { title: "Colecionador de Conquistas", desc: "Publicou por várias semanas consecutivas sem quebrar o streak." },
};

let popoverEl = null;
let currentAnchor = null;
let openTimer = null;
let closeTimer = null;
let mounted = false;

function detectType(el) {
  if (el.dataset && el.dataset.popoverType) return el.dataset.popoverType;
  if (el.classList.contains("post-view__official-seal")) return "official-post";
  if (el.classList.contains("post-view__pick-seal")) return "curator-pick";
  if (el.classList.contains("verified-badge")) return "verified";
  if (el.classList.contains("curator-badge"))  return "curator";
  if (el.classList.contains("karaboudjan-badge")) return "achievement";
  return null;
}

function resolveCopy(anchor, type) {
  const base = TYPE_DEFAULTS[type] || {};
  const out = { ...base };
  if (type === "achievement") {
    const bid = anchor.dataset.badgeId || "";
    const spec = ACHIEVEMENT_COPY[bid];
    if (spec) {
      out.title = spec.title;
      out.desc = spec.desc;
    } else if (anchor.getAttribute("title")) {
      out.title = anchor.getAttribute("title");
    }
  }
  // Attribute-level overrides win.
  if (anchor.dataset.popoverTitle) out.title = anchor.dataset.popoverTitle;
  if (anchor.dataset.popoverDesc)  out.desc  = anchor.dataset.popoverDesc;
  if (anchor.dataset.popoverEyebrow) out.eyebrow = anchor.dataset.popoverEyebrow;
  if (anchor.dataset.popoverFooter)  out.footer  = anchor.dataset.popoverFooter;
  if (anchor.dataset.popoverCtaHref) out.ctaHref = anchor.dataset.popoverCtaHref;
  if (anchor.dataset.popoverCtaLabel) out.ctaLabel = anchor.dataset.popoverCtaLabel;
  return out;
}

function esc(s) {
  return (s == null ? "" : String(s)).replace(/[<>&"']/g, (m) => ({ "<":"&lt;", ">":"&gt;", "&":"&amp;", "\"":"&quot;", "'":"&#39;" }[m]));
}

// Some copies (curator/official) legitimately contain <em>. Whitelist those
// tags so we can preserve emphasis while stripping anything else.
const ALLOW_TAGS = new Set(["EM", "STRONG", "B", "I", "BR"]);
function safeHtml(raw) {
  if (raw == null) return "";
  const tmp = document.createElement("template");
  tmp.innerHTML = String(raw);
  const walk = (node) => {
    if (node.nodeType === 1) {  // element
      if (!ALLOW_TAGS.has(node.tagName)) {
        node.replaceWith(document.createTextNode(node.textContent || ""));
        return;
      }
      // Strip every attribute (defence in depth against ' onclick=' etc.)
      [...node.attributes].forEach((a) => node.removeAttribute(a.name));
    }
    [...node.childNodes].forEach(walk);
  };
  [...tmp.content.childNodes].forEach(walk);
  return tmp.innerHTML;
}

function ensurePopover() {
  if (popoverEl && document.body.contains(popoverEl)) return popoverEl;
  popoverEl = document.createElement("div");
  popoverEl.id = POPOVER_ID;
  popoverEl.className = "badge-popover";
  popoverEl.setAttribute("role", "dialog");
  popoverEl.setAttribute("aria-modal", "false");
  popoverEl.dataset.testid = "badge-popover";
  popoverEl.hidden = true;
  popoverEl.innerHTML = `
    <div class="badge-popover__arrow" aria-hidden="true"></div>
    <button type="button" class="badge-popover__close" data-testid="badge-popover-close" aria-label="Fechar">×</button>
    <div class="badge-popover__head">
      <span class="badge-popover__glyph" data-role="glyph" aria-hidden="true">◈</span>
      <div class="badge-popover__titles">
        <span class="badge-popover__eyebrow" data-role="eyebrow"></span>
        <strong class="badge-popover__title" data-role="title"></strong>
      </div>
    </div>
    <p class="badge-popover__body" data-role="desc"></p>
    <p class="badge-popover__meta" data-role="footer"></p>
    <a class="badge-popover__cta" data-role="cta" data-testid="badge-popover-cta"></a>
  `;
  document.body.appendChild(popoverEl);

  popoverEl.addEventListener("mouseenter", () => {
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
  });
  popoverEl.addEventListener("mouseleave", scheduleClose);
  popoverEl.querySelector(".badge-popover__close").addEventListener("click", (e) => {
    e.stopPropagation();
    hidePopover();
  });
  return popoverEl;
}

function positionPopover() {
  if (!popoverEl || !currentAnchor) return;
  const a = currentAnchor.getBoundingClientRect();
  const pw = popoverEl.offsetWidth;
  const ph = popoverEl.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 10;
  let top = a.bottom + gap;
  let placement = "bottom";
  if (top + ph > vh - 12) {
    top = a.top - gap - ph;
    placement = "top";
  }
  let left = a.left + a.width / 2 - pw / 2;
  left = Math.max(12, Math.min(left, vw - pw - 12));
  popoverEl.style.top = `${Math.round(top + window.scrollY)}px`;
  popoverEl.style.left = `${Math.round(left)}px`;
  popoverEl.dataset.placement = placement;

  const arrow = popoverEl.querySelector(".badge-popover__arrow");
  if (arrow) {
    const anchorCenterX = a.left + a.width / 2;
    const arrowLeft = Math.max(14, Math.min(pw - 14, anchorCenterX - left));
    arrow.style.left = `${Math.round(arrowLeft)}px`;
  }
}

function glyphFor(type, anchor) {
  if (type === "official-post") return "◈";
  if (type === "curator-pick")  return "✦";
  // Reuse the badge's own SVG so the popover header mirrors what the user tapped.
  const inner = anchor.querySelector("svg");
  return inner ? inner.outerHTML : "◈";
}

function showPopoverFor(anchor) {
  const type = detectType(anchor);
  if (!type) return;
  const copy = resolveCopy(anchor, type);
  const el = ensurePopover();
  el.dataset.type = type;

  el.querySelector('[data-role="glyph"]').innerHTML = glyphFor(type, anchor);
  el.querySelector('[data-role="eyebrow"]').textContent = copy.eyebrow || "";
  el.querySelector('[data-role="title"]').textContent = copy.title || "";
  el.querySelector('[data-role="desc"]').innerHTML = safeHtml(copy.desc || "");
  const footEl = el.querySelector('[data-role="footer"]');
  if (copy.footer) { footEl.innerHTML = safeHtml(copy.footer); footEl.hidden = false; }
  else footEl.hidden = true;
  const ctaEl = el.querySelector('[data-role="cta"]');
  if (copy.ctaHref && copy.ctaLabel) {
    ctaEl.href = copy.ctaHref;
    ctaEl.textContent = copy.ctaLabel;
    ctaEl.hidden = false;
  } else {
    ctaEl.hidden = true;
    ctaEl.removeAttribute("href");
  }

  currentAnchor = anchor;
  el.hidden = false;
  requestAnimationFrame(() => {
    positionPopover();
    el.classList.add("is-open");
  });
  anchor.setAttribute("aria-expanded", "true");
}

function hidePopover() {
  if (!popoverEl) return;
  popoverEl.classList.remove("is-open");
  popoverEl.hidden = true;
  if (currentAnchor) currentAnchor.setAttribute("aria-expanded", "false");
  currentAnchor = null;
}

function scheduleOpen(anchor) {
  if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
  if (openTimer) clearTimeout(openTimer);
  openTimer = setTimeout(() => { showPopoverFor(anchor); openTimer = null; }, OPEN_DELAY_MS);
}

function scheduleClose() {
  if (openTimer) { clearTimeout(openTimer); openTimer = null; }
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = setTimeout(() => { hidePopover(); closeTimer = null; }, CLOSE_DELAY_MS);
}

function isCoarsePointer() {
  return window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
}

// Upgrade an inert <span> into an accessible pseudo-button on demand. We do
// this lazily to avoid mutating the DOM if a badge is never interacted with.
function upgradeAnchor(el) {
  if (el.dataset.popoverReady === "1") return;
  el.dataset.popoverReady = "1";
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
  if (!el.hasAttribute("role")) el.setAttribute("role", "button");
  el.setAttribute("aria-haspopup", "dialog");
  el.setAttribute("aria-expanded", "false");
  el.classList.add("badge-interactive");
  // Suppress the default browser tooltip; the popover replaces it. We keep
  // the original text in `aria-label` for screen readers.
  const t = el.getAttribute("title");
  if (t && !el.getAttribute("aria-label")) el.setAttribute("aria-label", t);
  if (t) el.removeAttribute("title");
}

function eligibleAnchor(target) {
  if (!(target instanceof Element)) return null;
  const el = target.closest(BADGE_SELECTOR);
  if (!el) return null;
  if (el.dataset.popoverOff === "1") return null;
  // Skip our own popover close button.
  if (el.closest(".badge-popover")) return null;
  return el;
}

function mountDelegation() {
  if (mounted) return;
  mounted = true;

  document.addEventListener("click", (e) => {
    // If we clicked inside the popover, let its own handlers run.
    if (popoverEl && popoverEl.contains(e.target)) return;
    const el = eligibleAnchor(e.target);
    if (!el) {
      if (popoverEl && !popoverEl.hidden) hidePopover();
      return;
    }
    // Prevent the badge from following any accidental parent-link click
    // when the user clearly meant to tap the badge itself.
    e.preventDefault();
    e.stopPropagation();
    upgradeAnchor(el);
    if (!popoverEl || popoverEl.hidden || currentAnchor !== el) showPopoverFor(el);
    else hidePopover();
  }, true);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && popoverEl && !popoverEl.hidden) hidePopover();
    if ((e.key === "Enter" || e.key === " ") && document.activeElement) {
      const el = eligibleAnchor(document.activeElement);
      if (el) {
        e.preventDefault();
        upgradeAnchor(el);
        if (!popoverEl || popoverEl.hidden || currentAnchor !== el) showPopoverFor(el);
        else hidePopover();
      }
    }
  });

  // Desktop hover — restricted to fine pointer devices so mobile long-press
  // context menus don't get confused with hover.
  if (!isCoarsePointer()) {
    document.addEventListener("mouseover", (e) => {
      const el = eligibleAnchor(e.target);
      if (!el) return;
      upgradeAnchor(el);
      scheduleOpen(el);
    });
    document.addEventListener("mouseout", (e) => {
      const el = eligibleAnchor(e.target);
      if (!el) return;
      // Don't close if the cursor is heading into the popover — the
      // popover's own mouseenter will cancel the close timer.
      scheduleClose();
    });
    document.addEventListener("focusin", (e) => {
      const el = eligibleAnchor(e.target);
      if (!el) return;
      upgradeAnchor(el);
      showPopoverFor(el);
    });
    document.addEventListener("focusout", (e) => {
      const el = eligibleAnchor(e.target);
      if (!el) return;
      scheduleClose();
    });
  }

  window.addEventListener("scroll", () => { if (popoverEl && !popoverEl.hidden) positionPopover(); }, { passive: true });
  window.addEventListener("resize", () => { if (popoverEl && !popoverEl.hidden) positionPopover(); });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", mountDelegation);
} else {
  mountDelegation();
}

// Preserve the old attach API used by post.js — now a no-op wrapper because
// event delegation handles it automatically. Kept exported so existing
// imports don't break.
export function attachOfficialPopover(anchor /* , meta */) {
  if (anchor) upgradeAnchor(anchor);
}
export function attachBadgePopover(anchor) {
  if (anchor) upgradeAnchor(anchor);
}
