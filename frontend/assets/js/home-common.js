/*
 * home-common.js — small helpers shared by Home-page modules.
 */
export const AREA_LABEL = { books: "Livros", films: "Filmes", series: "Séries" };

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

export function setFavState(btn, favorited) {
  btn.classList.toggle("is-favorited", favorited);
  const span = btn.querySelector("span");
  if (span) span.textContent = favorited ? "Favorito" : "Favoritar";
}

export function setFollowBtnState(btn, following) {
  btn.classList.toggle("is-following", following);
  btn.textContent = following ? "Seguindo" : "Seguir";
}
