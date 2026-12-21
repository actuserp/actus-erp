// Typed wrapper over preview-policy.js, the single classifier shared
// by crm-app.js (plain JS) and the standalone staff pages. See that
// file for the audit and the allowlist reasoning.
import * as core from "./preview-policy.js";

export const PREVIEW_BLOCKED_ERROR: string = core.PREVIEW_BLOCKED_ERROR;
export const PREVIEW_STORAGE_KEY: string = core.PREVIEW_STORAGE_KEY;

export type PreviewDecision = { blocked: boolean; reason: string };

export function previewMutationDecision(input: {
  method?: string;
  url: string;
  body?: unknown;
}): PreviewDecision {
  return core.previewMutationDecision(input) as PreviewDecision;
}

/** The previewed user's name from local storage, or null. Client only. */
export function previewUserNameClient(): string | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage.getItem(PREVIEW_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function isPreviewingClient(): boolean {
  return previewUserNameClient() !== null;
}

/**
 * fetch() for staff surfaces: identical to fetch outside preview;
 * inside preview a blocked mutation never leaves the browser and
 * resolves to a 403 JSON response callers already handle as an
 * error, so no caller can mistake it for a saved change.
 */
export async function guardedFetch(input: string, init?: RequestInit): Promise<Response> {
  if (isPreviewingClient()) {
    const decision = previewMutationDecision({
      method: init?.method,
      url: input,
      body: init?.body,
    });
    if (decision.blocked) {
      return new Response(
        JSON.stringify({ ok: false, error: PREVIEW_BLOCKED_ERROR, previewBlocked: true }),
        { status: 403, headers: { "Content-Type": "application/json" } }
      );
    }
  }
  return fetch(input, init);
}
