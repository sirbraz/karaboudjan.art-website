/*
 * reading-lists.js — attaches list-toggle buttons to the details page.
 *
 * Renders 4 buttons (JÁ LI / LENDO / PAREI DE LER / QUERO LER). Clicking a
 * button moves the book into that list (or removes it if already there).
 * State is loaded from GET /api/books/{book_id}/status.
 *
 * Only mounts if the page has <div id="reading-lists-mount"> AND the user is
 * logged in.
 */
import { auth, apiFetch } from "./auth-lib.js";

const LISTS = [
  { key: "read",    label: "Já li",       icon: "✓" },
  { key: "reading", label: "Lendo",       icon: "📖" },
  { key: "want",    label: "Quero ler",   icon: "★" },
  { key: "dropped", label: "Parei de ler", icon: "⏹" },
];

async function mount(bookId) {
  const host = document.getElementById("reading-lists-mount");
  if (!host || !bookId) return;

  await new Promise((r) => {
    const un = auth.onAuthStateChanged((u) => { un(); r(u); });
  });
  if (!auth.currentUser) {
    host.innerHTML = `<a href="/pages/login.html" class="rl-signin" data-testid="rl-signin">Entre para salvar em suas listas</a>`;
    return;
  }

  host.innerHTML = `
    <div class="rl-wrap" data-testid="reading-lists">
      ${LISTS.map(l => `
        <button class="rl-btn" data-list="${l.key}" data-testid="rl-btn-${l.key}">
          <span class="rl-btn__icon">${l.icon}</span>
          <span class="rl-btn__label">${l.label}</span>
        </button>
      `).join("")}
    </div>
  `;

  let currentList = null;

  async function refreshStatus() {
    try {
      const r = await apiFetch(`/books/${encodeURIComponent(bookId)}/status`);
      const d = r.ok ? await r.json() : { list: null };
      currentList = d.list;
      host.querySelectorAll(".rl-btn").forEach((b) => {
        b.classList.toggle("is-active", b.dataset.list === currentList);
      });
    } catch { void 0; }
  }

  host.querySelectorAll(".rl-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const list = btn.dataset.list;
      btn.disabled = true;
      try {
        if (currentList === list) {
          const r = await apiFetch(`/lists/${list}/${encodeURIComponent(bookId)}`, { method: "DELETE" });
          if (!r.ok) throw new Error(await r.text());
        } else {
          const r = await apiFetch(`/lists/${list}`, {
            method: "POST",
            body: JSON.stringify({ book_id: bookId }),
          });
          if (!r.ok) throw new Error(await r.text());
        }
        await refreshStatus();
      } catch (e) {
        console.error("reading list toggle failed:", e);
        alert("Não foi possível atualizar sua lista. Tente novamente.");
      } finally {
        btn.disabled = false;
      }
    });
  });

  await refreshStatus();
}

// Auto-mount when book id is in the URL
const params = new URLSearchParams(window.location.search);
const bookId = params.get("id");
if (bookId) mount(bookId);
