// Website content item API: editor-only read, patch, trash.
// F04: foreign rows refuse with no content, patches touch only named
// cells, ownership cells (Site, Entity) cannot move through here,
// bodies validate strictly, and a stale revision refuses.
import { websiteDb, patchSeedCells } from "@/lib/website/store";
import { trashItem } from "@/lib/website/content";
import { WEBSITE_DBS, type ContentKind } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";
import { assertFreshRevision, authorizeRow, requireWebsiteEditor, revisionOf } from "@/lib/website/access";
import { validatePuckDataStrict } from "@/lib/website/puck-data";

export const dynamic = "force-dynamic";

const KIND_KEY: Record<string, string> = { pages: WEBSITE_DBS.pages, posts: WEBSITE_DBS.posts };
const PROTECTED = new Set(["Entity", "Site", "Preview token"]);

function fail(err: unknown) {
  const e = err as { status?: number; message?: string };
  return jsonResponse({ ok: false, error: e.message ?? "Request failed" }, e.status ?? 500);
}

export async function GET(request: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await ctx.params;
  const dbKey = KIND_KEY[kind];
  if (!dbKey) return jsonResponse({ error: "unknown kind" }, 400);
  const db = await websiteDb();
  try {
    const editor = await requireWebsiteEditor(db, request, { scope: "read" });
    const row = await authorizeRow(db, editor, dbKey, id);
    const obj: Record<string, unknown> = { id: row.id, revision: revisionOf(row.get("Body")) };
    for (const c of row.cols) if (c !== "Preview token") obj[c] = row.get(c);
    return jsonResponse({ ok: true, row: obj });
  } catch (err) {
    return fail(err);
  }
}

export async function PATCH(request: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await ctx.params;
  const dbKey = KIND_KEY[kind];
  if (!dbKey) return jsonResponse({ error: "unknown kind" }, 400);
  const body = (await request.json()) as { fields?: Record<string, unknown>; revision?: string };
  if (!body.fields || typeof body.fields !== "object") return jsonResponse({ error: "fields required" }, 400);
  const db = await websiteDb();
  try {
    const editor = await requireWebsiteEditor(db, request, { scope: kind as ContentKind });
    const row = await authorizeRow(db, editor, dbKey, id);
    assertFreshRevision(row.get("Body"), body.revision);
    const patch: Record<string, unknown> = {};
    for (const [label, value] of Object.entries(body.fields)) {
      if (PROTECTED.has(label)) {
        if (String(value ?? "") !== row.get(label)) {
          return jsonResponse({ error: `${label} cannot change here.` }, 403);
        }
        continue;
      }
      if (!row.cols.includes(label)) return jsonResponse({ error: `unknown field: ${label}` }, 400);
      if (label === "Body" && typeof value === "string" && value.trim()) {
        let parsed: unknown;
        try { parsed = JSON.parse(value); } catch { return jsonResponse({ error: "Body must be Puck JSON." }, 400); }
        const check = validatePuckDataStrict(parsed);
        if (check.errors.length) return jsonResponse({ error: check.errors.join(" ") }, 400);
      }
      patch[label] = value;
    }
    if (Object.keys(patch).length) await patchSeedCells(db, dbKey, id, patch, editor.name);
    const next = await authorizeRow(db, editor, dbKey, id);
    const obj: Record<string, unknown> = { id: next.id, revision: revisionOf(next.get("Body")) };
    for (const c of next.cols) if (c !== "Preview token") obj[c] = next.get(c);
    return jsonResponse({ ok: true, row: obj });
  } catch (err) {
    return fail(err);
  }
}

// DELETE trashes: the row stays restorable.
export async function DELETE(request: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await ctx.params;
  const dbKey = KIND_KEY[kind];
  if (!dbKey) return jsonResponse({ error: "unknown kind" }, 400);
  const db = await websiteDb();
  try {
    const editor = await requireWebsiteEditor(db, request, { scope: kind as ContentKind });
    await authorizeRow(db, editor, dbKey, id);
    if (!await trashItem(db, kind as ContentKind, id)) return jsonResponse({ error: "not found" }, 404);
    return jsonResponse({ ok: true, trashed: id });
  } catch (err) {
    return fail(err);
  }
}
