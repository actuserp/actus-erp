# Stripe integration (module 13)

Part 1 is plumbing only: a client factory, settings storage, and a
Settings page. Part 2 adds Checkout sessions and the invoice panel
(see "Checkout (part 2)" below). No webhook or payment-confirmation
sync yet: that is part 3.

## Getting a client

```ts
import { getClient, getMode, isConfigured, getWebhookSecret } from "@/lib/stripe";

const stripe = getClient(); // Stripe | null, never throws on missing keys
if (!stripe) { /* Stripe is not set up: answer 503 or hide Stripe UI */ }
```

- `getClient()` returns `null` when not configured; it never throws for
  missing keys. Cache is keyed on the secret, so rotating a key rebuilds it.
- `getMode()` returns `"test"` or `"live"` (default test).
- `isConfigured()` is true only when a secret key exists for the active
  mode. A `sk_live_` key stored while the mode is test does NOT count.
- `getWebhookSecret()` returns the signing secret or `null`.
- `getPublishableKey()` returns the publishable key (safe for the browser).
- `maskKey(key)` renders `sk_test_...4242`. Never log a full key.

## Settings storage

Seeded settings database `integrations:stripe-settings` in
`seed-data/seed.json`, same pattern as the Groq key: rows `st1` Mode
(`test` default), `st2` Publishable key, `st3` Secret key, `st4` Webhook
secret. Values live only in the local SQLite database; no real or example
keys are ever seeded or committed. The Settings page saves cells through
the normal `/api/seed-rows/cell` route, like Transcription settings.

## Environment overrides

When set and non-empty, these win over stored settings, per key:
`STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`.
There is deliberately no `STRIPE_MODE` override: the mode toggle in
Settings is the single source of mode, so a key pasted into the wrong
mode is caught by the prefix check instead of silently used.

## What "not configured" means

No usable secret key for the active mode (missing, blank, or a key whose
`sk_test_` / `sk_live_` prefix belongs to the other mode). The Settings
page then shows "Not configured". With keys absent, the app behaves
exactly as before: manual mark-paid is the only way to pay an invoice.

## Assumptions for the next workers

- Part 2 (Checkout): call `getClient()` in the route, return 503 when
  null; serve the publishable key from a route via `getPublishableKey()`.
  Never send the secret key to the browser. Use `getMode()` to label
  test payments in the UI.
- Part 3 (webhooks): verify the signature with `getWebhookSecret()`;
  a null secret means webhooks cannot be verified yet, so reject.
## Checkout (part 2)

A Checkout Session only creates Stripe's hosted payment page; it never
charges a card. The customer pays on Stripe, and the webhook (part 3) is
what marks the invoice paid. This part only creates the session, records
its ids on the invoice, and shows the payment status in the panel.

### Routes

- `GET /api/stripe/publishable-key` — `{ publishableKey, mode }`, or
  503 with a plain message when Stripe is not configured. Never sends
  the secret key. The invoice panel uses it to say plainly whether
  Stripe is set up (and in which mode) instead of failing silently.
- `POST /api/stripe/checkout` `{ invoiceId }` — creates the session and
  returns `{ ok, url, sessionId, paymentIntentId, mode, amountCharged,
  currency }`. 503 when `getClient()` is null, 400 for a missing id or
  an invoice already paid in full, 404 for an unknown invoice, 502 when
  Stripe refuses the session.

### What is charged

The invoice's Amount owed, not its full Amount, so a partially paid
invoice only collects the remainder. When nothing has been paid yet and
the invoice lines add up to the invoice total, the session uses those
lines (name, quantity, unit price from the `accounting:invoice-lines`
custom values); otherwise it charges one line for the amount owed
("Invoice INV-xxxx balance"), so a partial payment can never make
Stripe charge the full total again. Invoices store no currency, so
sessions are always USD. Success and cancel URLs return to `/erp` with
`?stripe=success|cancelled&invoice=<id>`; the success URL is only a
landing spot, never proof of payment.

