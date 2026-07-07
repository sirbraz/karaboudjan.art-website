/*
 * curator-details.js — /pages/curator.html?u=<username>
 * Curator profile with weekly streak history bar chart.
 */
import { API, VERIFIED_SVG, CURATOR_SVG } from "./auth-lib.js";
import { proxied } from "./proxied.js";

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

function readParam(name) {
  const p = new URLSearchParams(window.location.search);
  return (p.get(name) || "").trim();
}

function formatWeekLabel(startDate) {
  if (!startDate) return "";
  const d = new Date(`${startDate}T00:00:00Z`);
  if (Number.isNaN(d.valueOf())) return "";
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
}

function renderHero(data) {
  const hero = document.getElementById("curator-hero");
  const c = data.curator || {};
  const badge = c.is_curator
    ? `<span class="curator-badge curator-badge--inline" data-testid="curator-badge">${CURATOR_SVG}</span>`
    : (c.verified ? `<span class="verified-badge verified-badge--inline">${VERIFIED_SVG}</span>` : "");
  const avatar = c.image
    ? `<img class="curator-hero__avatar" src="${c.image.startsWith('/api/') ? c.image : proxied(c.image, { w: 200, q: 82 })}" alt="" onerror="this.remove()"/>`
    : `<span class="curator-hero__avatar curator-hero__avatar--initial">${esc((c.name || c.username || '?').trim().slice(0,1).toUpperCase())}</span>`;
  const areas = (c.curator_areas || []).map(
    (a) => `<span class="curator-hero__area curator-hero__area--${a}">${{ books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" }[a] || a}</span>`
  ).join("");
  hero.classList.add("curator-hero--ready");
  hero.innerHTML = `
    ${avatar}
    <div class="curator-hero__body">
      <h1 class="curator-hero__name">${esc(c.name || c.username || "Anônimo")}${badge}</h1>
      <a class="curator-hero__handle" href="profile.html?u=${encodeURIComponent(c.username || '')}" data-testid="curator-hero-handle">@${esc(c.username || "")}</a>
      ${areas ? `<div class="curator-hero__areas">${areas}</div>` : ""}
      ${c.userbio ? `<p class="curator-hero__bio">${esc(c.userbio)}</p>` : ""}
      <div class="curator-hero__stats">
        <span class="curator-hero__stat" data-testid="curator-current-streak">
          🔥 <strong>${data.current || 0}</strong> ${data.current === 1 ? "semana atual" : "semanas atuais"}
        </span>
        <span class="curator-hero__stat" data-testid="curator-best-streak">
          🏆 melhor: <strong>${data.best || 0}</strong> ${data.best === 1 ? "semana" : "semanas"}
        </span>
        <span class="curator-hero__stat" data-testid="curator-favorite-score">
          ❤ <strong>${data.favorite_score_total || 0}</strong> em favoritos
        </span>
      </div>
      <div class="curator-hero__actions">
        <a class="btn btn--primary" href="profile.html?u=${encodeURIComponent(c.username || '')}" data-testid="curator-hero-view-profile">Ver perfil completo</a>
        <button type="button" class="btn btn--share" id="curator-share-btn" data-testid="curator-share-btn" data-username="${encodeURIComponent(c.username || '')}">
          <span aria-hidden="true">↗</span> Compartilhar streak
        </button>
      </div>
    </div>
  `;
}

function renderChart(data) {
  const section = document.getElementById("curator-streak");
  const chart = document.getElementById("curator-streak-chart");
  const subtitle = document.getElementById("curator-streak-subtitle");
  const weeks = Array.isArray(data.weeks) ? data.weeks : [];
  if (!weeks.length) {
    section.hidden = true;
    return;
  }
  section.hidden = false;

  const maxCount = Math.max(1, ...weeks.map((w) => w.count));
  const total = weeks.reduce((s, w) => s + (w.count || 0), 0);
  const activeWeeks = weeks.filter((w) => w.count > 0).length;
  const currentKey = weeks[weeks.length - 1] ? weeks[weeks.length - 1].iso_week : null;

  subtitle.textContent = `${weeks.length} semanas · ${total} publicaç${total === 1 ? "ão" : "ões"} · ${activeWeeks} semana${activeWeeks === 1 ? "" : "s"} ativa${activeWeeks === 1 ? "" : "s"}`;

  chart.innerHTML = weeks.map((w) => {
    const heightPct = w.count > 0 ? Math.max(10, Math.round((w.count / maxCount) * 100)) : 4;
    const isCurrent = w.iso_week === currentKey;
    const label = formatWeekLabel(w.start_date);
    const stateCls = w.count > 0
      ? (isCurrent ? "curator-streak__bar--current" : "curator-streak__bar--active")
      : "curator-streak__bar--miss";
    return `
      <div class="curator-streak__col" data-testid="streak-week-${w.iso_week}">
        <div class="curator-streak__bar-track" title="${esc(w.iso_week)} · ${w.count} publicaç${w.count === 1 ? "ão" : "ões"}">
          <div class="curator-streak__bar ${stateCls}" style="height:${heightPct}%">
            ${w.count > 0 ? `<span class="curator-streak__bar-count">${w.count}</span>` : ""}
          </div>
        </div>
        <span class="curator-streak__col-label">${esc(label)}</span>
      </div>
    `;
  }).join("");
}

