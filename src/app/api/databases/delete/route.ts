import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { deleteDatabase, isCoreCrmDbKey } from "@/lib/delete-database";

export const dynamic = "force-dynamic";

// Delete a whole database. The shared path lives in
// src/lib/delete-database.ts so deleting a custom database tab with
// its data runs exactly the same transaction.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string };
  if (typeof body.dbKey !== "string" || !body.dbKey.trim()) {
    return jsonResponse({ error: "dbKey required" }, 400);
  }
  const dbKey = body.dbKey.trim();
  if (isCoreCrmDbKey(dbKey)) {
    return jsonResponse({ error: "The core CRM databases cannot be deleted." }, 400);
  }
  try {
    const out = await deleteDatabase(getDb(), dbKey);
    return jsonResponse({ ok: true, dbKey: out.dbKey, deletedSearches: out.deletedSearches });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not delete the database.";
    return jsonResponse({ error: message }, message === "unknown database" ? 404 : 400);
  }
}
