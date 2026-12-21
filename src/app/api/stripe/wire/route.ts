import { getDb } from "@/lib/db";
import { jsonResponse, localToday } from "@/lib/crm-server";
import { isResponse, requirePermission } from "@/lib/route-auth";
import { decidePermission } from "@/lib/permission-matrix";
import { feeTable } from "@/lib/payment-fees";
import { maskAccountNumber, readWireSettings, wireSettingsComplete } from "@/lib/wire-settings";
import {
  COL_STRIPE_PAYMENT_ID,
  ensureStripeColumn,
  findRowByCustom,
  finishInvoiceTotals,
  INVOICES_DB,
  PAYMENTS_DB,
  recordStripePayment,
} from "@/lib/stripe-payments";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Wire transfers on an invoice (module 13, wire round).
//
// GET ?invoiceId=... -> the fee comparison for the amount owed, the
// manual wire instructions from Settings (empty until the user fills
// them in), the wire status, and the Stripe Bank Transfers enablement
// steps. The full account number is returned here because this is the
// owner's own computer and these are the owner's own bank details, the
// same trust boundary as the Stripe keys in Settings.
//
// POST { invoiceId, action: "sent" | "confirm", method?: "manual-wire" |
// "stripe-wire" } ->
//   "sent" records that the customer said they sent the wire. It sets
//     wireStatus to Awaiting confirmation and changes nothing else: the
//     invoice stays unpaid and nothing unlocks on send alone.
//   "confirm" is the admin confirming receipt at the bank. It records
//     the payment through the same balanced posting as a card payment,
//     with method Wire, keyed on "wire-<invoiceId>" so a second confirm
//     is a no-op. Only this step marks the invoice paid.
//
// Stripe Bank Transfers (the automatic path) is enabled in the Stripe
// Dashboard, not here: Settings > Billing > Invoices > Bank transfer.
// Once enabled, Stripe puts the virtual account instructions on the
// hosted invoice page and auto-reconciles the payment. Actus records
// that payment the same way, through the webhook or Verify, with the
// method the payment reports.

const COL_WIRE_STATUS = "wireStatus";
const COL_WIRE_METHOD = "wireMethod";

async function readInvoice(db: ReturnType<typeof getDb>, invoiceId: string): Promise<{ cells: unknown[]; owed: number; status: string } | null> {
  const row = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(INVOICES_DB, invoiceId)) as
    | { cells: string }
    | undefined;
  if (!row) return null;
  const cells = JSON.parse(row.cells) as unknown[];
  return { cells, owed: Number(cells[6] || 0), status: String(cells[8] || "") };
}

async function readCustom(db: ReturnType<typeof getDb>, dbKey: string, colId: string, rowId: string): Promise<string> {
  const row = (await db
    .prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = ? AND row_id = ?")
    .get(dbKey, colId, rowId)) as { value: string } | undefined;
  if (!row) return "";
  try {
    const v = JSON.parse(row.value) as unknown;
    return typeof v === "string" ? v : "";
  } catch {
    return "";
  }
}

async function writeCustom(db: ReturnType<typeof getDb>, dbKey: string, colId: string, rowId: string, value: string): Promise<void> {
  await db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
  ).run(dbKey, colId, rowId, JSON.stringify(value));
}

export async function GET(request: Request) {
  // The wire panel is part of the payment flow, so it uses the
  // same accounting-write gate as POST (Admin, Owner, Manager, or
  // Finance): Finance confirms wire receipts and must be able to
  // load the panel. The full account number stays export-level
  // detail, so a caller without accounting export (Finance) gets
  // the masked number and the payment controls, never the full
  // instructions to send out.
  const gate = await requirePermission(request, { action: "update", resource: "accounting" });
  if (isResponse(gate)) return gate;
  const maySeeFullAccount = decidePermission({
    role: gate.session.role, action: "export", resource: "accounting", entityAllowed: true,
  }).allowed;
  const invoiceId = new URL(request.url).searchParams.get("invoiceId") || "";
  const db = getDb();
  const settings = await readWireSettings(db);
  const base = {
    ok: true,
    wireSettingsComplete: wireSettingsComplete(settings),
    bankName: settings.bankName,
    accountName: settings.accountName,
    routingNumber: settings.routingNumber,
    accountNumberMasked: maskAccountNumber(settings.accountNumber),
    accountNumber: maySeeFullAccount ? settings.accountNumber : maskAccountNumber(settings.accountNumber),
    stripeBankTransferSteps:
      "Enable Bank Transfers in the Stripe Dashboard (Settings, Billing, Invoices, Bank transfer). Stripe then shows a virtual account on the hosted invoice page and auto-reconciles the payment. Bank Transfers do not work with Payment Links: use Invoicing or Checkout, and Checkout needs a customer attached or Bank Transfers will not show.",
  };
  if (!invoiceId) return jsonResponse(base);
  const invoice = await readInvoice(db, invoiceId);
  if (!invoice) return jsonResponse({ error: "invoice not found" }, 404);
  await ensureStripeColumn(db, INVOICES_DB, COL_WIRE_STATUS, "Wire status");
  await ensureStripeColumn(db, INVOICES_DB, COL_WIRE_METHOD, "Wire method");
  return jsonResponse({
    ...base,
    invoiceId,
    amountOwed: invoice.owed,
    invoiceStatus: invoice.status,
    fees: feeTable(invoice.owed),
    wireStatus: (await readCustom(db, INVOICES_DB, COL_WIRE_STATUS, invoiceId)) || "",
    wireMethod: (await readCustom(db, INVOICES_DB, COL_WIRE_METHOD, invoiceId)) || "",
  });
}

