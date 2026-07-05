/*
 * collection-followers.js — /pages/collection-followers.html
 *
 * Full paginated list of a collection's followers. Uses the ?before= cursor
 * exposed by GET /api/collections/{col_id}/followers.
 */
import { API } from "./auth-lib.js";
import { proxied } from "./proxied.js";

function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => ({ "<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&#39;" }[m]));
}

function qs(k) { return new URLSearchParams(location.search).get(k); }

const colId = qs("id");
const listEl = document.getElementById("followers-list");
const moreBtn = document.getElementById("followers-more");
const titleEl = document.getElementById("followers-title");
const backLink = document.getElementById("followers-back");
let cursor = null;

if (colId) {
  backLink.href = `collection.html?id=${encodeURIComponent(colId)}`;
} else {
  listEl.innerHTML = `<p class="followers-empty">Coleção não informada.</p>`;
}

function renderItem(u) {
  const av = u.image
    ? `<img class="followers-item__avatar" src="${u.image.startsWith('/api/') ? u.image : proxied(u.image, { w: 96, q: 80 })}" alt="" onerror="this.remove()"/>`
    : `<span class="followers-item__avatar followers-item__avatar--initial">${(u.name || u.username || '?').trim().slice(0,1).toUpperCase()}</span>`;
  return `
    <a class="followers-item" href="profile.html?u=${encodeURIComponent(u.username || '')}" data-testid="follower-row-${u.username}">
      ${av}
      <div>
        <strong>${esc(u.name || u.username || 'Anônimo')}</strong>
        <span>@${esc(u.username || '')}</span>
      </div>
    </a>`;
}

async function loadMore() {
  if (!colId) return;
  moreBtn.disabled = true;
  const url = new URL(`${API}/collections/${encodeURIComponent(colId)}/followers`, window.location.origin);
  url.searchParams.set("limit", "30");
  if (cursor) url.searchParams.set("before", cursor);
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { results, follower_count, next_cursor } = await r.json();
    if (titleEl && follower_count != null) titleEl.textContent = `${follower_count} ${follower_count === 1 ? 'seguidor' : 'seguidores'}`;
    if (!Array.isArray(results) || results.length === 0) {
      if (!listEl.children.length) listEl.innerHTML = `<p class="followers-empty" data-testid="followers-empty">Ainda não há seguidores.</p>`;
      moreBtn.hidden = true;
      return;
    }
    listEl.insertAdjacentHTML("beforeend", results.map(renderItem).join(""));
    cursor = next_cursor;
    moreBtn.hidden = !cursor;
  } catch (e) {
    console.warn("followers load failed", e);
    listEl.insertAdjacentHTML("beforeend", `<p class="followers-empty">Erro ao carregar seguidores.</p>`);
  } finally {
    moreBtn.disabled = false;
  }
}

moreBtn.addEventListener("click", loadMore);
loadMore();
