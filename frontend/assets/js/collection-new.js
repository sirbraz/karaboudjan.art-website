/*
 * collection-new.js — Handles the /pages/collection-new.html form.
 * POST /api/collections { name, description } — the area lives client-side
 * for now; the backend derives dominant_area from the items later.
 */
import { auth, apiFetch } from "./auth-lib.js";

const form = document.getElementById("collection-new-form");
const err  = document.getElementById("collection-new-error");

// Redirect to login when unauthenticated (public pages allow guest reads,
// but you can't create anything without an account).
auth.onAuthStateChanged((u) => {
  if (!u) {
    const next = encodeURIComponent(window.location.pathname);
    window.location.replace(`login.html?next=${next}`);
  }
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  err.textContent = "";
  const name = document.getElementById("collection-new-name").value.trim();
  const desc = document.getElementById("collection-new-desc").value.trim();
  const area = form.querySelector("input[name='area']:checked").value;
  const isPrivate = document.getElementById("collection-new-private").checked;
  if (name.length < 2) { err.textContent = "Nome muito curto."; return; }

  const btn = form.querySelector("button[type='submit']");
  btn.disabled = true; btn.textContent = "Criando…";
  try {
    const r = await apiFetch("/collections", {
      method: "POST",
      body: JSON.stringify({ name, description: desc || null, dominant_area: area, is_private: isPrivate }),
    });
    if (!r.ok) {
      err.textContent = `Erro: ${(await r.text()) || r.status}`;
      return;
    }
    const created = await r.json();
    // Optimistic — set dominant_area via PATCH since the create endpoint
    // may not accept it (defaults are computed from items).
    if (created && created.id) {
      try {
        await apiFetch(`/collections/${created.id}`, {
          method: "PATCH",
          body: JSON.stringify({ dominant_area: area }),
        });
      } catch { /* non-fatal */ }
      window.location.href = `collection.html?id=${encodeURIComponent(created.id)}`;
      return;
    }
    window.location.href = "library.html";
  } catch (e) {
    err.textContent = `Erro: ${e.message}`;
  } finally {
    btn.disabled = false; btn.textContent = "Criar coleção";
  }
});
