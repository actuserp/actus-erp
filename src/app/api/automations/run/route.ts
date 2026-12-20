import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { runRuleNow } from "@/lib/automation";
import { isResponse, requirePermission } from "@/lib/route-auth";

export const dynamic = "force-dynamic";

// Run one automation rule on demand ("Run now" in the table). The rule
// runs even when its trigger would not fire, so this is the way to test a
// rule and to catch up a missed run. A rule marked Off does not run.
export async function POST(request: Request) {
  // A03 matrix: running a rule writes records, so Viewer and
  // Contractor are refused and the business is server-resolved.
  const gate = await requirePermission(request, { action: "update", resource: "records" });
  if (isResponse(gate)) return gate;
  const body = (await request.json()) as {
    ruleId?: string;
    db?: string;
    dbKey?: string;
    rowId?: string;
  };
  if (typeof body.ruleId !== "string" || !body.ruleId) {
    return jsonResponse({ error: "ruleId required" }, 400);
  }
  const db = getDb();
  const result = await runRuleNow(db, body.ruleId, {
    db: body.db,
    dbKey: body.dbKey,
    rowId: body.rowId,
  });
  return jsonResponse({ ok: result.ok, result, effects: result.effects });
}
