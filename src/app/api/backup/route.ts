import { getDb } from "@/lib/db";
import { localToday } from "@/lib/crm-server";
import { authJson, getSessionUser } from "@/lib/auth";
import { exportBackup } from "@/lib/backup";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/backup — download a backup of the whole install as JSON
// (admin only). The file holds every data table, so a private install's
// extra data (Entity 2, the BPIC workspace, private CRM records) is
// included automatically. Encrypted credentials and short-lived tokens
// are not in the file; see src/lib/backup.ts for the full list.
export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const db = getDb();
  const backup = await exportBackup(db);
  const name = "actus-backup-" + localToday() + ".json";
  return new Response(JSON.stringify(backup, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="' + name + '"',
    },
  });
}
