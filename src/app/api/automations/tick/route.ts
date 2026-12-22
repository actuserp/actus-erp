import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { retryPendingRefunds } from "@/lib/refund-recovery";
import { queueSupplierReviews } from "@/lib/supplier-watch";
import { escalateDueHandoffs } from "@/lib/business-roles";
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
  // Each job is isolated with its own error boundary and summary:
  // an automation, handoff, or supplier-watch failure (including
  // its initial query) must not block refund recovery, and a
  // refund failure must not lose the other results. Failures
  // return in the summary with ok:false instead of throwing the
  // whole tick away.
  const errors: { automations?: string; handoffs?: string; supplierReviews?: string; refunds?: string } = {};
  const run = async <T,>(job: keyof typeof errors, fallback: T, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      errors[job] = error instanceof Error ? error.message : String(error);
      console.warn(`Automation tick job ${job} failed`, errors[job]);
      return fallback;
    }
  };
  const results = await run("automations", [] as Awaited<ReturnType<typeof tickAutomations>>,
    () => tickAutomations(db));
  const effects = results.flatMap((r) => r.effects);
  const handoffs = await run("handoffs",
    { escalated: 0, failed: 1 } as Awaited<ReturnType<typeof escalateDueHandoffs>>,
    async () => {
      const summary = await escalateDueHandoffs(db);
      if (summary.error) errors.handoffs = summary.error;
      else if (summary.failed) errors.handoffs = `${summary.failed} handoff escalation(s) failed.`;
      return summary;
    });
  const supplierReviews = await run("supplierReviews",
    { queued: 0, uncovered: 0, failed: 1, invalidated: 0 } as Awaited<ReturnType<typeof queueSupplierReviews>>,
    async () => {
      const summary = await queueSupplierReviews(db);
      if (summary.error) errors.supplierReviews = summary.error;
      else if (summary.failed) errors.supplierReviews = `${summary.failed} supplier review watch(es) failed.`;
      return summary;
    });
  const refunds = await run("refunds",
    { attempted: 0, recovered: 0, deferred: 1 } as Awaited<ReturnType<typeof retryPendingRefunds>>,
    async () => {
      const summary = await retryPendingRefunds(db);
      if (summary.error) errors.refunds = summary.error;
      return summary;
    });
  if (refunds.deferred) console.warn("Refund reconciliation requires follow-up", refunds);
  return jsonResponse({
    ok: Object.keys(errors).length === 0,
    results, effects, refunds, handoffs, supplierReviews, errors,
  });
}

export async function GET(request: Request) {
  return runTick(request);
}

export async function POST(request: Request) {
  return runTick(request);
}
