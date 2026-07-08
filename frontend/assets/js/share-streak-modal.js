/*
 * share-streak-modal.js — Thin wrapper para o modal genérico.
 *
 * Uso:
 *   import { openShareStreakModal } from "./share-streak-modal.js";
 *   openShareStreakModal({ username, current, longest });
 *
 * Historicamente este arquivo continha ~120 linhas de UI. Foi refatorado
 * para chamar `share-modal.js` (o modal genérico) — mesmo visual, mesmo
 * comportamento, mas sem duplicação. A API pública (`openShareStreakModal`)
 * é preservada para compatibilidade com callers existentes (profile.js).
 */
import { API } from "./auth-lib.js";
import { openShareModal } from "./share-modal.js";

export async function openShareStreakModal({ username, current, longest }) {
  const cur = Number(current || 0);
  const lng = Number(longest || 0);
  const message = cur > 0
    ? `🔥 Estou com ${cur} ${cur === 1 ? "dia" : "dias"} de ofensiva no Karaboudjan.art (recorde: ${lng}). Leia comigo:`
    : `Curadoria diária de livros, filmes e séries no Karaboudjan.art:`;

  return openShareModal({
    title:       "Compartilhar sua ofensiva",
    subtitle:    "Baixe a imagem ou compartilhe direto nas suas redes. Zero fricção.",
    shareUrl:    `${window.location.origin}/api/u/${encodeURIComponent(username)}`,
    imgUrl:      `${API}/users/${encodeURIComponent(username)}/access-streak-og.png?t=${Date.now()}`,
    imgAlt:      `Ofensiva de @${username}`,
    imgFilename: `${username}-ofensiva.png`,
    message,
    shareTitle:  "Minha ofensiva no Karaboudjan.art",
    testidPrefix: "share-streak",
  });
}
