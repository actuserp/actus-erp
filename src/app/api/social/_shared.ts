// Shared helpers for the social OAuth routes: base URL, CSRF state cookie,
// and the plain HTML pages shown when setup is incomplete or a step fails.
// No em dashes in user-facing copy; the middle dot separates items.

import crypto from "node:crypto";
import { generateSocialKey, getSocialKeyStatus } from "@/lib/social-crypto";

export function socialBaseUrl(): string {
  const base = (process.env.SOCIAL_BASE_URL ?? "").trim();
  if (base) return base.replace(/\/$/, "");
  return "http://localhost:3000";
}

export function linkedinConfigured(): boolean {
  return Boolean(process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET);
}

export function facebookConfigured(): boolean {
  return Boolean(process.env.FACEBOOK_APP_ID && process.env.FACEBOOK_APP_SECRET);
}

export function linkedinRedirectUri(): string {
  return `${socialBaseUrl()}/api/social/auth/linkedin/callback`;
}

export function facebookRedirectUri(): string {
  return `${socialBaseUrl()}/api/social/auth/facebook/callback`;
}

export const SOCIAL_STATE_COOKIE = "actus-social-state";

// Create a fresh CSRF state value and the Set-Cookie header that stores it
// for 10 minutes, httpOnly, scoped to the auth routes.
export function newState(author: string): { state: string; cookie: string } {
  const state = crypto.randomBytes(24).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ state, author })).toString("base64url");
  const cookie = `${SOCIAL_STATE_COOKIE}=${payload}; HttpOnly; Path=/api/social/auth; Max-Age=600; SameSite=Lax`;
  return { state, cookie };
}

// Read and validate the state cookie against the state query param.
// Returns the stored author value, or null when the cookie is missing,
// expired, malformed, or does not match (CSRF protection).
export function readState(request: Request, state: string | null): string | null {
  if (!state) return null;
  const cookieHeader = request.headers.get("cookie") ?? "";
  const match = cookieHeader.split(";").map((c) => c.trim()).find((c) => c.startsWith(SOCIAL_STATE_COOKIE + "="));
  if (!match) return null;
  try {
    const parsed = JSON.parse(Buffer.from(match.slice(SOCIAL_STATE_COOKIE.length + 1), "base64url").toString("utf8")) as {
      state?: string;
      author?: string;
    };
    if (parsed.state !== state) return null;
    return typeof parsed.author === "string" ? parsed.author : "";
  } catch {
    return null;
  }
}

export function clearStateCookie(): string {
  return `${SOCIAL_STATE_COOKIE}=; HttpOnly; Path=/api/social/auth; Max-Age=0; SameSite=Lax`;
}

export function htmlPage(title: string, body: string): Response {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>` +
      `<style>body{font-family:system-ui,sans-serif;max-width:560px;margin:80px auto;padding:0 20px;color:#222}` +
      `a{color:#0a66c2}</style></head><body><h1>${title}</h1>${body}</body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

export function redirectToErp(): Response {
  return new Response(null, { status: 302, headers: { Location: "/erp" } });
}

export function newConnectionId(network: string): string {
  return `sc-${network}-${crypto.randomUUID()}`;
}

// Key preflight for the connect flow. While the social key is ephemeral
// (development with no ACTUS_SOCIAL_KEY), a new connection must not be
// created: its token would not survive a restart, and the user would
// have to connect again with no warning. Returns the refusal page, or
// null when a connection may proceed. In production with no key this
// returns null and encrypting fails fast with its own clear error.
export function ephemeralKeyRefusal(): Response | null {
  if (!getSocialKeyStatus().ephemeral) return null;
  const freshKey = generateSocialKey();
  return htmlPage(
    "Set a persistent social key first",
    `<p>Actus cannot save this connection yet. ACTUS_SOCIAL_KEY is not set, so tokens are encrypted with a temporary key that is lost on restart. A connection made now would stop working the next time Actus restarts, and you would have to connect again.</p>` +
      `<p>Save this key as ACTUS_SOCIAL_KEY in .env.local, then restart Actus and connect again:</p>` +
      `<p><code>${freshKey}</code></p>` +
      `<p>The key status endpoint at <code>/api/social/key-status</code> reports whether a persistent key is configured, and mints a fresh key when it is not.</p>` +
      `<p><a href="/erp">Back to Actus</a></p>`
  );
}

export function isoInSeconds(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}
