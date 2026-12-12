// Redirects API (V3). Backs website:redirects and the middleware lookup.
// Builder B also writes rows here (wb-* ids); this API only ever creates
// wd-* rows, so the two writers never collide on an id.
//
//   GET  ?from=/old-plans -> { ok, redirect } | { ok, redirect: null }
//   GET                   -> { ok, redirects: [...] }
//   POST { from, to, type? } -> { ok, redirect } (type "301" default)
//   DELETE ?id=wd-rd-1    -> { ok: true }

import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { findRedirect, listRedirects, redirectValidationError, REDIRECTS_DB } from "@/lib/website/redirects";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const from = new URL(request.url).searchParams.get("from");
  if (from) {
    const redirect = await findRedirect(from);
    return jsonResponse({ ok: true, redirect });
  }
  return jsonResponse({ ok: true, redirects: await listRedirects() });
}

export async function POST(request: Request) {
  // Creating a redirect is an admin write: a valid MCP token or a
  // same-origin request from the admin UI. GET stays open: the middleware
  // looks redirects up server-side with no token and no Origin/Referer,
  // so gating GET would silently break every public redirect.
  try {
    await requireWebsiteAdminAuth(getDb(), request, "any");
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const body = (await request.json()) as { from?: string; to?: string; type?: string };
  const redirectError = redirectValidationError(body.from, body.to);
  if (redirectError) return jsonResponse({ error: redirectError }, 400);
  if (typeof body.from !== "string" || typeof body.to !== "string") {
    return jsonResponse({ error: "From and To must be paths starting with /" }, 400);
  }
  const type = body.type === "302" ? "302" : "301";
  const db = getDb();
  const id = "wd-rd-" + Date.now().toString(36);
  const cells: unknown[] = [id, body.from, body.to, type, "Active"];
  const pos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(REDIRECTS_DB) as { m: number };
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(REDIRECTS_DB, id, JSON.stringify(cells), pos.m + 1);
  return jsonResponse({ ok: true, redirect: { id, from: body.from, to: body.to, type, status: "Active" } });
}

export async function DELETE(request: Request) {
  // Deleting a redirect is an admin write: same gate as POST.
  try {
    await requireWebsiteAdminAuth(getDb(), request, "any");
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return jsonResponse({ error: "id required" }, 400);
  const db = getDb();
  const done = await db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run(REDIRECTS_DB, id);
  if (done.changes === 0) return jsonResponse({ error: "redirect not found" }, 404);
  return jsonResponse({ ok: true });
}
