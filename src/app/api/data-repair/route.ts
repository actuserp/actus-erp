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

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  let body: { preview?: unknown };
  try {
    body = (await request.json()) as { preview?: unknown };
  } catch {
    body = {};
  }
  const db = getDb();
  const report = await applyDataRepair(db, { actor: session.name, dryRun: body.preview === true });
  return jsonResponse({ ok: true, preview: body.preview === true, ...report });
}
