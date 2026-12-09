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
import { getWebhookSecret } from "@/lib/stripe";
import { jsonResponse } from "@/lib/crm-server";
import {
  centsToDollars,
  findInvoiceForStripe,
  recordStripePayment,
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

  return jsonResponse({ ok: true, ignored: true, reason: "Event type " + event.type + " is not handled." });
}
