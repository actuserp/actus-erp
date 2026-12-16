// Website admin API: custom post types.
// GET  /api/website/post-types            -> { postTypes, databases }
// POST /api/website/post-types            -> designate a database
//   as a post type (or update one). Publish role only, and a
//   public type may only point at a content database on the
//   PUBLIC_POST_TYPE_DB_KEYS allowlist. Body: { id?, label, dbKey,
//   slugPattern, public?, singleTemplateId?, schema? }. The id is a wc-*
//   row id in website:post-types; a new one is generated when omitted.
//   A post type is a view over the database: no rows are copied.

import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";
import { getPostType, isPublicPostTypeDbKey, listDatabases, loadPostTypes } from "@/lib/website/post-types";
import { newWebsiteId, upsertWebsiteRow } from "@/lib/website/admin";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { getSeedRow, insertSeedRow, patchSeedCells } from "@/lib/website/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const db = getDb();
  try {
    await requireWebsiteAdminAuth(db, request, "any");
  } catch (err) {
    return websiteErrorResponse(err);
  }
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
  try {
    // Security review high 7: a post type defaults to Public and
    // types are global, so creating or changing one is a publish
    // action. Staff editors and draft-only MCP tokens cannot do
    // it; Admin/Manager sessions and publish tokens can.
    await requireWebsiteAdminAuth(getDb(), request, "publish");
  } catch (err) {
    return websiteErrorResponse(err);
  }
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
  const existing = await getSeedRow(db, "website:post-types", id);
  // A public type serves Active rows on the public site, so its
  // database must be a content database on the allowlist. A type
  // that already pointed at another database before the allowlist
  // may keep that exact target (so settings saves still work);
  // pointing it anywhere new, or making a new type public over an
  // operational database, is refused.
  const wantsPublic = body.public !== false;
  const grandfathered =
    existing !== null &&
    existing.get("Database") === body.dbKey &&
    String(existing.get("Public") || "Yes").toLowerCase() !== "no";
  if (wantsPublic && !isPublicPostTypeDbKey(body.dbKey) && !grandfathered) {
    return jsonResponse(
      {
        error:
          "A public post type can only publish a content database (website pages, posts, testimonials, FAQs, offers, case studies, portfolio, locations, store products, categories, tags, job postings, or referrals and reviews). " +
          body.dbKey +
          " holds operational records, so it can be a private post type only: set Public to No.",
      },
      403
    );
  }
  if (existing) {
    const patch: Record<string, unknown> = {
      "Post type": body.label.trim(),
      Database: body.dbKey,
      "Slug pattern": body.slugPattern,
      Public: body.public === false ? "No" : "Yes",
    };
    if (body.singleTemplateId !== undefined) patch["Single template"] = singleTemplateId;
    if (body.schema !== undefined) patch.Schema = schema;
    if (body.settings !== undefined) {
      // Merge, never replace: a save that only sets one setting
      // (for example the sidebar toggle) must not drop the others,
      // and a save that does not mention showInSidebar keeps the
      // user's sidebar choice exactly as it was.
      let current: Record<string, unknown> = {};
      try { current = JSON.parse(existing.get("Settings") || "{}") as Record<string, unknown>; } catch { current = {}; }
      patch.Settings = JSON.stringify({ ...current, ...body.settings });
    }
    await patchSeedCells(db, "website:post-types", id, patch);
  } else {
    await insertSeedRow(db, "website:post-types", [
      id, body.label.trim(), body.dbKey, body.slugPattern,
      body.public === false ? "No" : "Yes", singleTemplateId, schema,
      body.settings ? JSON.stringify(body.settings) : "",
    ]);
  }
  const postType = await getPostType(db, id);
  return jsonResponse({ ok: true, postType });
}
