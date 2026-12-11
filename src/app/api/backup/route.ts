import { getDb } from "@/lib/db";
import { localToday } from "@/lib/crm-server";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import { logBackupDownloaded } from "@/lib/audit";
import {
  backupCounts,
  encryptBackup,
  recordBackupDownload,
  validateBackupPassphrase,
  exportBackup,
} from "@/lib/backup";
import versionInfo from "@/lib/version.json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/backup — download a backup of the whole install as JSON
// (admin only). The file holds every data table, so a private install's
// extra data (Entity 2, the BPIC workspace, private CRM records) is
// included automatically. Encrypted credentials and short-lived tokens
// are not in the file; see src/lib/backup.ts for the full list.
// The plain download is unencrypted: the /backup page warns about it
// and offers the encrypted download instead (POST below).
// POST /api/backup — the same download, with an optional passphrase.
// Body: { passphrase?: string }. With a passphrase (at least 8
// characters) the file is an encrypted envelope (scrypt + AES-256-GCM,
// SHA-256 checksum); without one it is the same plain JSON as GET.
// The download is logged in the audit trail either way, and recorded
// as a row in Backup and retention (Batch 5), which is the single
// source of truth for the last backup shown on /backup.
export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "backup", session.role, session.userId))) {
    return authJson({ error: "Backups are not visible for your role." }, 403);
  }
  const backup = await exportBackup(db);
  const name = "actus-backup-" + localToday() + ".json";
  await logBackupDownloaded(db, session.name, false, backupCounts(backup));
  // Record the download in Backup and retention, the single source of
  // truth for the last backup (Batch 5). Best effort: a recording
  // failure must never break the download.
  try {
    await recordBackupDownload(db, { name, sizeBytes: JSON.stringify(backup).length, actor: session.name });
  } catch {
    // The download still goes out; the audit log above already recorded it.
  }
  return new Response(JSON.stringify(backup, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="' + name + '"',
    },
  });
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "backup", session.role, session.userId))) {
    return authJson({ error: "Backups are not visible for your role." }, 403);
  }
  let body: { passphrase?: unknown };
  try {
    body = (await request.json()) as { passphrase?: unknown };
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const passphrase = typeof body.passphrase === "string" ? body.passphrase : "";
  if (passphrase !== "") {
    const problem = validateBackupPassphrase(passphrase);
    if (problem) return authJson({ error: problem }, 400);
  }
  const backup = await exportBackup(db);
  const counts = backupCounts(backup);
  if (passphrase === "") {
    const name = "actus-backup-" + localToday() + ".json";
    await logBackupDownloaded(db, session.name, false, counts);
    try {
      await recordBackupDownload(db, { name, sizeBytes: JSON.stringify(backup).length, actor: session.name });
    } catch {
      // The download still goes out; the audit log above already recorded it.
    }
    return new Response(JSON.stringify(backup, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="' + name + '"',
      },
    });
  }
  const envelope = encryptBackup(backup, passphrase, versionInfo.commit ?? versionInfo.version ?? "unknown");
  const name = "actus-backup-" + localToday() + ".encrypted.json";
  await logBackupDownloaded(db, session.name, true, counts);
  try {
    await recordBackupDownload(db, { name, sizeBytes: JSON.stringify(envelope).length, actor: session.name });
  } catch {
    // The download still goes out; the audit log above already recorded it.
  }
  return new Response(JSON.stringify(envelope, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="' + name + '"',
    },
  });
}
