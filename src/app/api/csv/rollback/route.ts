import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { authJson, getSessionUser } from "@/lib/auth";
import { logImportRolledBack } from "@/lib/audit";
import { getImportHistory, markImportRolledBack, restoreSnapshot } from "@/lib/import-history";

export const dynamic = "force-dynamic";

// POST /api/csv/rollback — undo one import. Body: { historyId }.
// Admin only: it rewrites a whole database. The import's snapshot is
// restored exactly (rows, custom values, record metadata), and the
// history row is marked rolled-back. A history row with no snapshot
// (a restore, or an import from before snapshots existed) cannot be
// rolled back this way and is refused.
export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const body = (await request.json()) as { historyId?: string };
  if (typeof body.historyId !== "string" || body.historyId === "") {
    return jsonResponse({ error: "historyId required" }, 400);
  }
  const db = getDb();
  const found = await getImportHistory(db, body.historyId);
  if (!found) return jsonResponse({ error: "import not found" }, 404);
  if (found.entry.status === "rolled-back") {
    return jsonResponse({ error: "this import was already rolled back" }, 400);
  }
  if (!found.snapshot) {
    return jsonResponse(
      { error: "this import has no snapshot, so it cannot be rolled back; restore from a backup instead" },
      400
    );
  }
  await restoreSnapshot(db, found.snapshot);
  await markImportRolledBack(db, body.historyId);
  await logImportRolledBack(db, session.name, found.entry.dbKey, found.entry.label, found.snapshot.rows.length);
  return jsonResponse({ ok: true, dbKey: found.entry.dbKey, rowsRestored: found.snapshot.rows.length });
}
