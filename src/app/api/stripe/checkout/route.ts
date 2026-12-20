// Create a Stripe Checkout Session for an invoice (module 13, part 2).
//
// POST /api/stripe/checkout { invoiceId, method?, customerId? }
//   -> { ok, url, sessionId, paymentIntentId, mode, amountCharged, currency }
//
// Optional method "bank_transfer" (Stripe Bank Transfers, wire round):
// the session only shows Bank Transfers when a Stripe customer is
// attached, so pass customerId (cus_...) or store it on the invoice
// first. Without a customer the route returns a clear 400. Bank
// Transfers do not work with Payment Links; this is Checkout, so it
// works. The virtual account instructions then show on the hosted
// invoice page and Stripe auto-reconciles the wire to the invoice.
//
// A Checkout Session only creates Stripe's hosted payment page; it never
// charges a card. The customer pays on Stripe, and the webhook (part 3)
// is what will mark the invoice paid. This route only records the session
// id and Payment Intent id on the invoice, as custom values named
// stripeSessionId / stripePaymentIntentId, so the panel can show
// "payment sent" until the webhook confirms payment.
//
// Amount charged: the invoice's Amount owed, not its full Amount, so a
// partially paid invoice only collects the remainder. When nothing has
// been paid yet and the invoice lines add up to the invoice total, the
// session uses those lines; otherwise it charges one line for the amount
// owed ("Invoice INV-xxxx balance"), so a partial payment can never make
// Stripe charge the full total again.
//
// Currency: invoices store no currency, so sessions are always USD.
// Amounts are whole dollars in the seed data; cents are computed with
// Math.round, so a future decimal amount still converts cleanly.
//
// Errors: 503 when Stripe is not configured (getClient() null), 400 for
// a missing id or an invoice already paid in full, 404 for an unknown
// invoice, 502 when Stripe itself refuses the session. No key material
// is ever returned or logged.

import { getDb } from "@/lib/db";
import { jsonResponse, touchMeta } from "@/lib/crm-server";
import { isResponse, requirePermission } from "@/lib/route-auth";
import { getClient, getMode } from "@/lib/stripe";

export const dynamic = "force-dynamic";

const INVOICES_DB = "accounting:invoices-and-payments";
const INVOICE_LINES_DB = "accounting:invoice-lines";

/** Seed indexes into an invoice row's cells array (cells[0] is the id). */
const COL_INVOICE = 0;
const COL_AMOUNT = 3;
const COL_OWED = 5;
const COL_STATUS = 7;

type InvoiceLine = { name: string; qty: number; unitPrice: number; total: number };

async function readInvoice(db: ReturnType<typeof getDb>, invoiceId: string): Promise<unknown[] | null> {
  const row = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get(INVOICES_DB, invoiceId)) as { cells: string } | undefined;
  if (!row) return null;
  return JSON.parse(row.cells) as unknown[];
}

/** Invoice lines for one invoice, with their qty / unit price / line total
 *  custom values. A line's parent marker is the invoice marker. */
async function readInvoiceLines(db: ReturnType<typeof getDb>, invoiceId: string): Promise<InvoiceLine[]> {
  const marker = "@sb:" + INVOICES_DB + ":" + invoiceId;
  const rows = (await db
    .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(INVOICE_LINES_DB)) as { id: string; cells: string }[];
  const values = (await db
    .prepare("SELECT col_id, row_id, value FROM custom_values WHERE db_key = ?")
    .all(INVOICE_LINES_DB)) as { col_id: string; row_id: string; value: string }[];
  const byRow = new Map<string, Record<string, number>>();
  for (const v of values) {
    const parsed = JSON.parse(v.value) as unknown;
    const n = typeof parsed === "number" ? parsed : Number(parsed);
    if (!byRow.has(v.row_id)) byRow.set(v.row_id, {});
    byRow.get(v.row_id)![v.col_id] = isNaN(n) ? 0 : n;
  }
  const lines: InvoiceLine[] = [];
  for (const r of rows) {
    const cells = JSON.parse(r.cells) as unknown[];
    if (String(cells[2] || "") !== marker) continue;
    const cv = byRow.get(r.id) || {};
    lines.push({
      name: String(cells[1] || "Item"),
      qty: cv.qty || 0,
      unitPrice: cv.unitprice || 0,
      total: cv.linetotal || 0,
    });
  }
  return lines;
}

