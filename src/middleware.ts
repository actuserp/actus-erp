// Route enforcement (Dec 9, 2026, Supabase Auth migration).
//
// Two jobs, in order:
//   1. Auth gate. Every /api/* route except the exempt list below,
//      and every /erp/* page, requires a valid Supabase session.
//      Unauthenticated API calls get 401 JSON; unauthenticated /erp
//      page visits redirect to /erp, which is the login screen.
//      The session check is a Supabase Auth getUser() on the request
//      cookies (via @supabase/ssr); the full profile check (matching
//      users:users row, Active status) happens in getSessionUser on
//      the API layer, because middleware runs on the Edge and cannot
//      open the Postgres pool.
//   2. Website redirects. Every public page request is checked
//      against website:redirects through the redirects API; an Active
//      row sends a 301 (or 302) instead of a 404. A failed lookup
//      never blocks the page.
//
// Exempt from the gate (each has its own credential or is public by
// design; see the notes on each entry in isPublicApi):
//   /api/auth/*, /api/mcp, /api/website/redirects, /api/website/preview,
//   /api/website/portal, /api/website/query (GET), /api/website/search
//   (GET, public scope only), /api/website/forms/*/submit (POST),
//   /api/website/newsletter (POST), /api/stripe/webhook (POST),
//   /api/esign/view + /api/esign/sign + /api/esign/decline
//   (POST, signing-link token),
//   /api/uploads/* (GET, public media), /api/docs (GET, allowlisted
//   repo doc), /api/demo (GET), /api/social/auth/* (OAuth start and
//   callback), /api/onboarding (first-run wizard, gated in the
//   handler), /api/waitlist (POST joins the public waitlist; GET is
//   admin only in the handler), /api/social/tick
//   and /api/automations/tick (each validates CRON_SECRET itself).
// Plus a Bearer <redacted> pass-through (Dec 10, 2026, item 2): a request to a
// website REST route that validates its own MCP Bearer <redacted> token
// (WEBSITE_BEARER_ROUTES below) passes the gate when it carries an
// Authorization: Bearer <redacted> header, and the route handler is the gate.
// Requests without a Bearer <redacted> still need a session.
//
// /erp itself is the login screen (the client-side gate renders the
// login/setup screens there), so only /erp/<subpath> is gated, never
// /erp. The public website (src/app/site/*) is never gated; only the
// redirect lookup runs for it.

import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};

function isSecureRequest(request: NextRequest): boolean {
  if (process.env.NODE_ENV === "production") return true;
  if (request.nextUrl.protocol === "https:") return true;
  return request.headers.get("x-forwarded-proto") === "https";
}

// Website REST routes whose handlers validate an MCP Bearer <redacted> token
// themselves (requireWebsiteAuth / requireWebsiteAdminAuth in
// src/lib/website.ts). /api/website/preview and /api/website/redirects
// are already public, so they are not listed here.
const WEBSITE_BEARER_ROUTES = [
  "/api/website/backup",
  "/api/website/forms",
  "/api/website/media",
  "/api/website/menus",
  "/api/website/pages",
  "/api/website/posts",
  "/api/website/publish",
  "/api/website/revisions",
  "/api/website/seo",
  "/api/website/settings",
  "/api/website/templates",
];

/** True when the path is (or sits under) a website REST route that validates its own Bearer <redacted> token. */
function isWebsiteBearerRoute(path: string): boolean {
  return WEBSITE_BEARER_ROUTES.some((p) => path === p || path.startsWith(p + "/"));
}

/** True when the request carries an Authorization: Bearer <redacted> header (any value; the handler validates it). */
function hasBearerToken(request: NextRequest): boolean {
  const header = request.headers.get("authorization");
  return !!header && header.toLowerCase().startsWith("bearer ");
}

/** True for API paths that are public by design or carry their own credential. */
function isPublicApi(request: NextRequest): boolean {
  const path = request.nextUrl.pathname;
  const method = request.method;
  if (path === "/api/auth" || path.startsWith("/api/auth/")) return true;
  // Own token auth (per-connection Bearer token for writes; read-only
  // tools are open by design).
  if (path === "/api/mcp" || path.startsWith("/api/mcp/")) return true;
  // The redirect lookup this middleware itself performs (GET), and
  // its POST/DELETE writes carry their own admin gate.
  if (path === "/api/website/redirects") return true;
  // GET validates a preview token; POST mints one behind the internal
  // website-admin gate (MCP token or same-origin admin UI).
  if (path === "/api/website/preview") return true;
  // Token-gated customer portal link.
  if (path === "/api/website/portal") return true;
  // Public site AJAX: taxonomy filtering on live content.
  if (path === "/api/website/query" && method === "GET") return true;
  // Public site search. scope=admin scans everything (including
  // drafts) and stays gated; anything else is live-only by design.
  if (path === "/api/website/search" && method === "GET") {
    return request.nextUrl.searchParams.get("scope") !== "admin";
  }
  // Public website form submissions and newsletter signups.
  if (/^\/api\/website\/forms\/[^/]+\/submit$/.test(path) && method === "POST") return true;
  if (path === "/api/website/newsletter" && method === "POST") return true;
  // Stripe verifies the webhook signature itself.
  if (path === "/api/stripe/webhook" && method === "POST") return true;
  // Plaid verifies the webhook signature itself (ES256 JWT in the
  // Plaid-Verification header). Same shape as the Stripe webhook:
  // the signature is the credential, and an unverified call runs
  // nothing.
  if (path === "/api/plaid/webhook" && method === "POST") return true;
  // Cron routes: each validates CRON_SECRET itself (x-cron-secret
  // header or Authorization: Bearer), so the session gate would block
  // the scheduler outright. Vercel Cron sends no session cookies and
  // no sign-in exists for it; the secret is the credential. Added Dec
  // 10, 2026 (auth gaps): before this, the Dec 9 migration's gate
  // 401'd every scheduled tick, so scheduled publishing and the
  // automation tick never ran on a hosted deploy.
  if (path === "/api/social/tick" || path === "/api/automations/tick") return true;
  // Public signing links: the envelope token is the credential.
  if ((path === "/api/esign/view" || path === "/api/esign/sign" || path === "/api/esign/decline") && method === "POST") return true;
  // Public invite links: the invite token is the credential. Only
  // the view and accept calls are public. Invite management under
  // /api/invites stays behind the session gate and its admin check.
  if ((path === "/api/invites/view" || path === "/api/invites/accept") && method === "POST") return true;
  // Public media files.
  if (path.startsWith("/api/uploads/") && method === "GET") return true;
  // Allowlisted repo doc (mcp.md) for the in-app doc viewer.
  if (path === "/api/docs" && method === "GET") return true;
  // Demo catalogue (GET). POST loads demo data and stays gated.
  if (path === "/api/demo" && method === "GET") return true;
  // Social OAuth: the start route only redirects to the provider, and
  // the callback validates the state cookie and exchanges the code.
  if (path.startsWith("/api/social/auth/")) return true;
  // First-run company onboarding wizard. It runs before any login can
  // exist on a fresh install, so gating it would brick first-run;
  // apply-start is first-run-only by design and refuses once the
  // profile is done.
  if (path === "/api/onboarding" || path.startsWith("/api/onboarding/")) return true;
  // Public waitlist join from the landing page. The GET list checks
  // for a signed-in admin in its handler.
  if (path === "/api/waitlist" && method === "POST") return true;
  return false;
}

