/*
 * share-badge-modal.js — Thin wrapper para o modal genérico.
 *
 * Uso:
 *   import { openShareBadgeModal } from "./share-badge-modal.js";
 *   openShareBadgeModal({ username, badgeId, badgeName, badgeDesc });
 *
 * Historicamente este arquivo continha ~115 linhas de UI. Foi refatorado
 * para chamar `share-modal.js` (o modal genérico) — mesmo visual, mesmo
 * comportamento, sem duplicação. A API pública (`openShareBadgeModal`)
 * é preservada para os callers em `badges.js`.
 */
import { API } from "./auth-lib.js";
import { openShareModal } from "./share-modal.js";

export async function openShareBadgeModal({ username, badgeId, badgeName, badgeDesc }) {
  const name = badgeName || "Conquista";
  const desc = badgeDesc || "";
  return openShareModal({
    title:       "Compartilhar conquista",
    subtitle:    desc ? `${name} — ${desc}` : name,
    shareUrl:    `${window.location.origin}/api/u/${encodeURIComponent(username)}`,
    imgUrl:      `${API}/users/${encodeURIComponent(username)}/badges/${encodeURIComponent(badgeId)}/trophy-og.png?t=${Date.now()}`,
    imgAlt:      `Conquista ${name} de @${username}`,
    imgFilename: `${username}-${badgeId}-conquista.png`,
    message:     `Desbloqueei "${name}" no Karaboudjan.art. ${desc}`.trim(),
    shareTitle:  `Conquista "${name}" no Karaboudjan.art`,
    testidPrefix: "share-badge",
  });
}