export async function POST(request: Request) {
  // A03 matrix: payment actions are accounting writes
  // (Admin, Owner, Manager, or Finance) in an assigned business.
  const gate = await requirePermission(request, { action: "update", resource: "accounting" });
  if (isResponse(gate)) return gate;
  const body = (await request.json().catch(() => null)) as { invoiceId?: unknown; action?: unknown; method?: unknown } | null;
  if (!body || typeof body.invoiceId !== "string" || !body.invoiceId) {
    return jsonResponse({ error: "invoiceId required" }, 400);
  }
  const invoiceId = body.invoiceId;
  const action = body.action;
  if (action !== "sent" && action !== "confirm") {
    return jsonResponse({ error: 'action must be "sent" or "confirm"' }, 400);
  }
  const method = body.method === "stripe-wire" ? "stripe-wire" : "manual-wire";
  const db = getDb();
  const invoice = await readInvoice(db, invoiceId);
  if (!invoice) return jsonResponse({ error: "invoice not found" }, 404);
  await ensureStripeColumn(db, INVOICES_DB, COL_WIRE_STATUS, "Wire status");
  await ensureStripeColumn(db, INVOICES_DB, COL_WIRE_METHOD, "Wire method");
  await ensureStripeColumn(db, PAYMENTS_DB, COL_STRIPE_PAYMENT_ID, "Stripe payment");

  if (action === "sent") {
    if (invoice.status === "Paid" || invoice.owed <= 0) {
      return jsonResponse({ error: "invoice is already paid in full" }, 400);
    }
    await writeCustom(db, INVOICES_DB, COL_WIRE_STATUS, invoiceId, "Awaiting confirmation");
    await writeCustom(db, INVOICES_DB, COL_WIRE_METHOD, invoiceId, method);
    return jsonResponse({ ok: true, wireStatus: "Awaiting confirmation", wireMethod: method, invoiceStatus: invoice.status });
  }

  // Confirm: admin only in practice (this local app has one user). The
  // payment is keyed on "wire-<invoiceId>", so confirming twice records
  // one payment, never two.
  if (invoice.status === "Paid" || invoice.owed <= 0) {
    return jsonResponse({ error: "invoice is already paid in full" }, 400);
  }
  const wirePaymentId = "wire-" + invoiceId;
  const existing = await findRowByCustom(db, PAYMENTS_DB, COL_STRIPE_PAYMENT_ID, wirePaymentId);
  if (existing) {
    const done = await finishInvoiceTotals(db, invoiceId);
    await writeCustom(db, INVOICES_DB, COL_WIRE_STATUS, invoiceId, "Confirmed");
    return jsonResponse({
      ok: true,
      alreadyRecorded: true,
      wireStatus: "Confirmed",
      invoiceStatus: done.status,
      amountPaid: done.paid,
      amountOwed: done.owed,
    });
  }
  const recorded = await recordStripePayment(
    {
      invoiceId,
      amountCents: Math.round(invoice.owed * 100),
      stripePaymentId: wirePaymentId,
      date: localToday(),
      method: "Wire",
      actor: "Admin",
    },
    db
  );
  await writeCustom(db, INVOICES_DB, COL_WIRE_STATUS, invoiceId, "Confirmed");
  await writeCustom(db, INVOICES_DB, COL_WIRE_METHOD, invoiceId, method);
  return jsonResponse({
    ok: true,
    alreadyRecorded: recorded.alreadyRecorded,
    wireStatus: "Confirmed",
    paymentId: recorded.paymentId,
    paymentNumber: recorded.paymentNumber,
    invoiceStatus: recorded.invoiceStatus,
    amountPaid: recorded.amountPaid,
    amountOwed: recorded.amountOwed,
  });
}
