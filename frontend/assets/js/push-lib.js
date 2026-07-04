/*
 * push-lib.js — Register the Service Worker and manage the browser Push
 * subscription lifecycle.
 *
 * Public API:
 *   getPushState()      -> "unsupported" | "denied" | "granted" | "prompt"
 *   subscribePush()     -> POSTs subscription to backend, returns { ok }
 *   unsubscribePush()   -> revokes browser + backend, returns { ok }
 */
import { apiFetch, API, auth } from "./auth-lib.js";

const SW_URL = "/service-worker.js";

function urlB64ToUint8Array(base64) {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + pad).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function isPushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function getPushState() {
  if (!isPushSupported()) return "unsupported";
  return Notification.permission; // "default" | "granted" | "denied"
}

async function ensureSw() {
  if (!isPushSupported()) return null;
  try {
    return await navigator.serviceWorker.register(SW_URL);
  } catch { return null; }
}

async function fetchPublicKey() {
  const r = await fetch(`${API}/push/public-key`);
  if (!r.ok) return "";
  const { public_key } = await r.json();
  return public_key || "";
}

export async function subscribePush() {
  if (!isPushSupported()) return { ok: false, reason: "unsupported" };
  const reg = await ensureSw();
  if (!reg) return { ok: false, reason: "sw_failed" };
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return { ok: false, reason: "denied" };
  const publicKey = await fetchPublicKey();
  if (!publicKey) return { ok: false, reason: "no_vapid" };

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlB64ToUint8Array(publicKey),
    });
  }
  const s = sub.toJSON();
  const r = await apiFetch("/push/subscribe", {
    method: "POST",
    body: JSON.stringify({
      endpoint: s.endpoint,
      keys: { p256dh: s.keys.p256dh, auth: s.keys.auth },
      ua: navigator.userAgent,
    }),
  });
  if (!r.ok) return { ok: false, reason: "backend_failed" };
  return { ok: true };
}

export async function unsubscribePush() {
  if (!isPushSupported()) return { ok: true };
  const reg = await navigator.serviceWorker.getRegistration(SW_URL);
  if (!reg) return { ok: true };
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return { ok: true };
  try {
    await apiFetch("/push/unsubscribe", {
      method: "POST", body: JSON.stringify({ endpoint: sub.endpoint }),
    });
  } catch { /* ignore backend errors on unsubscribe */ }
  try { await sub.unsubscribe(); } catch { void 0; }
  return { ok: true };
}

// If the user is signed in AND already granted push permission, re-register
// silently on page load so the subscription remains fresh across sessions.
export function autoResumePush() {
  if (!isPushSupported() || Notification.permission !== "granted") return;
  auth.onAuthStateChanged((u) => {
    if (!u) return;
    subscribePush().catch(() => { /* silent */ });
  });
}
