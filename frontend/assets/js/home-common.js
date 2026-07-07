/*
 * home-common.js — small helpers shared by Home-page modules.
 */
export const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries", people: "Pessoas" };

export function fmtDate(iso) {
  try {
    return new Date(iso).toLocaleString("pt-BR", { day: "numeric", month: "short" });
  } catch {
    return "";
  }
}

export function esc(s) {
  return (s || "").replace(/[<>&"']/g, (m) => (
    { "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&#39;" }[m]
  ));
}

/** Strip all HTML tags from `html` and collapse whitespace. Safe to use on
 *  raw post bodies (which contain `<div>` blocks) before slicing into a preview. */
export function stripHtml(html) {
  const tmp = document.createElement("div");
  tmp.innerHTML = html || "";
  return (tmp.textContent || "").replace(/\s+/g, " ").trim();
}


export function setFavState(btn, favorited) {
  btn.classList.toggle("is-favorited", favorited);
  const span = btn.querySelector("span");
  if (span) span.textContent = favorited ? "Favorito" : "Favoritar";
}

export function setFollowBtnState(btn, following) {
  btn.classList.toggle("is-following", following);
  btn.textContent = following ? "Seguindo" : "Seguir";
}
