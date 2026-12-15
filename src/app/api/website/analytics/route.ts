// Website builder API: analytics (features 49, 50).
// GET ?view=summary | search — dashboard aggregates and search analytics.
// POST { kind: "pageview" | "form-submit" | "search", ... } — event ingest
// used by the staging preview and the public search page.
import { NextResponse } from "next/server";
import { analyticsSummary, logSearch, searchAnalytics, trackEvent } from "@/lib/website/analytics";
import { getDb } from "@/lib/db";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { publicSiteForRequest } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireWebsiteAdminAuth(getDb(), request, "any");
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const view = new URL(request.url).searchParams.get("view") ?? "summary";
  if (view === "search") return NextResponse.json({ ok: true, searches: await searchAnalytics() });
  return NextResponse.json({ ok: true, summary: await analyticsSummary() });
}

export async function POST(request: Request) {
  const body = (await request.json()) as {
    kind?: string;
    page?: string;
    path?: string;
    source?: string;
    query?: string;
    results?: number;
    site?: string;
  };
  const site = await publicSiteForRequest(getDb(), request);
  if (!site) return NextResponse.json({ ok: false, error: "site not found" }, { status: 404 });
  if (body.kind === "search") {
    if (!body.query) return NextResponse.json({ ok: false, error: "query required" }, { status: 400 });
    await logSearch(body.query, body.results ?? 0, site.name);
    return NextResponse.json({ ok: true });
  }
  if (body.kind === "pageview" || body.kind === "form-submit") {
    await trackEvent(body.kind === "pageview" ? "Page view" : "Form submit", body.page ?? "", body.path ?? "/", body.source ?? "Direct");
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ ok: false, error: "Unknown kind" }, { status: 400 });
}