function renderNotFound() {
  document.getElementById("curator-hero").hidden = true;
  document.getElementById("curator-streak").hidden = true;
  document.getElementById("curator-notfound").hidden = false;
}

function wireShareButton(username, curatorName) {
  const btn = document.getElementById("curator-share-btn");
  if (!btn) return;
  const shareUrl = `${window.location.origin}/pages/curator.html?u=${encodeURIComponent(username)}`;
  const imgUrl = `${window.location.origin}/api/curators/${encodeURIComponent(username)}/streak-og.png?weeks=12`;
  const shareText = `Confira o streak de ${curatorName} no Karaboudjan.art`;

  btn.addEventListener("click", async () => {
    // Preferred path: native Web Share API with file support (mobile Safari/Chrome)
    if (navigator.canShare && navigator.share) {
      try {
        const resp = await fetch(imgUrl, { cache: "no-store" });
        if (resp.ok) {
          const blob = await resp.blob();
          const file = new File([blob], `${username}-streak.png`, { type: "image/png" });
          if (navigator.canShare({ files: [file] })) {
            await navigator.share({
              files: [file],
              title: shareText,
              text: shareText,
              url: shareUrl,
            });
            return;
          }
        }
      } catch (e) {
        // fall through to modal
        console.warn("web share failed, falling back", e);
      }
    }
    openShareModal({ shareUrl, imgUrl, shareText, username });
  });
}

function openShareModal({ shareUrl, imgUrl, shareText, username }) {
  // Remove any previous modal
  document.querySelectorAll(".streak-share-modal").forEach((m) => m.remove());

  const modal = document.createElement("div");
  modal.className = "streak-share-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "streak-share-title");
  modal.dataset.testid = "curator-share-modal";
  modal.innerHTML = `
    <div class="streak-share-modal__backdrop" data-close></div>
    <div class="streak-share-modal__panel">
      <button type="button" class="streak-share-modal__close" data-close aria-label="Fechar">×</button>
      <h3 id="streak-share-title">Compartilhar streak</h3>
      <p class="streak-share-modal__hint">Baixe a imagem e poste no seu Instagram, Twitter ou Threads. O link já vem pré-copiado abaixo.</p>
      <div class="streak-share-modal__preview">
        <img src="${imgUrl}" alt="Preview do streak" loading="lazy" />
      </div>
      <div class="streak-share-modal__actions">
        <a class="btn btn--primary" href="${imgUrl}" download="${username}-streak.png" data-testid="curator-share-download">⬇ Baixar imagem</a>
        <button type="button" class="btn btn--secondary" data-testid="curator-share-copy-link">📋 Copiar link</button>
      </div>
      <div class="streak-share-modal__socials">
        <a class="streak-share-modal__social" target="_blank" rel="noopener" data-testid="curator-share-twitter"
           href="https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(shareUrl)}">
          Twitter / X
        </a>
        <a class="streak-share-modal__social" target="_blank" rel="noopener" data-testid="curator-share-whatsapp"
           href="https://api.whatsapp.com/send?text=${encodeURIComponent(shareText + " " + shareUrl)}">
          WhatsApp
        </a>
        <a class="streak-share-modal__social" target="_blank" rel="noopener" data-testid="curator-share-telegram"
           href="https://t.me/share/url?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(shareText)}">
          Telegram
        </a>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const close = () => modal.remove();
  modal.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", close));
  document.addEventListener("keydown", function onEsc(e) {
    if (e.key === "Escape") { close(); document.removeEventListener("keydown", onEsc); }
  });

  // Copy link
  const copyBtn = modal.querySelector('[data-testid="curator-share-copy-link"]');
  copyBtn.addEventListener("click", async () => {
    const original = copyBtn.textContent;
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      window.prompt("Copie o link:", shareUrl);
    }
    copyBtn.textContent = "✓ Copiado!";
    setTimeout(() => { copyBtn.textContent = original; }, 1600);
  });
}

async function load() {
  const username = readParam("u") || readParam("username");
  if (!username) {
    renderNotFound();
    return;
  }
  try {
    const r = await fetch(`${API}/curators/${encodeURIComponent(username)}/streak-history?weeks=12`);
    if (r.status === 404) { renderNotFound(); return; }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    document.title = `${(data.curator && (data.curator.name || data.curator.username)) || "Curador"} — Karaboudjan.art`;
    renderHero(data);
    renderChart(data);
    const c = data.curator || {};
    wireShareButton(c.username || "", c.name || c.username || "Curador");
  } catch (e) {
    console.warn("curator details failed", e);
    renderNotFound();
  }
}

window.addEventListener("DOMContentLoaded", load);
