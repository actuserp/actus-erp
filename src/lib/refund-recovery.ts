import type { ActusDb } from "./db";
import { getClient } from "./stripe";
import { ensureStripeRefundReconciliationTable, recordStripeRefund, stripeDate } from "./stripe-payments";

type Pending = {
  stripe_payment_id: string;
  invoice_id: string;
  cumulative_cents: number | string;
  snapshot_seconds: number | string | null;
};
type Refund = { id: string; amount: number; created: number; status: string | null };
type FetchRefunds = (paymentId: string) => Promise<Refund[]>;

async function fetchSucceeded(db: ActusDb, paymentId: string): Promise<Refund[]> {
  const stripe = await getClient(db);
  if (!stripe) throw new Error("Stripe settings unavailable");
  const found: Refund[] = [];
  let after: string | undefined;
  for (let page = 0; page < 20; page++) {
    const list = await stripe.refunds.list({
      payment_intent: paymentId, limit: 100, starting_after: after,
    }, { timeout: 4000, maxNetworkRetries: 0 });
    found.push(...list.data.filter(r => r.payment_intent === paymentId && r.status === "succeeded"));
    if (!list.has_more) return found;
    after = list.data.at(-1)?.id;
    if (!after) break;
  }
  throw new Error("Incomplete refund history");
}

// Only replay a complete, unambiguous provider snapshot. The existing payment
// service owns all journal locks, period checks, refund IDs and queue deletion.
export async function recoverRefund(db: ActusDb, row: Pending, fetch: FetchRefunds) {
  const target = Number(row.cumulative_cents);
  const snapshot = Number(row.snapshot_seconds);
  if (!Number.isSafeInteger(target) || target <= 0 || !row.stripe_payment_id.startsWith("pi_")) return false;
  if (row.snapshot_seconds != null && (!Number.isSafeInteger(snapshot) || snapshot <= 0)) return false;
  const refunds = (await fetch(row.stripe_payment_id))
    .filter(r => r.status === "succeeded" && (!snapshot || r.created <= snapshot))
    .sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  if (refunds.some(r => !r.id.startsWith("re_") || !Number.isSafeInteger(r.created) || r.created <= 0 ||
      !Number.isSafeInteger(r.amount) || r.amount <= 0) ||
      new Set(refunds.map(r => r.id)).size !== refunds.length ||
      refunds.reduce((sum, r) => sum + r.amount, 0) !== target) return false;

  const base = { stripePaymentId: row.stripe_payment_id, invoiceId: row.invoice_id, recoveryTarget: target };
  if (snapshot) {
    const result = await recordStripeRefund({
      ...base, date: stripeDate(snapshot), amountCents: target, cumulative: true,
      constituentRefunds: refunds.map(r => ({ refundId: r.id, amountCents: r.amount })),
    }, db);
    return result.pendingReconciliationCents === 0;
  }
  // Pre-0046 records did not store the charge event timestamp. Use the
  // individual refund dates only when the entire history matches exactly.
  for (const refund of refunds) {
    const result = await recordStripeRefund({
      ...base, date: stripeDate(refund.created), amountCents: refund.amount, refundId: refund.id,
    }, db);
    if (!result.pendingReconciliationCents) return true;
  }
  return false;
}

export type RefundRetrySummary = {
  attempted: number; recovered: number; deferred: number; error?: string;
};

/**
 * Retry pending refund reconciliations. Never throws: a schema or
 * database failure returns a deferred summary with the error named,
 * so the automation tick can still run its other jobs and the next
 * tick retries. Each row's status write is likewise best-effort.
 */
export async function retryPendingRefunds(
  db: ActusDb, fetch: FetchRefunds = id => fetchSucceeded(db, id)
): Promise<RefundRetrySummary> {
  const summary: RefundRetrySummary = { attempted: 0, recovered: 0, deferred: 0 };
  try {
    await ensureStripeRefundReconciliationTable(db);
  } catch (error) {
    summary.deferred = 1;
    summary.error = error instanceof Error ? error.message : String(error);
    return summary;
  }
  // A short lease prevents overlapping cron runs from claiming the same row.
  // No database connection or transaction is held during the network call.
  const start = Date.now();
  while (summary.attempted < 8 && Date.now() - start < 18000) {
    const lease = new Date().toISOString();
    let row: Pending | undefined;
    try {
      row = await db.prepare(`UPDATE stripe_refund_reconciliations SET last_attempt_at=?, retry_status='checking'
      WHERE stripe_payment_id = (
        SELECT stripe_payment_id FROM stripe_refund_reconciliations
        WHERE last_attempt_at IS NULL OR last_attempt_at < ?
        ORDER BY last_attempt_at NULLS FIRST, updated_at LIMIT 1 FOR UPDATE SKIP LOCKED
      ) RETURNING stripe_payment_id, invoice_id, cumulative_cents, snapshot_seconds`)
        .get<Pending>(lease, new Date(Date.now() - 300000).toISOString());
    } catch (error) {
      summary.deferred++;
      summary.error = error instanceof Error ? error.message : String(error);
      break;
    }
    if (!row) break;
    summary.attempted++;
    let status = "awaiting provider confirmation";
    try {
      if (await recoverRefund(db, row, fetch)) {
        summary.recovered++;
        continue;
      }
    } catch (error) {
      status = error instanceof Error && /closed period|period.*closed/i.test(error.message)
        ? "closed period: accounting review required" : "retry required";
    }
    summary.deferred++;
    try {
      await db.prepare("UPDATE stripe_refund_reconciliations SET retry_status=? WHERE stripe_payment_id=? AND last_attempt_at=?")
        .run(status, row.stripe_payment_id, lease);
    } catch (error) {
      summary.error = error instanceof Error ? error.message : String(error);
    }
  }
  return summary;
}
