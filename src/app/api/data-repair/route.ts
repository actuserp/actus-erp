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
import { applyDataRepair } from "@/lib/data-repair";
import { createHash } from "node:crypto";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  let body: { preview?: unknown; previewToken?: unknown };
  try {
    body = (await request.json()) as { preview?: unknown; previewToken?: unknown };
  } catch {
    body = {};
  }
  const db = getDb();
  // Preview-bound repair (Codex finding, Dec 15, 2026): a real run
  // must carry the token from the exact preview the admin confirmed.
  // The token hashes the previewed items and counts; the run first
  // recomputes the preview and refuses with 409 when anything
  // changed since, so repair never applies items nobody saw.
  const tokenFor = (items: string[], counts: unknown) =>
    createHash("sha256").update(JSON.stringify({ items, counts })).digest("hex");
  if (body.preview === true) {
    const report = await applyDataRepair(db, { actor: session.name, dryRun: true });
    return jsonResponse({ ok: true, preview: true, previewToken: tokenFor(report.items, report.counts), ...report });
  }
  const fresh = await applyDataRepair(db, { actor: session.name, dryRun: true });
  if (typeof body.previewToken !== "string" || body.previewToken !== tokenFor(fresh.items, fresh.counts)) {
    return jsonResponse(
      { ok: false, preview: false, error: "The repair preview changed since it was confirmed. Review the fresh preview and run repair again.", items: fresh.items, counts: fresh.counts },
      409
    );
  }
  const report = await applyDataRepair(db, { actor: session.name, dryRun: false });
  return jsonResponse({ ok: true, preview: false, ...report });
}