async function recordOnInvoice(db: ReturnType<typeof getDb>, invoiceId: string, sessionId: string, paymentIntentId: string): Promise<void> {
  const upsert = db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
  );
  await upsert.run(INVOICES_DB, "stripeSessionId", invoiceId, JSON.stringify(sessionId));
  await upsert.run(INVOICES_DB, "stripePaymentIntentId", invoiceId, JSON.stringify(paymentIntentId));
  await touchMeta(db, INVOICES_DB, invoiceId, "Ron Burgundy");
}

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
  const body = (await request.json().catch(() => null)) as { invoiceId?: unknown; method?: unknown; customerId?: unknown } | null;
  if (!body || typeof body.invoiceId !== "string" || !body.invoiceId) {
    return jsonResponse({ error: "invoiceId required" }, 400);
  }
  const invoiceId = body.invoiceId;
  const bankTransfer = body.method === "bank_transfer";
  const customerId = typeof body.customerId === "string" && body.customerId ? body.customerId : null;

  const stripe = await getClient();
  if (!stripe) {
    return jsonResponse(
      { error: "Stripe is not set up yet. Add a secret key in Settings > Stripe settings." },
      503
    );
  }

  const db = getDb();
  const invoice = await readInvoice(db, invoiceId);
  if (!invoice) return jsonResponse({ error: "invoice not found" }, 404);
  const invoiceNumber = String(invoice[COL_INVOICE + 1] || invoiceId);
  const amount = Number(invoice[COL_AMOUNT + 1] || 0);
  const owed = Number(invoice[COL_OWED + 1] || 0);
  const status = String(invoice[COL_STATUS + 1] || "");
  if (status === "Paid" || owed <= 0) {
    return jsonResponse({ error: "invoice is already paid in full" }, 400);
  }

  // Charge the amount owed, in USD: invoices store no currency.
  const currency = "usd";
  const lines = await readInvoiceLines(db, invoiceId);
  const linesTotal = lines.reduce((sum, l) => sum + l.total, 0);
  const useLines =
    lines.length > 0 && owed === amount && linesTotal === amount && lines.every((l) => l.qty > 0 && l.unitPrice > 0);
  const lineItems = useLines
    ? lines.map((l) => ({
        quantity: l.qty,
        price_data: {
          currency,
          unit_amount: Math.round(l.unitPrice * 100),
          product_data: { name: l.name },
        },
      }))
    : [
        {
          quantity: 1,
          price_data: {
            currency,
            unit_amount: Math.round(owed * 100),
            product_data: { name: "Invoice " + invoiceNumber + " balance" },
          },
        },
      ];

  // Bank Transfers only show on a Checkout Session with a customer
  // attached, so refuse early when there is none rather than opening a
  // page that cannot offer the wire. A customer id passed here is
  // stored on the invoice for the next collect.
  let customer: string | null = null;
  if (bankTransfer) {
    customer = customerId || (await readCustom(db, "stripeCustomerId", invoiceId)) || null;
    if (!customer) {
      return jsonResponse(
        {
          error:
            "Bank Transfers need a Stripe customer attached to this invoice. Pass the customer id (cus_...) with the request, or store it on the invoice first. Without a customer, collect by card instead.",
        },
        400
      );
    }
  }

  const origin = new URL(request.url).origin;
  let session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: lineItems,
      success_url: origin + "/erp?stripe=success&invoice=" + encodeURIComponent(invoiceId),
      cancel_url: origin + "/erp?stripe=cancelled&invoice=" + encodeURIComponent(invoiceId),
      client_reference_id: invoiceId,
      metadata: { invoiceId, invoiceNumber },
      ...(customer ? { customer } : {}),
      ...(bankTransfer ? { payment_method_types: ["customer_balance"] as const } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown error";
    return jsonResponse({ error: "Stripe could not create the checkout session: " + message }, 502);
  }

  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : "";
  await recordOnInvoice(db, invoiceId, session.id, paymentIntentId);
  if (customerId) {
    await db.prepare(
      "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
    ).run(INVOICES_DB, "stripeCustomerId", invoiceId, JSON.stringify(customerId));
  }
  return jsonResponse({
    ok: true,
    url: session.url,
    sessionId: session.id,
    paymentIntentId,
    mode: await getMode(),
    amountCharged: owed,
    currency,
  });
}
