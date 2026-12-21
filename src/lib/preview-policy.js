// View-as preview mutation guard (A priority 01, Dec 20, 2026).
//
// The admin "view as" preview is a client display mode: the session
// still belongs to the signed-in admin, so any write that escapes
// the client is performed as the admin, not as the previewed user.
// apiCall in crm-app.js always refused writes in preview, but direct
// fetch() calls (businessRolesPost accepting a handoff was the open
// P2) bypassed it. This module is the one classifier every staff
// surface routes through: crm-app.js mirrors it in previewFetch, and
// the standalone staff pages and website editor components call
// guardedFetch in preview-guard.ts. This file is deliberately not
// named preview-guard.js: sharing that basename with the TS wrapper
// made extensionless "@/lib/preview-guard" imports resolve here,
// where guardedFetch does not exist.
//
// Default is deny: a mutating method is blocked in preview unless it
// is on the explicit read-only or public-surface allowlist. A new
// endpoint therefore fails closed in preview instead of silently
// writing as the signed-in admin. Server authorization is unchanged;
// this guard only keeps the preview honest.

export const PREVIEW_STORAGE_KEY = "actus-view-as";

export const PREVIEW_BLOCKED_ERROR =
  "You are previewing as another user. Exit the preview to make changes.";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// POST endpoints that only compute a preview and write nothing.
const READ_ONLY_POST_PATHS = new Set([
  "/api/csv/preview",
  "/api/automations/preview",
  // Editor preview block data: authorized load only, writes nothing.
  "/api/website/block-data",
]);

// Public-surface POSTs whose credential is a token or whose actor is
// a visitor, not the signed-in staff session. The staff pages do not
// call these; they are listed so the audit is explicit rather than
// accidental. Signing and invite acceptance belong to the token
// holder even if the browser also holds an admin preview.
const PUBLIC_POST_PATHS = new Set([
  "/api/esign/view",
  "/api/esign/sign",
  "/api/esign/decline",
  "/api/invites/view",
  "/api/invites/accept",
  "/api/waitlist",
  "/api/website/newsletter",
]);

function pathnameOf(url) {
  try {
    return new URL(url, "http://actus.invalid").pathname;
  } catch {
    return String(url || "").split("?")[0];
  }
}

function bodyObject(body) {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    // FormData, Blob and friends are not plain objects; treat any
    // non-plain body as opaque (and therefore mutating).
    if (Object.getPrototypeOf(body) !== Object.prototype && Object.getPrototypeOf(body) !== null) return null;
    return body;
  }
  if (typeof body === "string" && body.trim()) {
    try {
      const parsed = JSON.parse(body);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Whether one request must be refused while an admin is previewing
 * as another user. Pure and synchronous so tests can enumerate the
 * whole direct-fetch audit without a browser or a database.
 */
export function previewMutationDecision(input) {
  const method = String(input.method || "GET").toUpperCase();
  if (READ_METHODS.has(method)) return { blocked: false, reason: "read" };
  const path = pathnameOf(input.url);

  // Identity changes end or replace the session (and clear the
  // preview); blocking them would trap the admin in preview.
  if (path === "/api/auth" || path.startsWith("/api/auth/")) {
    return { blocked: false, reason: "identity change clears preview" };
  }
  // Switching the active business is a view choice the preview must
  // allow (stale dialogs are cancelled on the switch instead). It
  // records only the signed-in user's own active-business pointer.
  if (path === "/api/entity/active") return { blocked: false, reason: "active business view state" };
  if (READ_ONLY_POST_PATHS.has(path)) return { blocked: false, reason: "read-only preview computation" };
  if (PUBLIC_POST_PATHS.has(path)) return { blocked: false, reason: "public token or visitor surface" };
  if (/^\/api\/website\/forms\/[^/]+\/submit$/.test(path)) {
    return { blocked: false, reason: "public form submission" };
  }

  const body = bodyObject(input.body);
  const action = body && typeof body.action === "string" ? body.action : "";
  // Action-multiplexed routes: only the named read actions pass.
  if (path === "/api/drive" && action === "file-detail") {
    return { blocked: false, reason: "drive file detail read" };
  }
  if (path === "/api/business-roles" && action === "departure-preview") {
    return { blocked: false, reason: "departure preview computation" };
  }
  if (path === "/api/saved-searches" && action === "run-report") {
    return { blocked: false, reason: "report computation" };
  }
  if (
    path === "/api/data-repair" &&
    body &&
    (body.preview === true || body.listChangesets === true || typeof body.restorePreview === "string")
  ) {
    return { blocked: false, reason: "doctor preview computation" };
  }

  return { blocked: true, reason: "mutation while previewing" };
}
