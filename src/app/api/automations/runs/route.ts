import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { getAutomationRuns } from "@/lib/automation";

export const dynamic = "force-dynamic";

// The automation run log: most recent first, for debugging rules and
// proving a rule ran. Optional ?limit=N, default 50.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") ?? 50) || 50));
  const db = getDb();
  return jsonResponse({ ok: true, runs: await getAutomationRuns(db, limit) });
}