### Invoice fields

The session id and Payment Intent id are stored as custom values on the
invoice row (same pattern as the `taxrate` / line-total custom values),
in the `custom_values` table, under the exact col ids:

- `stripeSessionId` — the Checkout Session id (`cs_...`).
- `stripePaymentIntentId` — the Payment Intent id (`pi_...`), or empty
  when Stripe has not created one yet; part 3 fills it in from the
  webhook if needed.

No key is ever stored on the invoice. Creating a second session for the
same invoice overwrites both values with the newest session.

### Panel status

The invoice panel shows a "Stripe payment" section with one of:

- `Paid via Stripe` — invoice Paid and a Checkout session is recorded.
- `Paid (manual payment)` — invoice Paid with no session recorded.
- `Payment sent via Stripe Checkout — awaiting payment` — a session
  exists and the invoice is still unpaid.
- `Unpaid — no Stripe payment sent yet` — no session recorded.

Edge case the webhook worker should know about: if someone manually
marks an invoice paid after a Stripe link was sent, the panel reads
"Paid via Stripe" even though the payment came in manually. Part 3
should record the payment method (a payment row with method "Stripe"
vs the manual methods) so the label can be grounded in the payment
record instead of the session alone.

### Assumptions for the webhook worker (part 3)

- Find the invoice for an event by looking up `stripeSessionId` in
  `custom_values` where `db_key = 'accounting:invoices-and-payments'`
  (and `stripePaymentIntentId` the same way); do not rely on the
  success URL.
- A reseed wipes the stored session ids along with the keys, like the
  Groq key: that is by design.
- Do not change the seed rows' ids (`st1`..`st4`) or the database key:
  the Settings page and this library both read them by id.
- Do not store keys anywhere else (no env files in the repo, no seed
  data, no localStorage). A reseed wipes stored keys back to empty:
  that is by design, same as the Groq key.

## Webhooks and sync (part 3)

Confirmation runs through one shared path,
`src/lib/stripe-payments.ts` (`recordStripePayment`), used by both
the webhook and the manual sync. It records the payment exactly the
way the manual mark-paid flow does — a row in
`accounting:payments` (`PAY-n`, invoice marker, amount, date, method
`Card`) and the invoice recomputed from its payments (Amount paid,
Amount owed, Status Paid / Partially paid / Sent) — plus the posting
the seeded payments carry: a balanced journal entry, "Payment PAY-n
received", debit Cash (code 1000) / credit Receivables (code 1100)
in the invoice's entity, named in the payment's "Journal entry"
cell. The accounts are found by code, never by hardcoded id. The
manual mark-paid flow in the client is untouched.

### Webhook: POST /api/stripe/webhook

- Verifies the signature with `getWebhookSecret()` using Stripe's
  standard verification (`Stripe.webhooks.constructEvent`). A missing
  signature is a 400; a bad signature is a 400; no webhook secret
  configured at all is a 401 — an unverified event is never trusted.
  Verification needs no secret key, so the route works when only the
  webhook secret is set.
- `checkout.session.completed` with `payment_status` paid confirms
  the payment: amount is `amount_total`, the payment id is the
  session's payment intent (the session id when there is none yet).
  `payment_intent.succeeded` confirms the same way from
  `amount_received`. Other event types, unpaid sessions, and events
  that point at no invoice are acknowledged (200, ignored) so Stripe
  stops retrying them.
- The invoice is found from the session / intent `metadata.invoiceId`
  first, then `client_reference_id`, then the invoice's stored
  `stripeSessionId` / `stripePaymentIntentId` custom columns.
- Idempotency: processed event ids are kept in the
  `stripe_webhook_events` table, and a payment is keyed on its Stripe
  payment intent id (custom column `stripePaymentId` on the payment
  row). A duplicate delivery, or the `payment_intent.succeeded`
  arriving after the `checkout.session.completed` for the same
  Checkout payment, records nothing: no second payment, no second
  journal entry. The reply says so (`alreadyRecorded`,
  `duplicateEvent`).
