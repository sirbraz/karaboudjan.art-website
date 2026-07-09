/*
 * content-stats-mount.js — Wire content-stats widget into the details page.
 * Reads the book id from the URL and mounts the ratings + reader-counts UI.
 * Auth-aware but tolerant of anon users (rating stars stay disabled).
 */
import { onAuthReady } from "./auth-lib.js";
import { mountContentStats } from "./content-stats.js";

function getBookIdFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return params.get("id");
}

function boot() {
  const bookId = getBookIdFromUrl();
  const mount = document.getElementById("content-stats-mount");
  if (!bookId || !mount) return;
  // Wait until auth state is known so we render the correct interactive state
  // (star clicks vs "entre para avaliar") without flashing the wrong UI.
  onAuthReady(() => {
    mountContentStats(mount, { kind: "book", id: bookId });
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
