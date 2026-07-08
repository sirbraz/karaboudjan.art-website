/*
 * official-popover.js — Legacy shim. The functionality moved to
 * badge-popover.js, which is loaded globally and handles ALL badges via event
 * delegation. This module just re-exports the old API so existing callers
 * don't break.
 */
export { attachOfficialPopover, attachBadgePopover } from "./badge-popover.js";
