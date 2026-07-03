/*
 * office.js — Curator's workspace ("My Office").
 * Requires Users/{uid}.curator == "true". Areas the curator can publish into
 * are limited by Users/{uid}.curator_areas (set by admin).
 *
 * Phase B-preview: skeleton UI + area badge. Full editor + persistence for
 * publications/recommendations comes in Phase D.
 */
import { auth, apiFetch, mountAuthNav } from "./auth-lib.js";

mountAuthNav();

const shell = document.getElementById("office-shell");
const loading = document.getElementById("loading");
const denied = document.getElementById("denied");
const areasInfo = document.getElementById("areas-info");

const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries" };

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

  const areas = (me.curator_areas || []).map((a) => AREA_LABEL[a] || a);
  areasInfo.textContent = areas.length
    ? `Suas áreas liberadas: ${areas.join(" · ")}.`
    : "Nenhuma área liberada ainda. Fale com um administrador.";

  loading.hidden = true;
  shell.hidden = false;

  // Tab switching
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
