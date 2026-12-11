// Batch 5 (Dec 11, 2026).
//
// GET /api/backup/latest returns the most recent backup in Backup and
// retention, the single source of truth for the last backup shown on
// /backup. Admin only. Returns { latest: null } when no backup has
// been recorded yet.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import { jsonResponse } from "@/lib/crm-server";
import { latestBackup } from "@/lib/backup";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "backup", session.role, session.userId))) {
    return authJson({ error: "Backups are not visible for your role." }, 403);
  }
  return jsonResponse({ ok: true, latest: await latestBackup(db) });
}
