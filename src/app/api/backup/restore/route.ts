import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { authJson, getSessionUser } from "@/lib/auth";
import { backupCounts, currentCounts, restoreBackup, restoreWarnings, validateBackup } from "@/lib/backup";
import { recordImportHistory } from "@/lib/import-history";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/backup/restore — restore a backup file (admin only).
// Body: { backup, preview?, acknowledgeLoss? }.
//
// Two steps, and never silent:
// 1. Preview: { backup, preview: true } validates the file in full and
//    compares its counts with the install's, without writing anything.
//    A file that is not an Actus backup (wrong kind, version, or a
//    missing or malformed table) is refused outright.
// 2. Confirm: { backup, acknowledgeLoss? } runs the restore. When the
//    backup would remove data (fewer databases, rows, CRM records, or
//    an entity the install has, such as Entity 2 on a private install),
//    the call answers 400 with the warnings and the counts, and the
//    restore only runs when the caller repeats it with
//    acknowledgeLoss: true.
//
// The restore replaces every data table in one transaction. The restore
// itself is recorded in the import history (kind "restore") after the
// commit, so the history shows what was restored and when.
export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const body = (await request.json()) as { backup?: unknown; preview?: boolean; acknowledgeLoss?: boolean };
  const checked = validateBackup(body.backup);
  if (!checked.ok) {
    return jsonResponse({ error: "This file is not a valid Actus backup", errors: checked.errors }, 400);
  }
  const db = getDb();
  const current = await currentCounts(db);
  const incoming = backupCounts(checked.data);
  const warnings = restoreWarnings(current, incoming);
  if (body.preview) {
    return jsonResponse({ preview: true, current, backup: incoming, warnings });
  }
  if (warnings.length > 0 && !body.acknowledgeLoss) {
    return jsonResponse(
      { error: "This backup does not match the install", warnings, current, backup: incoming },
      400
    );
  }
  await restoreBackup(db, checked.data);
  const historyId = await recordImportHistory(db, {
    dbKey: "",
    kind: "restore",
    label: "Backup restore (" + checked.data.exportedAt.slice(0, 10) + ")",
    createdBy: session.name,
    status: "completed",
    rowsCreated: incoming.seedRows,
    rowsSkipped: 0,
    rowsInvalid: 0,
    duplicates: 0,
    snapshot: null,
    detail: `${incoming.databases} databases, ${incoming.seedRows} seeded rows, ${incoming.crmRecords} CRM records restored`,
  });
  return jsonResponse({ ok: true, historyId, restored: incoming, warnings });
}
