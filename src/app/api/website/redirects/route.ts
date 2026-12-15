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
import { entityTag } from "@/lib/website/access";
import { getSeedRow, insertSeedRow, listSeedRowMetadata } from "@/lib/website/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const from = new URL(request.url).searchParams.get("from");
  if (from) {
    const redirect = await findRedirect(from);
    return jsonResponse({ ok: true, redirect });
  }
  const meta = await listSeedRowMetadata(getDb(), REDIRECTS_DB);
  const own = new Set(meta.rows.filter((r) => !r.get("Entity") || entityTag(r.get("Entity")) === editor.entity).map((r) => r.id));
  return jsonResponse({ ok: true, redirects: (await listRedirects()).filter((r) => own.has(r.id)) });
}

export async function POST(request: Request) {
  // Creating a redirect is an admin write: a valid MCP token or a
  // same-origin request from the admin UI. GET stays open: the middleware
  // looks redirects up server-side with no token and no Origin/Referer,
  // so gating GET would silently break every public redirect.
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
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
  const meta = await listSeedRowMetadata(db, REDIRECTS_DB);
  const cells: unknown[] = [id, body.from, body.to, type, "Active"];
  if (meta.cols.includes("Entity")) cells[meta.cols.indexOf("Entity") + 1] = editor.entity;
  await insertSeedRow(db, REDIRECTS_DB, cells, editor.name);
  return jsonResponse({ ok: true, redirect: { id, from: body.from, to: body.to, type, status: "Active" } });
}

export async function DELETE(request: Request) {
  // Deleting a redirect is an admin write: same gate as POST.
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return jsonResponse({ error: "id required" }, 400);
  const db = getDb();
  const row = await getSeedRow(db, REDIRECTS_DB, id);
  if (row?.get("Entity") && entityTag(row.get("Entity")) !== editor.entity) {
    return jsonResponse({ error: "You do not have access to that business." }, 403);
  }
  const done = await db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run(REDIRECTS_DB, id);
  if (done.changes === 0) return jsonResponse({ error: "redirect not found" }, 404);
  return jsonResponse({ ok: true });
}
