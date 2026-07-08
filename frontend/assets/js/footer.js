/*
 * footer.js — Renders the shared Karaboudjan.art footer into any #app-footer
 * element on the page. If the footer is already hardcoded (legacy pages),
 * this replaces its contents to keep visuals consistent everywhere.
 *
 * Also self-mounts on pages that only have a <footer> element with no id, so
 * the redesigned bar rolls out globally without touching each HTML file.
 */

const FOOTER_HTML = `
  <div class="ka-footer">
    <div class="ka-footer__inner">
      <div class="ka-footer__brand">
        <a href="/" class="ka-footer__logo-link" aria-label="Início">
          <img src="/assets/img/logo.svg" alt="Karaboudjan.art" class="ka-footer__logo" />
        </a>
        <p class="ka-footer__tagline">O cantinho tranquilo dos leitores que preferem calma a algoritmo.</p>
      </div>

      <nav class="ka-footer__nav" aria-label="Navegação do rodapé">
        <div class="ka-footer__col">
          <h4>Descobrir</h4>
          <a href="/pages/library.html">Estante</a>
          <a href="/pages/gallery.html">Gallery</a>
          <a href="/pages/curators.html">Curadores</a>
        </div>
        <div class="ka-footer__col">
          <h4>Comunidade</h4>
          <a href="/pages/about.html">Sobre</a>
          <a href="/pages/contact.html" data-testid="footer-contact-link">Contato</a>
          <a href="/pages/transparency.html" data-testid="footer-transparency-link">Relatório de Transparência</a>
          <a href="/pages/moderation-report.html" data-testid="footer-moderation-report-link">Relatório de Moderação</a>
        </div>
        <div class="ka-footer__col">
          <h4>Sua conta</h4>
          <a href="/pages/settings.html">Configurações</a>
          <a href="/pages/settings-export.html">Meus dados (LGPD)</a>
        </div>
      </nav>
    </div>
    <div class="ka-footer__base">
      <span>© 2026 Karaboudjan. Todos os direitos reservados.</span>
      <span class="ka-footer__base-sep">·</span>
      <a href="mailto:contato@karaboudjan.art">contato@karaboudjan.art</a>
    </div>
  </div>
`;

function inject() {
  const mount = document.getElementById("app-footer");
  if (mount) {
    mount.innerHTML = FOOTER_HTML;
    mount.classList.add("app-footer");
    return;
  }
  // Legacy pages: replace the top-level <footer>
  const legacy = document.querySelector("body > footer");
  if (legacy) {
    legacy.innerHTML = FOOTER_HTML;
    legacy.classList.add("app-footer");
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", inject, { once: true });
} else {
  inject();
}
