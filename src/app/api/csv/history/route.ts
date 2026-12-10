import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { authJson, getSessionUser } from "@/lib/auth";
import { listImportHistory } from "@/lib/import-history";

export const dynamic = "force-dynamic";

// GET /api/csv/history — past imports and restores, newest first.
// Optional ?dbKey= filters to one database. Each entry carries its
// outcome counts and whether it has a rollback snapshot.
export async function GET(request: Request) {
  // Session gate (Dec 10, 2026, auth gaps): import history names who
  // imported what, so it needs a signed-in Active user. Any Active
  // role may read it; rollback itself stays admin-only.
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const url = new URL(request.url);
  const dbKey = url.searchParams.get("dbKey") || undefined;
  const entries = await listImportHistory(db, dbKey);
  return jsonResponse({ entries });
}
