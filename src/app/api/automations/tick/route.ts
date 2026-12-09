import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { tickAutomations } from "@/lib/automation";

export const dynamic = "force-dynamic";

// Evaluate the time-based rules: overdue invoices, low stock, the weekly
// digest. This is a cron route, not a page-load hook: Vercel Cron calls
// it on a schedule, sending the CRON_SECRET as the x-cron-secret header.
// Every action is deduped to once per day per target, so repeated ticks
// are harmless. Without CRON_SECRET set, or with a wrong secret, the
// route answers 401 and runs nothing.
function cronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = request.headers.get("x-cron-secret");
  if (!given) return false;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(secret, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  if (!cronAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);
  const db = getDb();
  const results = await tickAutomations(db);
  const effects = results.flatMap((r) => r.effects);
  return jsonResponse({ ok: true, results, effects });
}
