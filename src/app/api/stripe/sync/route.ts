// Stripe manual sync / verify (module 13, part 3): POST /api/stripe/sync.
//
// The local way to confirm a Stripe payment. Stripe cannot reach a
// webhook on this computer (localhost, no tunnel), so the invoice
// panel's "Verify Stripe payment" button calls this route instead:
// it asks Stripe for the Checkout Session / Payment Intent status
// and, when Stripe reports it paid, confirms the payment through the
// same shared record-payment path as the webhook
// (src/lib/stripe-payments.ts). No second payment path exists.
//
// Plain results, no surprises:
//   503 — Stripe is not configured (no usable secret key).
//   404 — the invoice id is unknown.
//   200 { confirmed: false, ... } — Stripe was asked and the payment
//         is not paid yet, or no Stripe payment is linked to the
//         invoice yet.
//   200 { confirmed: true, ... } — the payment is recorded (or was
//         already recorded: alreadyRecorded is true).
//   502 — Stripe could not be reached or rejected the lookup.
//
// Never charges a card: this route only reads a session / intent.

import Stripe from "stripe";
import { getDb } from "@/lib/db";
import { getClient } from "@/lib/stripe";
import { jsonResponse } from "@/lib/crm-server";
import { isResponse, requirePermission } from "@/lib/route-auth";
import {
  centsToDollars,
  COL_STRIPE_PAYMENT_INTENT_ID,
  COL_STRIPE_SESSION_ID,
  INVOICES_DB,
  recordStripePayment,
  stripeDate,
} from "@/lib/stripe-payments";

export const dynamic = "force-dynamic";

async function readCustom(db: ReturnType<typeof getDb>, colId: string, rowId: string): Promise<string> {
  const row = (await db
    .prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = ? AND row_id = ?")
    .get(INVOICES_DB, colId, rowId)) as { value: string } | undefined;
  if (!row) return "";
  try {
    const v = JSON.parse(row.value) as unknown;
    return typeof v === "string" ? v : "";
  } catch {
    return "";
  }
}

export async function POST(request: Request) {
  // A03 matrix: payment actions are accounting writes
  // (Admin, Owner, Manager, or Finance) in an assigned business.
  const gate = await requirePermission(request, { action: "update", resource: "accounting" });
  if (isResponse(gate)) return gate;
  const body = (await request.json().catch(() => null)) as { invoiceId?: unknown } | null;
  const invoiceId = typeof body?.invoiceId === "string" ? body.invoiceId : "";
  if (!invoiceId) return jsonResponse({ error: "invoiceId required." }, 400);

  const stripe = await getClient();
  if (!stripe) {
    return jsonResponse(
      { error: "Stripe is not configured. Add the secret key in Settings, Stripe settings." },
      503
    );
  }

  const db = getDb();
  const invoice = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(INVOICES_DB, invoiceId);
  if (!invoice) return jsonResponse({ error: "Invoice " + invoiceId + " not found." }, 404);

  const sessionId = await readCustom(db, COL_STRIPE_SESSION_ID, invoiceId);
  const paymentIntentId = await readCustom(db, COL_STRIPE_PAYMENT_INTENT_ID, invoiceId);
  if (!sessionId && !paymentIntentId) {
    return jsonResponse({
      ok: true,
      confirmed: false,
      reason: "No Stripe payment is linked to this invoice yet.",
    });
  }

  try {
    // A Checkout Session is the first thing to ask: it knows whether
    // the customer paid, and it names the payment intent.
    if (sessionId) {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      const intentId =
        typeof session.payment_intent === "string" ? session.payment_intent : (session.payment_intent?.id ?? null);
      if (session.payment_status === "paid" && session.amount_total != null && session.amount_total > 0) {
        const result = await recordStripePayment(
          {
            invoiceId,
            amountCents: session.amount_total,
            stripePaymentId: intentId ?? session.id,
            stripeSessionId: session.id,
            date: stripeDate(session.created),
          },
          db
        );
        return jsonResponse({
          ok: true,
          confirmed: true,
          alreadyRecorded: result.alreadyRecorded,
          invoiceId,
          paymentId: result.paymentId,
          paymentNumber: result.paymentNumber,
          journalEntryId: result.journalEntryId,
          journalEntryNumber: result.journalEntryNumber,
          invoiceStatus: result.invoiceStatus,
          amountPaid: result.amountPaid,
          amountOwed: result.amountOwed,
          amount: centsToDollars(session.amount_total),
        });
      }
      // Paid through the intent but the session disagrees (or the
      // session has no amount): fall through to the intent check.
      if (intentId) {
        const viaIntent = await confirmViaIntent(stripe, intentId, invoiceId, session.id, db);
        if (viaIntent) return viaIntent;
      }
      return jsonResponse({
        ok: true,
        confirmed: false,
        status: session.payment_status,
        reason: "Stripe reports this Checkout Session as " + session.payment_status + ", not paid yet.",
      });
    }

    const viaIntent = await confirmViaIntent(stripe, paymentIntentId, invoiceId, null, db);
    if (viaIntent) return viaIntent;
    return jsonResponse({
      ok: true,
      confirmed: false,
      reason: "Stripe has not reported this payment as paid yet.",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Stripe lookup failed.";
    return jsonResponse({ error: "Could not check Stripe: " + message }, 502);
  }
}

async function confirmViaIntent(
  stripe: Stripe,
  paymentIntentId: string,
  invoiceId: string,
  sessionId: string | null,
  db: ReturnType<typeof getDb>
): Promise<Response | null> {
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
  if (intent.status !== "succeeded") {
    return jsonResponse({
      ok: true,
      confirmed: false,
      status: intent.status,
      reason: "Stripe reports this payment as " + intent.status + ", not paid yet.",
    });
  }
  const amountCents = intent.amount_received ?? intent.amount ?? 0;
  if (amountCents <= 0) {
    return jsonResponse({ ok: true, confirmed: false, reason: "Stripe reports no amount for this payment." });
  }
  const result = await recordStripePayment(
    {
      invoiceId,
      amountCents,
      stripePaymentId: intent.id,
      stripeSessionId: sessionId ?? undefined,
      date: stripeDate(intent.created),
    },
    db
  );
  return jsonResponse({
    ok: true,
    confirmed: true,
    alreadyRecorded: result.alreadyRecorded,
    invoiceId,
    paymentId: result.paymentId,
    paymentNumber: result.paymentNumber,
    journalEntryId: result.journalEntryId,
    journalEntryNumber: result.journalEntryNumber,
    invoiceStatus: result.invoiceStatus,
    amountPaid: result.amountPaid,
    amountOwed: result.amountOwed,
    amount: centsToDollars(amountCents),
  });
}
