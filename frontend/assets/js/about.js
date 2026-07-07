/*
 * about.js — Sustainability widget: pulls /api/img/stats and renders live
 * cache-savings metrics.
 */
import { API } from "./auth-lib.js";

const fmt = (n) => n.toLocaleString("pt-BR");
function fmtBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0, v = bytes;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

async function loadStats() {
  try {
    const r = await fetch(`${API}/img/stats`);
    if (!r.ok) return;
    const d = await r.json();

    const hits = d.hits || 0;
    const misses = d.misses || 0;
    const total = hits + misses;
    const ratio = total ? (hits / total) : 0;
    const cachedFiles = d.cached_files || 0;
    const cacheBytes = d.cache_bytes || 0;
    const cond304 = d.conditional_304 || 0;

    // Estimated saved bandwidth: hits × avg_bytes_per_file (approx.)
    const avgBytes = cachedFiles ? (cacheBytes / cachedFiles) : 0;
    const savedBytes = hits * avgBytes;

    setText("sust-hit-ratio", `${(ratio * 100).toFixed(0)}%`);
    setText("sust-cached-files", fmt(cachedFiles));
    setText("sust-bytes", fmtBytes(savedBytes));
    setText("sust-304", fmt(cond304));

    const bar = document.getElementById("sust-bar-fill");
    if (bar) bar.style.width = `${(ratio * 100).toFixed(1)}%`;
  } catch (e) {
    console.warn("sust stats failed", e);
  }
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

loadStats();
setInterval(loadStats, 15000);


// Personalize the "Faz parte disso" CTA — if the user is already logged in,
// we replace the sign-up pitch with a short thank-you and hide the register
// button. Kept intentionally short and specific.
import { auth } from "./auth-lib.js";
auth.onAuthStateChanged(async (u) => {
  const title = document.getElementById("about-cta-title");
  const desc  = document.getElementById("about-cta-desc");
  const actions = document.getElementById("about-cta-actions");
  if (!title || !desc || !actions) return;
  if (!u) return;
  title.textContent = "Você faz parte disso";
  desc.textContent = "Obrigado por ler com paciência e curar com afeto — cada estante aqui só ganha alma porque tem gente como você.";
  const regBtn = actions.querySelector('[data-testid="about-register-cta"]');
  if (regBtn) regBtn.remove();
});
