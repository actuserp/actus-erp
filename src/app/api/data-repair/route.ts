// Batch 5 data repair (Dec 11, 2026).
//
// POST /api/data-repair applies the targeted repair from
// src/lib/data-repair.ts: pay-run nets and pay dates, the two duplicated
// pay periods, the missing pay stubs, role member counts, the current
// month's pipeline snapshot, and the two stale bug notes. Admin only.
// Body: { preview?: boolean }. With preview true the repair is computed
// but nothing is written. The repair is idempotent: on a healthy
// install it changes nothing and reports "Nothing to repair".
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { jsonResponse } from "@/lib/crm-server";
import { applyDataRepair, RepairPreviewChanged } from "@/lib/data-repair";
import { applyConversionRestore, listConversionChangesets, previewConversionRestore } from "@/lib/website/conversion-restore";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  let body: { preview?: unknown; previewToken?: unknown; restorePreview?: unknown; restoreChangesetId?: unknown; listChangesets?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }
  const db = getDb();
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
    return jsonResponse({ ok: true, ...preview });
  }
  if (typeof body.restoreChangesetId === "string" && body.restoreChangesetId) {
    const result = await applyConversionRestore(db, body.restoreChangesetId);
    if (!result) return jsonResponse({ ok: false, error: "Conversion change set not found." }, 404);
    return jsonResponse({ ok: true, ...result });
  }
  // Preview-bound repair (Codex finding, Dec 15, 2026): a real run
  // must carry the token from the exact preview the admin confirmed.
  const preview = body.preview === true;
  try {
    if (!preview && typeof body.previewToken !== "string") throw new RepairPreviewChanged();
    const report = preview
      ? await applyDataRepair(db, {actor: session.name, dryRun: true})
      : await applyDataRepair(db, {actor: session.name, previewToken: String(body.previewToken)});
    return jsonResponse({ ok: true, preview, ...report });
  } catch (err) {
    if (err instanceof RepairPreviewChanged || (err as { code?: string }).code === "40001") {
      return jsonResponse({ ok: false, error: "The repair preview changed since it was confirmed. Review the new preview before confirming again." }, 409);
    }
    console.error("Doctor repair failed", err);
    return jsonResponse({ ok: false, error: "Could not complete or verify Doctor repair. Refresh the preview and check the server logs." }, 500);
  }
}
