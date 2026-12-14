// Website content item API (builder F): read, patch, trash (features 2, 9).
import { websiteDb, listSeedRows, getSeedRow, setSeedCell } from "@/lib/website/store";
import { trashItem } from "@/lib/website/content";
import { WEBSITE_DBS, type ContentKind } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { actorName } from "@/lib/audit";

export const dynamic = "force-dynamic";

const KIND_KEY: Record<string, string> = { pages: WEBSITE_DBS.pages, posts: WEBSITE_DBS.posts };

async function serialize(dbKey: string, id: string) {
  const db = await websiteDb();
  const table = await listSeedRows(db, dbKey);
  const row = table.rows.find((r) => r.id === id);
  if (!row) return null;
  const obj: Record<string, unknown> = { id: row.id };
  for (const c of table.cols) obj[c] = row.get(c);
  return obj;
}

export async function GET(_request: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await ctx.params;
  const dbKey = KIND_KEY[kind];
  if (!dbKey) return jsonResponse({ error: "unknown kind" }, 400);
  const row = await serialize(dbKey, id);
  if (!row) return jsonResponse({ error: "not found" }, 404);
  return jsonResponse({ ok: true, row });
}

export async function PATCH(request: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await ctx.params;
  const dbKey = KIND_KEY[kind];
  if (!dbKey) return jsonResponse({ error: "unknown kind" }, 400);
  const body = (await request.json()) as { fields?: Record<string, unknown>; author?: string };
  if (!body.fields || typeof body.fields !== "object") return jsonResponse({ error: "fields required" }, 400);
  const db = await websiteDb();
  const row = await getSeedRow(db, dbKey, id);
  if (!row) return jsonResponse({ error: "not found" }, 404);
  const author = actorName(
    await resolveActingUser(db, await getSessionUser(request), body.author),
    body.author
  );
  for (const [label, value] of Object.entries(body.fields)) {
    await setSeedCell(db, dbKey, id, label, value, author);
  }
  return jsonResponse({ ok: true, row: await serialize(dbKey, id) });
}

// DELETE trashes (feature 9): the row stays restorable. Permanent delete
// is deliberately not exposed here.
export async function DELETE(_request: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await ctx.params;
  const dbKey = KIND_KEY[kind];
  if (!dbKey) return jsonResponse({ error: "unknown kind" }, 400);
  const db = await websiteDb();
  if (!await trashItem(db, kind as ContentKind, id)) return jsonResponse({ error: "not found" }, 404);
  return jsonResponse({ ok: true, trashed: id });
}
