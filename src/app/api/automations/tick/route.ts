import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { retryPendingRefunds } from "@/lib/refund-recovery";
import { tickAutomations } from "@/lib/automation";

export const dynamic = "force-dynamic";

// Evaluate the time-based rules: overdue invoices, low stock, the weekly
// digest. This is a cron route, not a page-load hook: Vercel Cron calls
// it on a schedule, sending the CRON_SECRET as the Authorization Bearer
// token. A manual or external caller may send the same secret as the
// x-cron-secret header instead.
// Vercel Cron triggers GET requests, so GET is the scheduled entry point;
// POST is kept as well for a manual or external run. Both methods share
// the authorization check below.
// Every action is deduped to once per day per target, so repeated ticks
// are harmless. Without CRON_SECRET set, or with a wrong secret, the
// route answers 401 and runs nothing.
//
// NOTE (Dec 10, 2026, auth gaps): the route used to accept only
// x-cron-secret, which Vercel Cron never sends, and the middleware
// session gate blocked the cron outright because the route was not
// exempt. Both are fixed here: the route accepts either header form,
// and the middleware exempts the tick paths because the route validates
// CRON_SECRET itself (same shape as the Stripe webhook exemption).
function cronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const b = Buffer.from(secret, "utf8");
  const matches = (given: string | null): boolean => {
    if (!given) return false;
    const a = Buffer.from(given, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  };
  // Vercel Cron: Authorization: Bearer <CRON_SECRET>.
  const bearer = request.headers.get("authorization");
  if (bearer && bearer.toLowerCase().startsWith("bearer ") && matches(bearer.slice(7))) return true;
  // Manual run / external scheduler: x-cron-secret: <CRON_SECRET>.
  return matches(request.headers.get("x-cron-secret"));
}

async function runTick(request: Request) {
  if (!cronAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);
  const db = getDb();
  // Each job is isolated: a refund-recovery failure must not lose
  // the automation results, and an automation failure must not
  // block refund recovery. Failures return in the summary with
  // ok:false instead of throwing the whole tick away.
  const errors: { automations?: string; refunds?: string } = {};
  let results: Awaited<ReturnType<typeof tickAutomations>> = [];
  try {
    results = await tickAutomations(db);
  } catch (error) {
    errors.automations = error instanceof Error ? error.message : String(error);
    console.warn("Automation tick failed", errors.automations);
  }
  const effects = results.flatMap((r) => r.effects);
  let refunds: Awaited<ReturnType<typeof retryPendingRefunds>> =
    { attempted: 0, recovered: 0, deferred: 1 };
  try {
    refunds = await retryPendingRefunds(db);
    if (refunds.error) errors.refunds = refunds.error;
  } catch (error) {
    errors.refunds = error instanceof Error ? error.message : String(error);
  }
  if (refunds.deferred) console.warn("Refund reconciliation requires follow-up", refunds);
  return jsonResponse({ ok: Object.keys(errors).length === 0, results, effects, refunds, errors });
}

export async function GET(request: Request) {
  return runTick(request);
}

export async function POST(request: Request) {
  return runTick(request);
}