/** The Supabase user for this request, or null. Fails closed (null) when Supabase is not configured. */
async function getMiddlewareUser(request: NextRequest, response: NextResponse) {
  // Same fallback as src/lib/auth.ts supabaseEnv(), inlined here because
  // middleware runs in the Edge runtime and auth.ts imports node:crypto.
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    console.error("[middleware] Supabase Auth is not configured: set SUPABASE_URL and SUPABASE_ANON_KEY (or NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY).");
    return null;
  }
  const secure = isSecureRequest(request);
  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (cookiesToSet) => {
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, { ...options, secure });
        }
      },
    },
  });
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return data.user;
}

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;

  // --- Auth gate: protected API routes and /erp pages. ---
  if (path === "/api" || path.startsWith("/api/")) {
    if (!isPublicApi(request)) {
      // Bearer-token REST: a website write route that validates an MCP
      // Bearer <redacted> token itself lets the request through, and the
      // handler is the gate (401 for an unknown token, 403 for the wrong
      // scope). Without a Bearer <redacted> the session gate below still
      // applies. Added Dec 10, 2026 (item 2): the Dec 9 Supabase Auth
      // migration had gated these routes behind a session, which broke
      // the REST API for MCP-token holders (Claude Desktop and other
      // clients write over REST with a token and no sign-in) and broke
      // the MCP write smoke test's REST checks.
      if (isWebsiteBearerRoute(path) && hasBearerToken(request)) {
        return NextResponse.next();
      }
      const response = NextResponse.next();
      const user = await getMiddlewareUser(request, response);
      if (!user) {
        return NextResponse.json({ error: "Not signed in" }, { status: 401 });
      }
      return response;
    }
    return NextResponse.next();
  }
  if (path.startsWith("/erp/")) {
    const response = NextResponse.next();
    const user = await getMiddlewareUser(request, response);
    if (!user) {
      return NextResponse.redirect(new URL("/erp", request.url));
    }
    return response;
  }

  // Carry the pathname to not-found boundaries (W5) so a missing
  // staging/public route can render that site's branded 404 design
  // with a real HTTP 404.
  const nextWithPath = () => {
    const headers = new Headers(request.headers);
    headers.set("x-actus-pathname", path);
    return NextResponse.next({ request: { headers } });
  };
  if (path.startsWith("/website-preview/") || path === "/site" || path.startsWith("/site/")) {
    try {
      const lookup = new URL("/api/website/redirects", request.url);
      lookup.searchParams.set("from", path);
      const res = await fetch(lookup, { headers: { accept: "application/json" } });
      if (res.ok) {
        const data = (await res.json()) as { redirect?: { to: string; type: string } | null };
        if (data.redirect) {
          const to = data.redirect.to.startsWith("/") ? new URL(data.redirect.to, request.url) : data.redirect.to;
          return NextResponse.redirect(to, data.redirect.type === "302" ? 302 : 301);
        }
      }
    } catch { /* a failed lookup never blocks the page */ }
    return nextWithPath();
  }

  // --- Public pages: website redirects before 404. ---
  // App pages (/erp, /onboarding, /invite, /waitlist) are not
  // public site pages; the redirect table has nothing for them.
  if (path === "/" || path === "/erp" || path.startsWith("/erp/") || path.startsWith("/onboarding") || path.startsWith("/invite/") || path.startsWith("/waitlist")) {
    return NextResponse.next();
  }
  try {
    const lookup = new URL("/api/website/redirects", request.url);
    lookup.searchParams.set("from", path);
    const res = await fetch(lookup, { headers: { accept: "application/json" } });
    if (!res.ok) return NextResponse.next();
    const data = (await res.json()) as { redirect?: { to: string; type: string } | null };
    if (!data.redirect) return NextResponse.next();
    const to = data.redirect.to.startsWith("/") ? new URL(data.redirect.to, request.url) : data.redirect.to;
    return NextResponse.redirect(to, data.redirect.type === "302" ? 302 : 301);
  } catch {
    return NextResponse.next();
  }
}
