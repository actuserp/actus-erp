// Stripe webhook (module 13, part 3): POST /api/stripe/webhook.
//
// Verifies the Stripe signature with the stored webhook secret using
// Stripe's standard verification, then confirms the payment through
// the shared record-payment path in src/lib/stripe-payments.ts — the
// same way a manual payment is recorded, plus the seed-pattern
// journal posting — so the invoice, the payment, and the books all
// move together, exactly once.
//
// Verification comes first and needs no secret key: the webhook
// secret alone is enough to verify a signature, so this route works
// when only the webhook secret is set. With no webhook secret
// configured at all the route rejects every delivery (401): an
// unverified event is never trusted.
//
// Events handled:
//   checkout.session.completed — a paid Checkout Session. The amount
//     is amount_total; the payment intent is session.payment_intent.
//   payment_intent.succeeded — the same payment arriving as its own
//     event. Deduplicated on the payment intent id, so the two events
//     for one Checkout payment record exactly one payment and one
//     journal entry.
//   charge.refunded — amount_refunded is cumulative, and the
//     charge carries the refunds that make it up. Each succeeded
//     constituent refund reconciles under its own id at its own
//     amount, so a refund.created for an older constituent dedupes
//     instead of posting again on top of the cumulative total.
//     When the charge carries no refund list, or a list that does
//     not add up to the cumulative total, the succeeded refunds
//     are fetched from Stripe, restricted to refunds created no
//     later than the event and capped at its cumulative total:
//     a delayed delivery must not pull in a refund created after
//     the event and post it at the event date, so that refund
//     waits for its own later event. If they still cannot be itemized
//     (no secret key, Stripe unreachable, refunds still pending),
//     the cumulative total is saved as a pending reconciliation
//     and nothing posts until each refund arrives under its own
//     id. The event id is delivery tracking only and is never
//     used as a refund id: posting under it and then again under
//     the real refund id is the double-post this avoids.
//     refund.created carries its own amount and posts once by
//     refund id. A partial refund reopens the invoice balance; it
//     never deletes the original payment.
// Anything else is acknowledged (200, ignored) so Stripe stops
// retrying it. A delivery whose session/intent points at no invoice
// is likewise acknowledged as ignored, not retried forever.
//
// Idempotency: duplicate deliveries are recognised by the Stripe
// event id and by the payment intent id; a duplicate creates no
// second payment and no second journal entry.
//
// Never charges a card and never logs a key or a full event payload.

import Stripe from "stripe";
import { getDb } from "@/lib/db";
import { getClient, getWebhookSecret } from "@/lib/stripe";
import { jsonResponse } from "@/lib/crm-server";
import {
  COL_STRIPE_PAYMENT_ID,
  PAYMENTS_DB,
  centsToDollars,
  findInvoiceForStripe,
  findRowByCustom,
  recordStripePayment,
  recordStripeRefund,
  selectStripeRefundConstituentsForEvent,
  stripeDate,
} from "@/lib/stripe-payments";

export const dynamic = "force-dynamic";

type SessionLike = Stripe.Checkout.Session;
type PaymentIntentLike = Stripe.PaymentIntent;

function eventDate(event: Stripe.Event): string {
  return stripeDate(event.created);
}

