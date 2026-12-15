// Website admin API: custom post types.
// GET  /api/website/post-types            -> { postTypes, databases }
// POST /api/website/post-types            -> designate any Actus database
//   as a post type (or update one). Body: { id?, label, dbKey,
//   slugPattern, public?, singleTemplateId?, schema? }. The id is a wc-*
//   row id in website:post-types; a new one is generated when omitted.
//   A post type is a view over the database: no rows are copied.

import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";
import { getPostType, listDatabases, loadPostTypes } from "@/lib/website/post-types";
import { newWebsiteId, upsertWebsiteRow } from "@/lib/website/admin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const db = getDb();
  const id = new URL(request.url).searchParams.get("id");
  const postTypes = await loadPostTypes(db);
  if (id) {
    const one = postTypes.find((p) => p.id === id);
    if (!one) return jsonResponse({ error: "unknown post type" }, 404);
    return jsonResponse({ ok: true, postType: one });
  }
  return jsonResponse({ ok: true, postTypes, databases: await listDatabases(db) });
}

export async function POST(request: Request) {
  const body = (await request.json()) as {
    id?: string;
    label?: string;
    dbKey?: string;
    slugPattern?: string;
    public?: boolean;
    singleTemplateId?: string | null;
    schema?: string | null;
    settings?: Record<string, unknown>;
  };
  if (typeof body.label !== "string" || !body.label.trim()) return jsonResponse({ error: "label required" }, 400);
  if (typeof body.dbKey !== "string" || !body.dbKey) return jsonResponse({ error: "dbKey required" }, 400);
  if (typeof body.slugPattern !== "string" || !body.slugPattern.includes(":slug")) {
    return jsonResponse({ error: "slugPattern must contain :slug, e.g. /jobs/:slug" }, 400);
  }
  const db = getDb();
  if (!await parseDbKey(db, body.dbKey)) return jsonResponse({ error: "unknown database: " + body.dbKey }, 404);
  const id = typeof body.id === "string" && body.id ? body.id : newWebsiteId("wc-pt");
  if (!id.startsWith("wc-")) return jsonResponse({ error: "post type ids are prefixed wc-" }, 400);
  const singleTemplateId = typeof body.singleTemplateId === "string" ? body.singleTemplateId : "";
  const schema = typeof body.schema === "string" ? body.schema : "";
  await db.exec("BEGIN");
  try {
    await upsertWebsiteRow(db, "website:post-types", id, [
      id,
      body.label.trim(),
      body.dbKey,
      body.slugPattern,
      body.public === false ? "No" : "Yes",
      singleTemplateId,
      schema,
      body.settings ? JSON.stringify(body.settings) : "",
    ]);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const postType = await getPostType(db, id);
  return jsonResponse({ ok: true, postType });
}
