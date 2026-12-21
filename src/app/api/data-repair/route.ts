// Batch 5 data repair (Dec 11, 2026).
//
// POST /api/data-repair applies the targeted repair from
// src/lib/data-repair.ts: pay-run nets and pay dates, the two duplicated
// pay periods, the missing pay stubs, role member counts, the current
// month's pipeline snapshot, and the two stale bug notes. Admin only.
// Body: { preview?: boolean }. With preview true the repair is computed
// but nothing is written. The repair is idempotent: on a healthy
// install it changes nothing and reports "Nothing to repair".
//
// A02 gate (Dec 20, 2026): a real run must also carry the named
// preview hash (doctor-<12 hex> from the preview token) and confirm
// the named recorded backup, and that backup must be fresh
// (src/lib/doctor-gate.ts). The same gate binds conversion restore.
// Preview responses name the hash and the backup gate so the confirm
// dialog shows exactly what is being approved.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { jsonResponse, localToday } from "@/lib/crm-server";
import { applyDataRepair, RepairPreviewChanged } from "@/lib/data-repair";
import { latestBackup } from "@/lib/backup";
import {
  doctorApplyRefusal,
  doctorPreviewHash,
  doctorRestoreHash,
  evaluateDoctorBackupGate,
} from "@/lib/doctor-gate";
import { applyConversionRestore, listConversionChangesets, previewConversionRestore } from "@/lib/website/conversion-restore";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  let body: {
    preview?: unknown;
    previewToken?: unknown;
    previewHash?: unknown;
    backupConfirmed?: unknown;
    restorePreview?: unknown;
    restoreChangesetId?: unknown;
    restoreHash?: unknown;
    listChangesets?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }
  const db = getDb();
  const backupGate = evaluateDoctorBackupGate(await latestBackup(db), localToday());
  // Conversion rollback operator path (W4): list persisted change
  // sets, preview a restore, or apply it. Admin only, like repair.
  // Restore recomputes its plan at apply time and refuses rows
  // edited after conversion instead of overwriting them.
  if (body.listChangesets === true) {
    return jsonResponse({ ok: true, changesets: await listConversionChangesets(db) });
  }
  if (typeof body.restorePreview === "string" && body.restorePreview) {
    const preview = await previewConversionRestore(db, body.restorePreview);
    if (!preview) return jsonResponse({ ok: false, error: "Conversion change set not found." }, 404);
    return jsonResponse({
      ok: true,
      ...preview,
      restoreHash: doctorRestoreHash(preview.changeset.id, preview.plan.lines),
      backupGate,
    });
  }
  if (typeof body.restoreChangesetId === "string" && body.restoreChangesetId) {
    const preview = await previewConversionRestore(db, body.restoreChangesetId);
    if (!preview) return jsonResponse({ ok: false, error: "Conversion change set not found." }, 404);
    const expectedHash = doctorRestoreHash(preview.changeset.id, preview.plan.lines);
    if (body.restoreHash !== expectedHash) {
      return jsonResponse(
        { ok: false, error: "The restore preview changed since it was confirmed. Preview the restore again and confirm the named hash.", restoreHash: expectedHash, backupGate },
        409
      );
    }
    if (!backupGate.satisfied) return jsonResponse({ ok: false, error: backupGate.reason, backupGate }, 409);
    if (body.backupConfirmed !== true) {
      return jsonResponse({ ok: false, error: "Confirm the named backup in the restore dialog before restoring.", backupGate }, 409);
    }
    const result = await applyConversionRestore(db, body.restoreChangesetId);
    if (!result) return jsonResponse({ ok: false, error: "Conversion change set not found." }, 404);
    return jsonResponse({ ok: true, ...result, restoreHash: expectedHash, backupGate });
  }
  // Preview-bound repair (Codex finding, Dec 15, 2026): a real run
  // must carry the token from the exact preview the admin confirmed.
  const preview = body.preview === true;
  try {
    if (!preview) {
      const refusal = doctorApplyRefusal({
        previewToken: body.previewToken,
        previewHash: body.previewHash,
        backupConfirmed: body.backupConfirmed,
        gate: backupGate,
      });
      if (refusal) return jsonResponse({ ok: false, error: refusal, backupGate }, 409);
    }
    const report = preview
      ? await applyDataRepair(db, {actor: session.name, dryRun: true})
      : await applyDataRepair(db, {actor: session.name, previewToken: String(body.previewToken)});
    return jsonResponse({
      ok: true,
      preview,
      ...report,
      previewHash: doctorPreviewHash(report.previewToken),
      backupGate,
    });
  } catch (err) {
    if (err instanceof RepairPreviewChanged || (err as { code?: string }).code === "40001") {
      return jsonResponse({ ok: false, error: "The repair preview changed since it was confirmed. Review the new preview before confirming again." }, 409);
    }
    console.error("Doctor repair failed", err);
    return jsonResponse({ ok: false, error: "Could not complete or verify Doctor repair. Refresh the preview and check the server logs." }, 500);
  }
}