- The confirmed payment appears in `accounting:payments` with its
  Stripe payment id, amount, date, and invoice link; the invoice
  shows paid status, amount paid, and the Stripe reference
  (`stripeSessionId` / `stripePaymentIntentId` custom columns).

### Manual sync: POST /api/stripe/sync

The local way to confirm a payment. Stripe cannot reach a webhook
on this computer (localhost, no tunnel), so the invoice panel shows
"Verify Stripe payment" — only on an unpaid invoice with a Stripe
payment linked — next to the plain line: "Stripe can't reach this
computer directly, so use Verify payment to confirm."

- Body: `{ "invoiceId": "in3" }`. The route asks Stripe for the
  Checkout Session first (`payment_status` paid confirms it), then
  falls back to the Payment Intent (`status` succeeded confirms it),
  and confirms through the same `recordStripePayment` path.
- Plain results: 503 when Stripe is not configured, 404 for an
  unknown invoice, 200 `{ confirmed: false, reason }` when Stripe
  reports the payment not paid yet or no Stripe payment is linked,
  200 `{ confirmed: true, ... }` when the payment is recorded
  (`alreadyRecorded` when it was already there), 502 when Stripe
  could not be reached. The button reloads the page after a
  confirmation so the paid invoice shows.

### Hosted vs local

On a hosted Actus the webhook is the live path: Stripe delivers the
event, the signature is verified, the payment is recorded. Locally
the webhook route still works (it answers on localhost), but Stripe
has nowhere to deliver to without a tunnel, so Verify is the path
that confirms payments. Both paths write through the same function,
so a payment confirmed either way looks identical in the books.

### Wire transfers

The invoice panel offers Card, ACH, and Wire, with the Stripe fee for
each shown on the amount owed. Fee math lives in `src/lib/payment-fees.ts`
and is the same everywhere: card 2.9% + $0.30, ACH 0.8% capped at $5,
Stripe wire 0.5% capped at $5 plus $15 per wire, manual wire $0. On
$10,000 that is card $290.30, ACH $5, Stripe wire $20, manual wire $0.

Two wire paths:

1. **Stripe Bank Transfers (automatic).** Enable Bank Transfers in the
   Stripe Dashboard (Settings, Billing, Invoices, Bank transfer).
   Stripe then shows a unique virtual bank account on the hosted
   invoice page and auto-reconciles the wire to the invoice. Bank
   Transfers do not work with Payment Links: use Invoicing or
   Checkout. Checkout needs a Stripe customer attached, or Bank
   Transfers will not show, so `POST /api/stripe/checkout` accepts
   `method: "bank_transfer"` with a `customerId` (cus_...), returns a
   clear 400 when there is no customer, and stores the customer id on
   the invoice for next time. The panel's "Collect by Stripe wire"
   button asks for the customer id when it does not have one stored.
2. **Manual wire ($0 in Stripe fees).** The business bank details live
   in Settings as the `integrations:wire-settings` database (Bank name,
   Account name, Routing number, Account number). They are empty until
   the user fills them in; they are never seeded and never hardcoded.
   The panel shows the instructions only when Wire is selected and
   only when the details are complete. "I sent the wire" sets the
   invoice's wire status to Awaiting confirmation and changes nothing
   else: the invoice stays unpaid. "Confirm wire receipt" is the admin
   confirming the money is in the bank account. It records the payment
   through the same `recordStripePayment` path as a card payment, with
   method Wire, keyed on `wire-<invoiceId>` so confirming twice
   records one payment, never two. Nothing unlocks on wire send alone.

`GET /api/stripe/wire?invoiceId=...` returns the fee table, the wire
status, and the Settings details. `POST /api/stripe/wire` takes
`{ invoiceId, action: "sent" | "confirm", method: "manual-wire" |
"stripe-wire" }`.
