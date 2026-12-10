import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { listImportHistory } from "@/lib/import-history";

export const dynamic = "force-dynamic";

// GET /api/csv/history — past imports and restores, newest first.
// Optional ?dbKey= filters to one database. Each entry carries its
// outcome counts and whether it has a rollback snapshot.
export async function GET(request: Request) {
  const db = getDb();
  const url = new URL(request.url);
  const dbKey = url.searchParams.get("dbKey") || undefined;
  const entries = await listImportHistory(db, dbKey);
  return jsonResponse({ entries });
}