export async function POST(request: Request) {
  const webhookSecret = await getWebhookSecret();
  if (!webhookSecret) {
    return jsonResponse(
      { error: "Stripe webhook secret is not configured. Add it in Settings, Stripe settings." },
      401
    );
  }
  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return jsonResponse({ error: "Missing Stripe signature." }, 400);
  }
  const rawBody = await request.text();
  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch {
    return jsonResponse({ error: "Invalid Stripe webhook signature." }, 400);
  }

  const db = getDb();

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as SessionLike;
    if (session.payment_status !== "paid") {
      return jsonResponse({ ok: true, ignored: true, reason: "Checkout Session is not paid yet." });
    }
    const paymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : (session.payment_intent?.id ?? null);
    const invoiceId = await findInvoiceForStripe(db, {
      sessionId: session.id,
      paymentIntentId,
      metadataInvoiceId: session.metadata?.invoiceId ?? null,
      clientReferenceId: session.client_reference_id ?? null,
    });
    if (!invoiceId) {
      return jsonResponse({ ok: true, ignored: true, reason: "No invoice found for this Checkout Session." });
    }
    const amountCents = session.amount_total ?? 0;
    if (amountCents <= 0) {
      return jsonResponse({ ok: true, ignored: true, reason: "Checkout Session has no amount." });
    }
    const result = await recordStripePayment(
      {
        invoiceId,
        amountCents,
        stripePaymentId: paymentIntentId ?? session.id,
        stripeSessionId: session.id,
        date: eventDate(event),
        eventId: event.id,
      },
      db
    );
    return jsonResponse({
      ok: true,
      confirmed: true,
      alreadyRecorded: result.alreadyRecorded,
      duplicateEvent: result.duplicateEvent,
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

  if (event.type === "payment_intent.succeeded") {
    const intent = event.data.object as PaymentIntentLike;
    const invoiceId = await findInvoiceForStripe(db, {
      paymentIntentId: intent.id,
      metadataInvoiceId: intent.metadata?.invoiceId ?? null,
    });
    if (!invoiceId) {
      return jsonResponse({ ok: true, ignored: true, reason: "No invoice found for this payment intent." });
    }
    const amountCents = intent.amount_received ?? intent.amount ?? 0;
    if (amountCents <= 0) {
      return jsonResponse({ ok: true, ignored: true, reason: "Payment intent has no amount." });
    }
    const result = await recordStripePayment(
      {
        invoiceId,
        amountCents,
        stripePaymentId: intent.id,
        date: eventDate(event),
        eventId: event.id,
      },
      db
    );
    return jsonResponse({
      ok: true,
      confirmed: true,
      alreadyRecorded: result.alreadyRecorded,
      duplicateEvent: result.duplicateEvent,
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

  if (event.type === "charge.refunded" || event.type === "refund.created" || event.type === "refund.updated") {
    const obj = event.data.object as unknown as Record<string, unknown>;
    const paymentIntentId =
      typeof obj.payment_intent === "string" ? obj.payment_intent : null;
    if (!paymentIntentId) {
      return jsonResponse({ ok: true, ignored: true, reason: "Refund names no payment intent." });
    }
    const cumulative = event.type === "charge.refunded";
    const amountCents = cumulative
      ? Number(obj.amount_refunded ?? 0)
      : Number(obj.amount ?? 0);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      return jsonResponse({ ok: true, ignored: true, reason: "Refund has no amount." });
    }
    if (!cumulative && obj.status && obj.status !== "succeeded") {
      return jsonResponse({ ok: true, ignored: true, reason: "Refund has not succeeded yet." });
    }
    // The charge carries its refunds. Reconcile every succeeded
    // constituent under its own id at its own amount, oldest
    // first: assigning the cumulative total to the newest refund
    // id would leave an older refund unrecorded under its own id,
    // so its later refund.created would post its amount again.
    // The event id is never a substitute refund id: without an
    // itemized list the cumulative total becomes a pending
    // reconciliation in recordStripeRefund, and each refund
    // posts under its own id when it arrives.
    const refunds = cumulative
      ? ((obj.refunds as {
          data?: { id?: string; created?: number; amount?: number; status?: string }[];
        } | undefined)?.data ?? [])
      : [];
    const payloadConstituents = refunds
      .filter(
        (r) =>
          typeof r.id === "string" && r.id.trim() &&
          Number.isSafeInteger(r.amount) && (r.amount ?? 0) > 0 &&
          (!r.status || r.status === "succeeded")
      )
      .map((r) => ({
        refundId: String(r.id),
        amountCents: Number(r.amount),
        created: typeof r.created === "number" ? r.created : undefined,
        fromEventPayload: true,
      }));
    // Only constituents from this event's snapshot may post at
    // the event date, and never more than its cumulative total.
    let constituentRefunds = cumulative
      ? selectStripeRefundConstituentsForEvent({
          candidates: payloadConstituents,
          eventCreated: event.created,
          cumulativeCents: amountCents,
        })
      : [];
    // The charge names its refunds and none has succeeded yet
    // (pending or requires action). No money has moved, so
    // nothing posts; the cumulative total is saved as a pending
    // reconciliation below and the succeeded refund.updated (or
    // a later charge.refunded) reconciles it when it lands.
    const pendingOnly = cumulative && refunds.length > 0 && constituentRefunds.length === 0;
    const chargeId = cumulative && typeof obj.id === "string" ? obj.id : "";
    // A refund event without its own refund id cannot post:
    // keying it to the event id would double-post when the same
    // refund arrives properly identified.
    const ownRefundId =
      !cumulative && typeof obj.id === "string" && obj.id.trim() ? obj.id : undefined;
    if (!cumulative && !ownRefundId) {
      return jsonResponse({ ok: true, ignored: true, reason: "Refund names no refund id." });
    }
    const invoiceId = await findInvoiceForStripe(db, { paymentIntentId });
    if (!invoiceId) {
      // No Actus invoice names this payment. If no recorded
      // payment names it either, the refund belongs to some other
      // use of the Stripe account: acknowledge it as ignored, the
      // same as an unmatched Checkout Session, instead of failing
      // the delivery forever. A refund whose invoice exists but
      // whose payment is not recorded yet still goes through
      // recordStripeRefund below and fails, so Stripe retries it
      // after the payment lands.
      const recordedPaymentId = await findRowByCustom(db, PAYMENTS_DB, COL_STRIPE_PAYMENT_ID, paymentIntentId);
      if (!recordedPaymentId) {
        return jsonResponse({ ok: true, ignored: true, reason: "Refund is not for an Actus invoice or recorded payment." });
      }
    }
    // The payload list is missing or does not add up to the
    // cumulative total (Stripe truncates it, and newer API
    // versions may omit it): fetch the charge's succeeded
    // refunds from Stripe so each one posts under its own id
    // now. The fetch is restricted to this event's snapshot
    // (created no later than the event) at Stripe, again on
    // each fetched refund, and again by the cumulative cap in
    // selectStripeRefundConstituentsForEvent, because delivery
    // can lag creation: a refund made after the event belongs
    // to its own later event, never backdated to this one.
    // No secret key, an unreachable Stripe, or refunds
    // still pending all fall through with whatever list we
    // have; recordStripeRefund saves the unattributed shortfall
    // as a pending reconciliation instead of posting it under a
    // substitute id. Verification above needed no secret key,
    // and this fetch is the only step that uses one.
    const itemizedCents = constituentRefunds.reduce((s, r) => s + r.amountCents, 0);
    if (cumulative && chargeId && itemizedCents < amountCents) {
      try {
        const client = await getClient(db);
        if (client) {
          const fetched: { refundId: string; amountCents: number; created: number }[] = [];
          let startingAfter: string | undefined;
          for (let page = 0; page < 20; page++) {
            const list = await client.refunds.list({
              charge: chargeId,
              created: { lte: event.created },
              limit: 100,
              ...(startingAfter ? { starting_after: startingAfter } : {}),
            });
            for (const r of list.data) {
              if (
                r.status === "succeeded" && Number.isSafeInteger(r.amount) && r.amount > 0 &&
                r.created <= event.created
              ) {
                fetched.push({ refundId: r.id, amountCents: r.amount, created: r.created });
              }
            }
            if (!list.has_more || list.data.length === 0) break;
            startingAfter = list.data[list.data.length - 1].id;
          }
          if (fetched.length > 0) {
            // Fetched amounts win over payload amounts for the
            // same refund; payload entries the fetch does not
            // name are kept as snapshot evidence. Selection
            // re-applies the snapshot restriction and caps the
            // total at this event's cumulative amount.
            constituentRefunds = selectStripeRefundConstituentsForEvent({
              candidates: [...fetched, ...payloadConstituents],
              eventCreated: event.created,
              cumulativeCents: amountCents,
            });
          }
        }
      } catch {
        // Keep the payload list; the shortfall stays pending.
      }
    }
    const newestRefund = constituentRefunds[constituentRefunds.length - 1];
    const refundId = cumulative ? newestRefund?.refundId : ownRefundId;
    const result = await recordStripeRefund(
      {
        invoiceId: invoiceId ?? undefined,
        stripePaymentId: paymentIntentId,
        refundId,
        amountCents,
        cumulative,
        eventCreated: event.created,
        constituentRefunds: cumulative ? constituentRefunds : undefined,
        date: eventDate(event),
        eventId: event.id,
      },
      db
    );
    return jsonResponse({
      ok: true,
      refunded: true,
      alreadyRecorded: result.alreadyRecorded,
      duplicateEvent: result.duplicateEvent,
      paymentId: result.paymentId,
      paymentNumber: result.paymentNumber,
      journalEntryId: result.journalEntryId,
      invoiceStatus: result.invoiceStatus,
      amountPaid: result.amountPaid,
      amountOwed: result.amountOwed,
      refundedTotal: result.refundedTotal,
      postedRefundIds: result.postedRefundIds,
      unreconciledCents: result.unreconciledCents,
      pendingReconciliationCents: result.pendingReconciliationCents,
      ...(pendingOnly && result.pendingReconciliationCents > 0
        ? { reason: "Charge refunds have not succeeded yet." }
        : {}),
    });
  }

  return jsonResponse({ ok: true, ignored: true, reason: "Event type " + event.type + " is not handled." });
}
