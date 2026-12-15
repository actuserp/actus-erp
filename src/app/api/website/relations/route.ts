// Relation resolver API (V3).
//   GET ?dbKey=projects:projects&rowId=pj1
//     -> { ok, dbKey, rowId, fields: [{ columnId, label, targetDbKey,
//          items: [{ dbKey, id, title, url }] }] }

import { jsonResponse } from "@/lib/crm-server";
import { resolveRelations } from "@/lib/website/relations";
import { getDb } from "@/lib/db";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { authorizeRow } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const dbKey = params.get("dbKey");
  const rowId = params.get("rowId");
  if (!dbKey || !rowId) return jsonResponse({ error: "dbKey and rowId required" }, 400);
  try {
    const { editor } = await requireWebsiteAdminAuth(getDb(), request, "any");
    await authorizeRow(getDb(), editor, dbKey, rowId);
  } catch (err) {
    return websiteErrorResponse(err);
  }
  return jsonResponse({ ok: true, dbKey, rowId, fields: await resolveRelations(dbKey, rowId) });
}
