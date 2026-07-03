/*
 * header-toggle.js — Adds hamburger + magnifier buttons to any header on
 * mobile-sized viewports. Only affects layout via CSS media queries; the
 * buttons are hidden > 760 px.
 */

function mountHeaderToggle() {
  const header = document.querySelector("header");
  if (!header) return;
  if (header.querySelector(".header-toggle")) return;

  const nav = header.querySelector("nav");
  const search = header.querySelector(".search-container");
  const authArea = header.querySelector(".nav-auth-area");

  if (search) {
    const btn = document.createElement("button");
    btn.className = "header-toggle header-toggle--search";
    btn.setAttribute("aria-label", "Buscar");
    btn.setAttribute("data-testid", "header-toggle-search");
    btn.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      search.classList.toggle("is-open");
      if (search.classList.contains("is-open")) {
        const input = search.querySelector("#search-input");
        setTimeout(() => input && input.focus(), 50);
      }
    });
    if (authArea) header.insertBefore(btn, authArea);
    else header.appendChild(btn);
  }

  if (nav) {
    const btn = document.createElement("button");
    btn.className = "header-toggle header-toggle--nav";
    btn.setAttribute("aria-label", "Menu");
    btn.setAttribute("data-testid", "header-toggle-nav");
    btn.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      nav.classList.toggle("is-open");
    });
    if (authArea) header.insertBefore(btn, authArea);
    else header.appendChild(btn);
  }

  document.addEventListener("click", (e) => {
    if (search && !search.contains(e.target) &&
        !e.target.closest(".header-toggle--search")) {
      search.classList.remove("is-open");
    }
    if (nav && !nav.contains(e.target) &&
        !e.target.closest(".header-toggle--nav")) {
      nav.classList.remove("is-open");
    }
  });
}

mountHeaderToggle();
