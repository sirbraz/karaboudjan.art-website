/*
 * proxied(url, opts?)
 *
 * Wraps an external image URL so it is fetched server-side through the
 * backend proxy at `GET /api/img?url=...`. This bypasses hotlink protection
 * and Referer checks on third-party hosts (e.g. old Firebase Storage covers,
 * external CDNs).
 *
 * Usage (ES module):
 *   import { proxied } from "../js/proxied.js";
 *   img.src = proxied(book.coverUrl, { w: 400, q: 80 });
 *
 * Behavior:
 *   - If `url` is empty / null / undefined -> returns "" (caller can render a
 *     placeholder).
 *   - If `url` is already same-origin / relative / data: / blob: -> returned
 *     as-is (no need to proxy).
 *   - Otherwise -> wrapped as `${API}/img?url=<encoded>&w=<w>&q=<q>`.
 *
 * `w` (max width in px) and `q` (JPEG/WebP quality 1-100) are optional and
 * trigger on-the-fly resize + recompress + disk cache on the backend.
 *
 * The backend URL defaults to the current origin (works when the site is
 * served on the same host that routes `/api/*` to FastAPI, e.g. the
 * Emergent preview + prod). Override with `window.__BACKEND_URL__` if
 * you need to point at a different host.
 */

const BACKEND_URL =
  (typeof window !== "undefined" && window.__BACKEND_URL__) || "";

const API = `${BACKEND_URL}/api`;

function isAlreadyLocal(url) {
  if (!url) return true;
  if (url.startsWith("data:") || url.startsWith("blob:")) return true;
  if (url.startsWith("/")) return true; // relative / same-origin path
  try {
    const u = new URL(url);
    if (typeof window !== "undefined" && u.origin === window.location.origin) {
      return true;
    }
    // Already pointing at our own backend proxy
    if (BACKEND_URL && url.startsWith(BACKEND_URL)) return true;
    return false;
  } catch {
    // Not a valid absolute URL -> treat as local/relative
    return true;
  }
}

export function proxied(url, opts = {}) {
  if (!url) return "";
  if (isAlreadyLocal(url)) return url;

  const params = new URLSearchParams();
  params.set("url", url);
  if (opts.w) params.set("w", String(opts.w));
  if (opts.q) params.set("q", String(opts.q));

  return `${API}/img?${params.toString()}`;
}

export default proxied;
