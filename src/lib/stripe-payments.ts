// Stripe payment confirmation (module 13, part 3): the one shared
// record-payment path for the webhook and the manual sync/verify action.
//
// THE MANUAL FLOW, SERVER-SIDE: the manual mark-paid flow in the client
// (q2cRecordPaymentFlow in src/app/erp/crm-app.js) creates a row in
// `accounting:payments` — [payId, PAY-n, invoice marker, amount, date,
// method] — and recomputes the invoice (Amount paid = sum of its
// payments, Amount owed = amount - paid, Status Paid / Partially paid /
// Sent). This module does exactly that, cell for cell, on the server, so
// a Stripe-confirmed payment lands in the books the same way a manual
// one does. The manual client flow is untouched.
//
// ONE DIFFERENCE, ON PURPOSE: the manual flow leaves the payment's
// "Journal entry" cell empty; the seeded payments each name their
// posting entry (debit Cash 1000 / credit Receivables 1100), and the
// accounting reports read journal lines, so a payment with no entry is
// invisible to the P&L, balance sheet, and cash flow. This path posts
// that entry, following the seed pattern exactly: a new JE "Payment
// PAY-n received" with two balanced lines, and the payment's Journal
// entry cell points at it. Nothing else about accounting changes.
//
// IDEMPOTENCY: a payment is keyed on its Stripe payment intent id
// (custom column `stripePaymentId` on the payment row). A second
// delivery of the same event, or a `payment_intent.succeeded` arriving
// for a payment already recorded from `checkout.session.completed`,
// finds the existing payment and records nothing. Processed webhook
// event ids are also kept in `stripe_webhook_events` so a duplicate
// delivery is recognised even before the payment lookup.
//
// STRIPE REFERENCES: the Checkout worker (part 2) stores
// `stripeSessionId` and `stripePaymentIntentId` as custom columns on
// the invoice. This module writes them too when it confirms a payment
// (creating the columns first if they do not exist yet, so part 3 works
// standalone), so the invoice always shows the Stripe reference.
//
// Amounts: Stripe reports minor units (cents); invoices are whole
// dollars. Amounts are rounded to the cent, never invented.

import type { ActusDb } from "./db";
import { getDb, withDbTransaction } from "./db";
import { insertMeta, localToday, touchMeta } from "./crm-server";
import { accountIdByCode, type CoaRow } from "./accounting";
import { logAuditEvent, logStripePayment } from "./audit";
import { allocateJournalIds, withJournalLock } from "./journal-posting";
import { assertIsoDate, assertPeriodOpen, lockPeriodBusiness } from "./period-close";
import { enqueueOutboxEvent, ensureOutboxTables, processOutbox } from "./event-outbox";

export const INVOICES_DB = "accounting:invoices-and-payments";
export const PAYMENTS_DB = "accounting:payments";
export const ENTRIES_DB = "accounting:journal-entries";
export const LINES_DB = "accounting:journal-lines";
export const COA_DB = "accounting:chart-of-accounts";

/** Custom-column ids for the Stripe references (part 2 names, kept). */
export const COL_STRIPE_SESSION_ID = "stripeSessionId";
export const COL_STRIPE_PAYMENT_INTENT_ID = "stripePaymentIntentId";
export const COL_STRIPE_PAYMENT_ID = "stripePaymentId";
export const COL_STRIPE_REFUND_ID = "stripeRefundId";
/** Custom column on a refund payment row naming the original payment row. */
export const COL_STRIPE_REFUND_OF = "stripeRefundOf";

/** Cash and receivables accounts, found by code in the invoice's
 *  entity chart, never by hardcoded id (Entity 2's copies are
 *  "ac1-ent2" and friends; see src/lib/accounting.ts). */
export const CASH_ACCOUNT_CODE = "1000";
export const RECEIVABLES_ACCOUNT_CODE = "1100";

const CREATED_BY = "Ron Burgundy";

export type RecordStripePaymentInput = {
  /** Invoice row id, e.g. "in3". */
  invoiceId: string;
  /** Amount Stripe reports, in minor units (cents). */
  amountCents: number;
  /** Stripe payment intent id, e.g. "pi_...". Falls back to the
   *  Checkout Session id when a payment has no intent yet. */
  stripePaymentId: string;
  /** Checkout Session id, e.g. "cs_...". */
  stripeSessionId?: string;
  /** Payment date (YYYY-MM-DD). Defaults to today. */
  date?: string;
  /** Stripe event id, for duplicate-delivery dedupe. */
  eventId?: string;
  /** Payment method recorded on the payment row: Card (default), Wire,
   *  or ACH. A wire payment is only recorded through the admin-confirmed
   *  wire route, never on send alone. */
  method?: string;
  /** Actor for the audit-trail entry (the signed-in admin, or "Stripe"
   *  for a webhook). Defaults to "Stripe". */
  actor?: string;
};

export type RecordStripePaymentResult = {
  ok: true;
  /** True when the payment was already recorded: nothing was created. */
  alreadyRecorded: boolean;
  /** True when this call recognised a duplicate webhook event id. */
  duplicateEvent: boolean;
  paymentId: string;
  paymentNumber: string;
  journalEntryId: string | null;
  journalEntryNumber: string | null;
  invoiceStatus: string;
  amountPaid: number;
  amountOwed: number;
};

/** YYYY-MM-DD in UTC from a Stripe unix timestamp (seconds). */
export function stripeDate(timestampSeconds: number | null | undefined): string {
  const d = timestampSeconds ? new Date(timestampSeconds * 1000) : new Date();
  const p = (n: number) => (n < 10 ? "0" : "") + n;
  return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate());
}

/** Minor units (cents) to whole dollars, rounded to the cent. */
export function centsToDollars(cents: number): number {
  return Math.round(cents) / 100;
}

/** A provider amount must be a positive whole number of cents. A
 *  zero, negative, fractional, or non-finite amount is a malformed
 *  event, never a payment to guess at. */
export function assertStripeAmountCents(amountCents: number, label = "Stripe amount"): number {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new Error(`${label} must be a positive whole number of cents.`);
  }
  return amountCents;
}

/**
 * Plan one refund against one original payment (A05). Stripe's
 * charge.refunded reports amount_refunded cumulatively, while a
 * refund object reports its own amount, so the caller says which
 * shape it holds. The incremental amount is what may post; a
 * cumulative replay at or below what already posted posts nothing,
 * and any amount past the original payment is refused outright
 * instead of being clamped into a smaller refund than Stripe made.
 */
export function planStripeRefund(input: {
  originalCents: number;
  priorRefundCents: number;
  amountCents: number;
  cumulative?: boolean;
}): { incrementalCents: number; alreadyRecorded: boolean; refundedTotalCents: number } {
  assertStripeAmountCents(input.originalCents, "Original Stripe payment amount");
  assertStripeAmountCents(input.amountCents, "Stripe refund amount");
  if (!Number.isSafeInteger(input.priorRefundCents) || input.priorRefundCents < 0) {
    throw new Error("Prior Stripe refunds must be a whole number of cents, zero or more.");
  }
  if (input.priorRefundCents > input.originalCents) {
    throw new Error("Recorded refunds already exceed the original Stripe payment. Review before posting another refund.");
  }
  const refundedTotalCents = input.cumulative
    ? input.amountCents
    : input.priorRefundCents + input.amountCents;
  if (refundedTotalCents > input.originalCents) {
    throw new Error("That refund exceeds the original Stripe payment, so it cannot be recorded against this invoice.");
  }
  const incrementalCents = refundedTotalCents - input.priorRefundCents;
  return {
    incrementalCents: Math.max(0, incrementalCents),
    alreadyRecorded: incrementalCents <= 0,
    refundedTotalCents: Math.max(input.priorRefundCents, refundedTotalCents),
  };
}

/** One refund that makes up a charge's cumulative amount_refunded. */
export type StripeRefundConstituent = {
  /** Stripe refund id (re_...), this refund's own idempotency key. */
  refundId: string;
  /** This refund's own amount, never the cumulative total. */
  amountCents: number;
};

/** A candidate constituent before it is checked against the
 *  charge.refunded event that reported the cumulative total. */
export type StripeRefundConstituentCandidate = StripeRefundConstituent & {
  /** Stripe creation time, in seconds. Omitted only for a refund
   *  named in the event payload itself, whose presence in that
   *  snapshot already proves it existed when the event was made. */
  created?: number;
  /** True when the event payload named this refund. Payload
   *  refunds are snapshot truth, so they win over fetched-only
   *  refunds when the cumulative cap forces a choice. */
  fromEventPayload?: boolean;
};

/**
 * Pick the constituents that belong to one charge.refunded event.
 *
 * A delayed delivery is the trap: the event reports the
 * cumulative amount_refunded as of event.created, but fetching
 * the charge's refunds at delivery time can return refunds
 * created after the event. Posting those here would backdate
 * them to the event date and overstate the event's cumulative
 * total, so candidates created after the event are excluded;
 * each excluded refund posts from its own later event instead.
 * The selected total is also capped at the event's cumulative
 * amount, which covers a refund created in the same second as
 * the event but after its snapshot, or one that was still
 * pending at the event and has since succeeded: neither was in
 * amount_refunded, so neither may post under this event. A
 * candidate that would overshoot the cap is skipped, so a
 * smaller constituent can still fill the cumulative total
 * exactly; any shortfall left over stays a pending
 * reconciliation in recordStripeRefund.
 */
export function selectStripeRefundConstituentsForEvent(input: {
  candidates: readonly StripeRefundConstituentCandidate[];
  /** The webhook event's creation time, in seconds. */
  eventCreated: number;
  /** The event's cumulative amount_refunded, in cents. */
  cumulativeCents: number;
}): StripeRefundConstituent[] {
  assertStripeAmountCents(input.cumulativeCents, "Cumulative Stripe refund amount");
  if (!Number.isSafeInteger(input.eventCreated) || input.eventCreated < 0) {
    throw new Error("Stripe event creation time must be a whole number of seconds, zero or more.");
  }
  // Dedupe by refund id, keeping the first candidate's amount
  // (callers pass fetched refunds first, so fetched amounts win
  // over payload amounts) while merging the snapshot evidence:
  // the earliest creation time and payload membership either
  // copy carries.
  const byId = new Map<string, Required<Omit<StripeRefundConstituentCandidate, "created">> & { created: number }>();
  for (const c of input.candidates) {
    const refundId = c.refundId?.trim() ?? "";
    if (!refundId || refundId.startsWith("evt_")) continue;
    if (!Number.isSafeInteger(c.amountCents) || c.amountCents <= 0) continue;
    // A creation time that cannot be read cannot prove the
    // refund existed at the event, so it does not post here.
    if (c.created !== undefined && (!Number.isSafeInteger(c.created) || c.created < 0)) continue;
    const created = c.created ?? 0;
    const seen = byId.get(refundId);
    if (seen) {
      seen.created = Math.min(seen.created, created);
      seen.fromEventPayload = seen.fromEventPayload || Boolean(c.fromEventPayload);
    } else {
      byId.set(refundId, {
        refundId,
        amountCents: c.amountCents,
        created,
        fromEventPayload: Boolean(c.fromEventPayload),
      });
    }
  }
  const inSnapshot = [...byId.values()].filter((c) => c.created <= input.eventCreated);
  // Snapshot-named refunds first, then oldest first: when the
  // cap forces a choice, the refunds the event itself named
  // are the ones its cumulative total was made of.
  inSnapshot.sort(
    (a, b) =>
      Number(b.fromEventPayload) - Number(a.fromEventPayload) ||
      a.created - b.created ||
      a.refundId.localeCompare(b.refundId)
  );
  const selected: typeof inSnapshot = [];
  let selectedCents = 0;
  for (const c of inSnapshot) {
    if (selectedCents + c.amountCents > input.cumulativeCents) continue;
    selected.push(c);
    selectedCents += c.amountCents;
  }
  // Post oldest first, as before.
  selected.sort((a, b) => a.created - b.created || a.refundId.localeCompare(b.refundId));
  return selected.map((c) => ({ refundId: c.refundId, amountCents: c.amountCents }));
}

export type RecordStripeRefundInput = {
  /** Snapshot from the signed cumulative event. Never use the cron date. */
  eventCreated?: number;
  /** Worker rechecks this under the same payment lock as a webhook. */
  recoveryTarget?: number;
  /** Invoice row id. Optional when the original payment names it. */
  invoiceId?: string;
  /** Original Stripe payment intent (or session fallback) id. */
  stripePaymentId: string;
  /** Stripe refund id (re_...), the idempotency key for this refund.
   *  For a cumulative charge event with constituentRefunds this is
   *  only the headline refund (the newest one); each constituent
   *  still posts and dedupes under its own id. Omit it when a
   *  cumulative charge event carried no itemized refund ids: the
   *  cumulative total is then saved as a pending reconciliation
   *  and nothing posts until each refund arrives under its own
   *  id. A webhook event id (evt_...) is delivery tracking only
   *  and is never accepted as a refund id; passing one is treated
   *  as omitting the refund id, so the money can never post under
   *  the event id and then post again under the real refund id. */
  refundId?: string;
  amountCents: number;
  /** True when amountCents is Stripe's cumulative amount_refunded. */
  cumulative?: boolean;
  /**
   * Every succeeded refund on the charge, for a cumulative
   * charge.refunded event. Each constituent is reconciled by its
   * own id and own amount, so a later refund.created for an older
   * constituent dedupes instead of posting its amount a second
   * time on top of a cumulative row keyed to the newest refund.
   * The list may be partial (Stripe truncates it): constituents
   * that are present post, and any cumulative shortfall is left
   * unposted for the missing refunds' own events rather than
   * being assigned to a refund it does not belong to. The
   * shortfall is saved as a pending reconciliation (and reported
   * as unreconciledCents / pendingReconciliationCents) until the
   * missing refunds arrive under their own ids. An empty list
   * with no refundId means the charge carried no refund list at
   * all: the whole cumulative total becomes the pending
   * reconciliation and nothing posts yet.
   */
  constituentRefunds?: StripeRefundConstituent[];
  date?: string;
  eventId?: string;
  actor?: string;
};

export type RecordStripeRefundResult = RecordStripePaymentResult & {
  /** Headline refund id, or "" when a cumulative charge event
   *  named no refund id and only a pending reconciliation was
   *  saved. Never a webhook event id. */
  refundId: string;
  refundedTotal: number;
  originalPaymentId: string;
  /** Refund ids this call posted a new row for, in posting order. */
  postedRefundIds: string[];
  /** Cumulative cents not yet attributed to a known refund id:
   *  a charge event's refund list was partial or missing, and
   *  the shortfall is saved as a pending reconciliation. */
  unreconciledCents: number;
  /** Same shortfall, named for the saved pending reconciliation
   *  it represents. Zero once every confirmed refund has posted
   *  under its own id. */
  pendingReconciliationCents: number;
};

async function readCells(db: ActusDb, dbKey: string, id: string): Promise<unknown[] | null> {
  const row = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, id)) as
    | { cells: string }
    | undefined;
  if (!row) return null;
  return JSON.parse(row.cells) as unknown[];
}

async function writeCells(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<void> {
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, id);
}

/** Seed-column index of a label in a database (cells[seedIdx + 1]). */
async function colIndex(db: ActusDb, dbKey: string, label: string): Promise<number> {
  const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as { cols: string } | undefined;
  if (!row) return -1;
  const cols = JSON.parse(row.cols) as [string, string?][];
  return cols.findIndex((c) => c[0] === label);
}

async function readCustom(db: ActusDb, dbKey: string, colId: string, rowId: string): Promise<string> {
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

async function writeCustom(db: ActusDb, dbKey: string, colId: string, rowId: string, value: string): Promise<void> {
  await db
    .prepare(
      "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
    )
    .run(dbKey, colId, rowId, JSON.stringify(value));
}

/** Find the row id holding a custom-column value (e.g. the invoice
 *  whose stripeSessionId is a given Checkout Session id). */
export async function findRowByCustom(
  db: ActusDb,
  dbKey: string,
  colId: string,
  value: string
): Promise<string | null> {
  const rows = (await db
    .prepare("SELECT row_id, value FROM custom_values WHERE db_key = ? AND col_id = ?")
    .all(dbKey, colId)) as { row_id: string; value: string }[];
  for (const r of rows) {
    try {
      if (JSON.parse(r.value) === value) return r.row_id;
    } catch {
      // Not JSON: compare raw.
      if (r.value === value) return r.row_id;
    }
  }
  return null;
}

/** Make sure a Stripe custom column exists (INSERT OR IGNORE, so a
 *  column the Checkout worker already seeded is left exactly as is).
 *  Returns true when the column exists afterwards. */
export async function ensureStripeColumn(db: ActusDb, dbKey: string, colId: string, label: string): Promise<boolean> {
  const max = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM custom_cols WHERE db_key = ?").get(dbKey)) as {
    m: number;
  };
  await db
    .prepare(
      "INSERT OR IGNORE INTO custom_cols (db_key, col_id, label, type, options, target, multi, position) " +
        "VALUES (?, ?, ?, 'text', NULL, NULL, NULL, ?)"
    )
    .run(dbKey, colId, label, max.m + 1);
  const found = await db.prepare("SELECT col_id FROM custom_cols WHERE db_key = ? AND col_id = ?").get(dbKey, colId);
  return !!found;
}

async function ensureStripeEventTable(db: ActusDb): Promise<void> {
  await db.exec(
    "CREATE TABLE IF NOT EXISTS stripe_webhook_events (" +
      "event_id TEXT PRIMARY KEY, type TEXT, invoice_id TEXT, payment_id TEXT, received_at TEXT)"
  );
}

/** Pending refund reconciliations: the highest cumulative
 *  amount_refunded a charge event reported for one original
 *  payment that is not yet attributed to confirmed refund ids.
 *  One row per original Stripe payment; the row is deleted once
 *  refunds posted under their own ids reach the cumulative total.
 *  This is what stops a charge event with no itemized refund list
 *  from posting under the webhook event id (and then again under
 *  the real refund id when refund.created arrives). */
export async function ensureStripeRefundReconciliationTable(db: ActusDb): Promise<void> {
  await db.exec(
    "CREATE TABLE IF NOT EXISTS stripe_refund_reconciliations (" +
      "stripe_payment_id TEXT PRIMARY KEY, invoice_id TEXT, cumulative_cents BIGINT, updated_at TEXT, snapshot_seconds BIGINT, last_attempt_at TEXT, retry_status TEXT)"
  );
  // A table created before migration 0046 exists without the retry
  // columns; CREATE TABLE IF NOT EXISTS alone never adds them, so
  // the retry lease query failed on every tick. Add each column
  // idempotently so pre-0046 databases heal without a migration run.
  for (const column of [
    "invoice_id TEXT", "cumulative_cents BIGINT", "updated_at TEXT",
    "snapshot_seconds BIGINT", "last_attempt_at TEXT", "retry_status TEXT",
  ]) {
    await db.exec(`ALTER TABLE stripe_refund_reconciliations ADD COLUMN IF NOT EXISTS ${column}`);
  }
}

async function nextId(db: ActusDb, dbKey: string, prefix: string): Promise<string> {
  const rows = (await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(dbKey)) as { id: string }[];
  let max = 0;
  for (const r of rows) {
    const m = r.id.match(new RegExp("^" + prefix + "(\\d+)$"));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return prefix + (max + 1);
}

async function nextDocNumber(db: ActusDb, dbKey: string, cellIdx: number, prefix: string): Promise<number> {
  const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(dbKey)) as { cells: string }[];
  let max = 0;
  for (const r of rows) {
    const cells = JSON.parse(r.cells) as unknown[];
    const m = String(cells[cellIdx] || "").match(new RegExp("^" + prefix + "-(\\d+)$"));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

async function insertSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<void> {
  const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey)) as {
    m: number;
  };
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
    .run(dbKey, id, JSON.stringify(cells), pos.m + 1);
}

/** The invoice row id for a Stripe Checkout Session or Payment Intent:
 *  session / intent metadata first, then the invoice's stored Stripe
 *  references, then the client reference. Returns null when nothing
 *  points at a real invoice row. */
export async function findInvoiceForStripe(
  db: ActusDb,
  opts: {
    sessionId?: string | null;
    paymentIntentId?: string | null;
    metadataInvoiceId?: string | null;
    clientReferenceId?: string | null;
  }
): Promise<string | null> {
  const candidates: (string | null | undefined)[] = [
    opts.metadataInvoiceId,
    opts.clientReferenceId,
    opts.sessionId ? await findRowByCustom(db, INVOICES_DB, COL_STRIPE_SESSION_ID, opts.sessionId) : null,
    opts.paymentIntentId ? await findRowByCustom(db, INVOICES_DB, COL_STRIPE_PAYMENT_INTENT_ID, opts.paymentIntentId) : null,
  ];
  for (const id of candidates) {
    if (!id) continue;
    if (await readCells(db, INVOICES_DB, id)) return id;
  }
  return null;
}

/** The invoice a payment row belongs to, from its Invoice marker. */
async function paymentInvoiceId(db: ActusDb, paymentId: string): Promise<string> {
  const cells = await readCells(db, PAYMENTS_DB, paymentId);
  if (!cells) return "";
  const idx = await colIndex(db, PAYMENTS_DB, "Invoice");
  const marker = idx >= 0 ? String(cells[idx + 1] || "") : "";
  const prefix = "@sb:" + INVOICES_DB + ":";
  return marker.startsWith(prefix) ? marker.slice(prefix.length) : "";
}

async function paymentAmountCents(db: ActusDb, paymentId: string): Promise<number> {
  const cells = await readCells(db, PAYMENTS_DB, paymentId);
  if (!cells) return 0;
  const idx = await colIndex(db, PAYMENTS_DB, "Amount");
  return Math.round((idx >= 0 ? Number(cells[idx + 1]) || 0 : 0) * 100);
}

/**
 * Idempotency is scoped to one invoice and one amount (A05). The
 * same Stripe payment id or event id arriving for a different
 * invoice, or for a different amount, is a conflict to surface for
 * reconciliation, never a duplicate to acknowledge against the
 * wrong invoice (which would also recompute that invoice's totals
 * from somebody else's payment).
 */
async function assertExistingPaymentMatches(
  db: ActusDb, paymentId: string, invoiceId: string, amountCents: number
): Promise<void> {
  const ownerInvoice = await paymentInvoiceId(db, paymentId);
  if (!ownerInvoice || ownerInvoice !== invoiceId) {
    throw new Error("That Stripe payment is already recorded on a different invoice. Review it before recording it again.");
  }
  const recordedCents = await paymentAmountCents(db, paymentId);
  if (recordedCents !== amountCents) {
    throw new Error("That Stripe payment is already recorded for a different amount. Review it before recording it again.");
  }
}

/**
 * Record a Stripe-confirmed payment on an invoice: the manual
 * mark-paid flow, server-side, plus the seed-pattern journal posting.
 * Idempotent on the Stripe payment id (and on the webhook event id
 * when one is given): a duplicate call returns the existing payment
 * and creates nothing. Runs in one transaction.
 */
export async function recordStripePayment(
  input: RecordStripePaymentInput,
  db: ActusDb = getDb()
): Promise<RecordStripePaymentResult> {
  return withJournalLock(() => recordStripePaymentLocked(input, db));
}

async function recordStripePaymentLocked(
  input: RecordStripePaymentInput,
  db: ActusDb
): Promise<RecordStripePaymentResult> {
  await ensureStripeEventTable(db);
  await ensureStripeColumn(db, PAYMENTS_DB, COL_STRIPE_PAYMENT_ID, "Stripe payment");
  await ensureStripeColumn(db, INVOICES_DB, COL_STRIPE_SESSION_ID, "Stripe session");
  await ensureStripeColumn(db, INVOICES_DB, COL_STRIPE_PAYMENT_INTENT_ID, "Stripe payment intent");
  await ensureOutboxTables(db).catch(() => undefined);

  assertStripeAmountCents(input.amountCents);
  if (!input.invoiceId?.trim()) throw new Error("A Stripe payment needs the invoice it pays.");
  if (!input.stripePaymentId?.trim()) throw new Error("A Stripe payment needs its Stripe payment id, so a replay can be recognised.");
  const amount = centsToDollars(input.amountCents);
  const date = input.date || localToday();
  assertIsoDate(date, "Payment date");
  const stripePaymentId = input.stripePaymentId;

  let auditInfo: { payNumber: string; paidBefore: number; paidAfter: number } | null = null;
  // The outer handle stays the outer handle. Reassigning db to the
  // transaction client made the post-commit audit below run on the
  // released pool client, where it could join the next request's
  // transaction and vanish on that request's rollback (Codex
  // PR #40). Inside the unit, db is the transaction handle.
  const outerDb = db;
  const result = await withDbTransaction<RecordStripePaymentResult>(db, async (tx) => {
    db = tx;
    // Duplicate webhook delivery: recognised by event id alone.
    if (input.eventId) {
      const seen = (await db
        .prepare("SELECT payment_id FROM stripe_webhook_events WHERE event_id = ?")
        .get(input.eventId)) as { payment_id: string } | undefined;
      if (seen) {
        await assertExistingPaymentMatches(db, seen.payment_id, input.invoiceId, input.amountCents);
        const done = await finishInvoiceTotals(db, input.invoiceId);
        return {
          ok: true,
          alreadyRecorded: true,
          duplicateEvent: true,
          paymentId: seen.payment_id,
          paymentNumber: await paymentNumberFor(db, seen.payment_id),
          journalEntryId: null,
          journalEntryNumber: null,
          invoiceStatus: done.status,
          amountPaid: done.paid,
          amountOwed: done.owed,
        };
      }
    }

    // Same Stripe payment recorded already (e.g. payment_intent.
    // succeeded arriving after checkout.session.completed).
    const existingPaymentId = await findRowByCustom(db, PAYMENTS_DB, COL_STRIPE_PAYMENT_ID, stripePaymentId);
    if (existingPaymentId) {
      await assertExistingPaymentMatches(db, existingPaymentId, input.invoiceId, input.amountCents);
      if (input.eventId) await markEvent(db, input.eventId, "duplicate", input.invoiceId, existingPaymentId);
      const done = await finishInvoiceTotals(db, input.invoiceId);
      return {
        ok: true,
        alreadyRecorded: true,
        duplicateEvent: false,
        paymentId: existingPaymentId,
        paymentNumber: await paymentNumberFor(db, existingPaymentId),
        journalEntryId: null,
        journalEntryNumber: null,
        invoiceStatus: done.status,
        amountPaid: done.paid,
        amountOwed: done.owed,
      };
    }

    // Same Checkout payment recorded already under its session id:
    // the session event arrived before the payment intent existed
    // (session.payment_intent may come back empty), and now the
    // intent event — or the sync — brings the real intent id. Keep
    // the one payment; upgrade its Stripe reference to the intent.
    if (input.stripeSessionId && input.stripeSessionId !== stripePaymentId) {
      const bySession = await findInvoicePaymentByStripeRef(db, input.invoiceId, input.stripeSessionId);
      if (bySession) {
        await assertExistingPaymentMatches(db, bySession, input.invoiceId, input.amountCents);
        if (input.eventId) await markEvent(db, input.eventId, "duplicate", input.invoiceId, bySession);
        if (stripePaymentId.startsWith("pi_")) {
          await writeCustom(db, PAYMENTS_DB, COL_STRIPE_PAYMENT_ID, bySession, stripePaymentId);
          await writeCustom(db, INVOICES_DB, COL_STRIPE_PAYMENT_INTENT_ID, input.invoiceId, stripePaymentId);
        }
        const upgraded = await finishInvoiceTotals(db, input.invoiceId);
        return {
          ok: true,
          alreadyRecorded: true,
          duplicateEvent: false,
          paymentId: bySession,
          paymentNumber: await paymentNumberFor(db, bySession),
          journalEntryId: null,
          journalEntryNumber: null,
          invoiceStatus: upgraded.status,
          amountPaid: upgraded.paid,
          amountOwed: upgraded.owed,
        };
      }
    }

    const invoice = await readCells(db, INVOICES_DB, input.invoiceId);
    if (!invoice) throw new Error("Invoice " + input.invoiceId + " not found.");

    // The payment row, exactly as the manual flow builds it:
    // [payId, PAY-n, invoice marker, amount, date, method], plus the
    // journal entry cell, which the manual flow leaves empty and this
    // path fills with the posting entry below. Method defaults to Card:
    // a Stripe Checkout payment is a card payment, and Card is one of
    // the manual flow's own method options. Wire and ACH arrive here
    // from their own confirmation paths. An unknown method falls back
    // to Card rather than writing a value the books do not know.
    const payId = await nextId(db, PAYMENTS_DB, "pay");
    const payNum = await nextDocNumber(db, PAYMENTS_DB, 1, "PAY");
    const payNumber = "PAY-" + payNum;
    const marker = "@sb:" + INVOICES_DB + ":" + input.invoiceId;

    // The posting entry, seed pattern: "Payment PAY-n received",
    // debit Cash, credit Receivables, balanced, in the invoice's
    // entity. Reject inconsistent or unscoped invoices before posting.
    const entity = await invoiceEntity(db, invoice);
    await lockPeriodBusiness(db, entity);
    await assertPeriodOpen(db, entity, date);
    const allocated = await allocateJournalIds(db, 2);
    const jeId = allocated.entryId;
    const jeNumber = allocated.entryNumber;
    const coa = (
      (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(COA_DB)) as { cells: string }[]
    ).map((r) => JSON.parse(r.cells) as unknown as CoaRow);
    const cashId = accountIdByCode(coa, entity, CASH_ACCOUNT_CODE);
    const recvId = accountIdByCode(coa, entity, RECEIVABLES_ACCOUNT_CODE);
    if (!cashId || !recvId) throw new Error("Cash or receivables account not found for entity " + entity + ".");
    const memo = "Payment " + payNumber + " received";
    await insertSeedRow(db, ENTRIES_DB, jeId, [jeId, jeNumber, date, memo, entity]);
    await insertMeta(db, ENTRIES_DB, jeId, localToday(), CREATED_BY);
    const jlId1 = allocated.lineIds[0];
    const jlId2 = allocated.lineIds[1];
    await insertSeedRow(db, LINES_DB, jlId1, [
      jlId1,
      jeNumber + " - " + CASH_ACCOUNT_CODE + " Business checking",
      jeId,
      cashId,
      amount,
      0,
      memo,
    ]);
    await insertMeta(db, LINES_DB, jlId1, localToday(), CREATED_BY);
    await insertSeedRow(db, LINES_DB, jlId2, [
      jlId2,
      jeNumber + " - " + RECEIVABLES_ACCOUNT_CODE + " Accounts receivable",
      jeId,
      recvId,
      0,
      amount,
      memo,
    ]);
    await insertMeta(db, LINES_DB, jlId2, localToday(), CREATED_BY);

    const method = input.method === "Wire" || input.method === "ACH" ? input.method : "Card";
    const payCells: unknown[] = [payId, payNumber, marker, amount, date, method, jeId];
    const paymentOwner = await colIndex(db, PAYMENTS_DB, "Entity");
    if (paymentOwner >= 0) {
      while (payCells.length <= paymentOwner + 1) payCells.push("");
      payCells[paymentOwner + 1] = entity;
    }
    await insertSeedRow(db, PAYMENTS_DB, payId, payCells);
    await insertMeta(db, PAYMENTS_DB, payId, localToday(), CREATED_BY);
    await writeCustom(db, PAYMENTS_DB, COL_STRIPE_PAYMENT_ID, payId, stripePaymentId);

    // The invoice's Stripe references, so the invoice shows them.
    // Only a real payment intent id belongs in the intent column:
    // when a Checkout Session carries no intent yet, the session id
    // is the payment's dedupe key but not a payment intent, and the
    // real intent id is filled in when it arrives (see the
    // session-id dedupe above).
    if (input.stripeSessionId) await writeCustom(db, INVOICES_DB, COL_STRIPE_SESSION_ID, input.invoiceId, input.stripeSessionId);
    if (stripePaymentId.startsWith("pi_")) {
      await writeCustom(db, INVOICES_DB, COL_STRIPE_PAYMENT_INTENT_ID, input.invoiceId, stripePaymentId);
    }

    // Period recheck under the business lock before commit (F10).
    await assertPeriodOpen(db, entity, date);
    const done = await finishInvoiceTotals(db, input.invoiceId);
    if (input.eventId) await markEvent(db, input.eventId, "recorded", input.invoiceId, payId);
    // R05: payment-received joins the payment transaction. The
    // payment row is the source record; a duplicate webhook returns
    // above and enqueues nothing.
    await enqueueOutboxEvent(db, {
      entity,
      eventType: "payment-received",
      sourceId: PAYMENTS_DB,
      recordDbKey: PAYMENTS_DB,
      recordId: payId,
      recordRevision: "1",
      payload: {
        title: payNumber, invoice: marker, invoiceId: input.invoiceId,
        amount, date, method, status: done.status,
      },
      origin: "stripe",
    });
    auditInfo = { payNumber, paidBefore: done.paid - amount, paidAfter: done.paid };
    return {
      ok: true,
      alreadyRecorded: false,
      duplicateEvent: false,
      paymentId: payId,
      paymentNumber: payNumber,
      journalEntryId: jeId,
      journalEntryNumber: jeNumber,
      invoiceStatus: done.status,
      amountPaid: done.paid,
      amountOwed: done.owed,
    };
  });
  // The payment is logged in the audit trail after the commit (Dec 10,
  // 2026, item 7): invoice id, payment number, amount, and the paid
  // total before/after. Duplicates return early above and are not
  // logged: only a fresh recording is an event worth proving.
  if (auditInfo) await processOutbox(outerDb, { limit: 10 }).catch(() => []);
  const audit = auditInfo as { payNumber: string; paidBefore: number; paidAfter: number } | null;
  if (audit) {
    await logStripePayment(outerDb, input.actor ?? "Stripe", input.invoiceId, audit.payNumber, amount, audit.paidBefore, audit.paidAfter);
  }
  return result;
}

/**
 * Record a Stripe refund against the payment it reverses (A05).
 * The refund is a negative payment row on the same invoice, so the
 * invoice totals recompute from payments exactly as they do for a
 * manual correction, plus a balanced journal entry debiting
 * Receivables and crediting Cash in the invoice's business. It is
 * idempotent by refund id and by webhook event id, partial refunds
 * accumulate against the original payment only, and a refund dated
 * in a closed period is refused by the same period lock as a
 * payment: the correction then posts in an open period. A
 * cumulative charge event reconciles its constituent refunds one
 * by one under their own ids; when it carries no itemized refund
 * ids (or only some of them), the unattributed cumulative
 * shortfall is saved as a pending reconciliation and posts
 * nothing, so each refund still posts exactly once, under its
 * own id, when its own event arrives. The webhook event id is
 * delivery tracking only, never a refund idempotency key: an
 * event first recorded as pending (no itemized list, or a
 * partial one) does not block its own replay once constituents
 * are available, because each constituent still dedupes under
 * its refund id. The
 * whole read-plan-post unit
 * runs under a transaction-scoped lock on the original payment,
 * taken before any refund state is read, so another process
 * delivering a refund for the same payment waits and then sees
 * this unit's rows instead of planning against the same prior
 * total.
 */
export async function recordStripeRefund(
  input: RecordStripeRefundInput,
  db: ActusDb = getDb()
): Promise<RecordStripeRefundResult> {
  return withJournalLock(() => recordStripeRefundLocked(input, db));
}

async function recordStripeRefundLocked(
  input: RecordStripeRefundInput,
  db: ActusDb
): Promise<RecordStripeRefundResult> {
  assertStripeAmountCents(input.amountCents, "Stripe refund amount");
  if (!input.stripePaymentId?.trim()) throw new Error("A Stripe refund needs the original Stripe payment id.");
  // A webhook event id is delivery tracking only. Treating it as
  // a refund id is the double-post: the cumulative remainder
  // posts under evt_..., then the real refund id arrives and
  // looks new, so the same money posts a second time. An evt_...
  // refundId therefore means "no refund id known yet".
  const refundId =
    input.refundId?.trim() && !input.refundId.trim().startsWith("evt_")
      ? input.refundId.trim()
      : undefined;
  if (!refundId && !input.cumulative) {
    throw new Error("A Stripe refund needs its refund id, so a replay can be recognised.");
  }
  const date = input.date || localToday();
  assertIsoDate(date, "Refund date");

  // Constituent refunds of a cumulative charge event, deduped by
  // id. The same id at two amounts is inconsistent Stripe data:
  // refuse it instead of picking one amount to post.
  const constituents: StripeRefundConstituent[] = [];
  if (input.constituentRefunds?.length) {
    if (!input.cumulative) {
      throw new Error("Constituent refunds only reconcile a cumulative charge refund. Send each refund on its own, or mark the amount cumulative.");
    }
    const byId = new Map<string, number>();
    for (const c of input.constituentRefunds) {
      if (!c.refundId?.trim() || c.refundId.trim().startsWith("evt_")) {
        throw new Error("A constituent Stripe refund needs its refund id, so a replay can be recognised.");
      }
      assertStripeAmountCents(c.amountCents, "Constituent Stripe refund amount");
      const seenAmount = byId.get(c.refundId);
      if (seenAmount !== undefined && seenAmount !== c.amountCents) {
        throw new Error("That Stripe refund is listed at two different amounts. Review it before recording it.");
      }
      if (seenAmount === undefined) {
        byId.set(c.refundId, c.amountCents);
        constituents.push({ refundId: c.refundId, amountCents: c.amountCents });
      }
    }
  }

  await ensureStripeEventTable(db);
  await ensureStripeRefundReconciliationTable(db);
  await ensureStripeColumn(db, PAYMENTS_DB, COL_STRIPE_PAYMENT_ID, "Stripe payment");
  await ensureStripeColumn(db, PAYMENTS_DB, COL_STRIPE_REFUND_ID, "Stripe refund");
  await ensureStripeColumn(db, PAYMENTS_DB, COL_STRIPE_REFUND_OF, "Refund of payment");

  const outerDb = db;
  let auditInfo: { payNumber: string; invoiceId: string; amount: number; paidBefore: number; paidAfter: number } | null = null;
  const result = await withDbTransaction<RecordStripeRefundResult>(db, async (tx) => {
    db = tx;
    // Cross-process lock first, before any refund state or
    // idempotency row is read. withJournalLock only serializes
    // this process; two processes delivering refunds for the same
    // original payment could otherwise both read the same prior
    // total, both plan against it, and both post. The advisory
    // transaction lock is keyed to the original Stripe payment
    // and held until commit, so the second process waits, then
    // re-reads prior refunds and idempotency under the lock and
    // sees the first process's rows. Refund ids are locked too,
    // in sorted order, so the same refund id claimed against two
    // different payments cannot post twice either.
    await db
      .prepare("SELECT pg_advisory_xact_lock(hashtext(?))")
      .get("actus-stripe-refund-payment:" + input.stripePaymentId);
    const refundIdsToLock = [
      ...new Set([...(refundId ? [refundId] : []), ...constituents.map((c) => c.refundId)]),
    ].sort();
    for (const lockId of refundIdsToLock) {
      await db
        .prepare("SELECT pg_advisory_xact_lock(hashtext(?))")
        .get("actus-stripe-refund:" + lockId);
    }

    const originalPaymentId = await findRowByCustom(db, PAYMENTS_DB, COL_STRIPE_PAYMENT_ID, input.stripePaymentId);
    if (!originalPaymentId) {
      throw new Error("That Stripe payment is not recorded, so its refund cannot be recorded yet. Record the payment first, then replay the refund.");
    }
    // Lock the original payment row itself for this transaction,
    // still before prior refunds, the event table, or any refund
    // idempotency row is read.
    const lockedOriginal = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ? FOR UPDATE")
      .get(PAYMENTS_DB, originalPaymentId)) as { cells: string } | undefined;
    if (!lockedOriginal) {
      throw new Error("That Stripe payment is not recorded, so its refund cannot be recorded yet. Record the payment first, then replay the refund.");
    }
    const invoiceId = await paymentInvoiceId(db, originalPaymentId);
    if (!invoiceId) throw new Error("The original Stripe payment names no invoice. Review before posting its refund.");
    if (input.invoiceId && input.invoiceId !== invoiceId) {
      throw new Error("That Stripe refund belongs to a different invoice. Review it before recording it again.");
    }
    const invoice = await readCells(db, INVOICES_DB, invoiceId);
    if (!invoice) throw new Error("Invoice " + invoiceId + " not found.");
    const originalCents = await paymentAmountCents(db, originalPaymentId);
    // Serialize with every other posting for this business before
    // any duplicate path recomputes invoice totals in finish().
    // The original-payment lock alone does not serialize a new
    // payment, or a refund of another payment, on this invoice:
    // finishInvoiceTotals could read stale rows, wait on that
    // transaction's invoice update, then overwrite its totals.
    const entity = await invoiceEntity(db, invoice);
    await lockPeriodBusiness(db, entity);

    // Prior refunds of this payment: negative payment rows naming it.
    const refundRows = (await db
      .prepare("SELECT row_id, value FROM custom_values WHERE db_key = ? AND col_id = ?")
      .all(PAYMENTS_DB, COL_STRIPE_REFUND_OF)) as { row_id: string; value: string }[];
    let priorRefundCents = 0;
    for (const r of refundRows) {
      let of = "";
      try { of = String(JSON.parse(r.value) ?? ""); } catch { of = r.value; }
      if (of !== originalPaymentId) continue;
      priorRefundCents += Math.abs(await paymentAmountCents(db, r.row_id));
    }
    if (priorRefundCents > originalCents) {
      throw new Error("Recorded refunds already exceed the original Stripe payment. Review before posting another refund.");
    }
    if (input.cumulative && input.amountCents > originalCents) {
      throw new Error("That refund exceeds the original Stripe payment, so it cannot be recorded against this invoice.");
    }

    // Pending reconciliation target: the highest cumulative
    // amount_refunded seen for this payment. A cumulative event
    // raises it; an individual refund leaves it and posts toward
    // it under its own id. Whatever part of the target is not
    // yet posted under a confirmed refund id stays saved here
    // instead of posting under a substitute id.
    const pendingRow = (await db
      .prepare("SELECT cumulative_cents, snapshot_seconds FROM stripe_refund_reconciliations WHERE stripe_payment_id = ?")
      .get(input.stripePaymentId)) as { cumulative_cents: number | string; snapshot_seconds?: number | string } | undefined;
    const storedTargetCents = pendingRow ? Number(pendingRow.cumulative_cents) || 0 : 0;
    const targetCents = input.cumulative
      ? Math.max(storedTargetCents, input.amountCents)
      : storedTargetCents;
    if (input.recoveryTarget !== undefined && storedTargetCents !== input.recoveryTarget) {
      throw new Error("Refund target changed. Refresh the pending queue.");
    }
    const snapshotSeconds = targetCents > storedTargetCents
      ? input.eventCreated ?? null
      : pendingRow?.snapshot_seconds ?? (input.cumulative && input.amountCents === storedTargetCents ? input.eventCreated ?? null : null);
    const pendingFor = (refundedTotalCents: number) =>
      Math.max(0, targetCents - refundedTotalCents);

    const finish = async (
      paymentId: string, alreadyRecorded: boolean, duplicateEvent: boolean,
      journalEntryId: string | null, journalEntryNumber: string | null,
      refundedTotalCents: number,
      postedRefundIds: string[] = []
    ): Promise<RecordStripeRefundResult> => {
      // Persist the pending reconciliation in the same
      // transaction as any posting: save the target while part
      // of it is still unattributed, clear it once refunds
      // posted under their own ids reach it.
      if (pendingFor(refundedTotalCents) > 0) {
        await db
          .prepare(
            "INSERT INTO stripe_refund_reconciliations (stripe_payment_id, invoice_id, cumulative_cents, updated_at, snapshot_seconds) " +
              "VALUES (?, ?, ?, ?, ?) ON CONFLICT (stripe_payment_id) DO UPDATE SET " +
              "invoice_id = excluded.invoice_id, cumulative_cents = excluded.cumulative_cents, " +
              "updated_at = excluded.updated_at, snapshot_seconds = excluded.snapshot_seconds"
          )
          .run(input.stripePaymentId, invoiceId, targetCents, new Date().toISOString(), snapshotSeconds);
      } else if (storedTargetCents > 0) {
        await db
          .prepare("DELETE FROM stripe_refund_reconciliations WHERE stripe_payment_id = ?")
          .run(input.stripePaymentId);
      }
      const done = await finishInvoiceTotals(db, invoiceId);
      return {
        ok: true, alreadyRecorded, duplicateEvent,
        paymentId, paymentNumber: await paymentNumberFor(db, paymentId),
        journalEntryId, journalEntryNumber,
        invoiceStatus: done.status, amountPaid: done.paid, amountOwed: done.owed,
        refundId:
          refundId ??
          postedRefundIds[postedRefundIds.length - 1] ??
          constituents[constituents.length - 1]?.refundId ??
          "",
        refundedTotal: centsToDollars(refundedTotalCents),
        originalPaymentId,
        postedRefundIds,
        unreconciledCents: pendingFor(refundedTotalCents),
        pendingReconciliationCents: pendingFor(refundedTotalCents),
      };
    };

    // Duplicate delivery by event id. It must name a refund of
    // this same payment, or the original payment itself when the
    // event posted no refund row. One exception: an event first
    // recorded while its refunds were still pending (no itemized
    // list, or a partial list leaving a pending shortfall) is
    // not finished business. Replaying that same event once its
    // constituents are available must process them, or the
    // pending money could never post from this delivery; refund
    // id dedupe below is what stops any constituent that already
    // posted from posting twice. A replay carrying no unrecorded
    // constituent is still a plain duplicate.
    if (input.eventId) {
      const seen = (await db
        .prepare("SELECT payment_id, type FROM stripe_webhook_events WHERE event_id = ?")
        .get(input.eventId)) as { payment_id: string; type: string | null } | undefined;
      if (seen) {
        if (seen.payment_id !== originalPaymentId &&
            (await readCustom(db, PAYMENTS_DB, COL_STRIPE_REFUND_OF, seen.payment_id)) !== originalPaymentId) {
          throw new Error("That Stripe event is already recorded against a different payment. Review it before recording it again.");
        }
        // Still pending: recorded as pending, or a saved
        // shortfall remains, and the cumulative target (this
        // delivery included) is not yet fully posted. Once it
        // is, this event is finished and stays a duplicate.
        const pendingEvent =
          (seen.type === "refund-pending-reconciliation" ||
            storedTargetCents > priorRefundCents) &&
          targetCents > priorRefundCents;
        let hasUnrecordedConstituent = false;
        if (pendingEvent) {
          for (const c of constituents) {
            if (!(await findRowByCustom(db, PAYMENTS_DB, COL_STRIPE_REFUND_ID, c.refundId))) {
              hasUnrecordedConstituent = true;
              break;
            }
          }
        }
        if (!hasUnrecordedConstituent) {
          return finish(seen.payment_id, true, true, null, null, priorRefundCents);
        }
        // Fall through and process the constituents. The event
        // row stays as first recorded (markEvent is insert-or-
        // ignore); once the pending shortfall clears, a further
        // replay of this event is a duplicate again.
      }
    }

    // A cumulative charge event with no itemized refund ids:
    // save the cumulative total as a pending reconciliation and
    // post nothing. Posting the remainder under a substitute id
    // (the webhook event id) is what double-posted: the real
    // refund id arriving later looked new. Each confirmed
    // refund posts under its own id when its event arrives, and
    // finish() clears the pending row once they reach the
    // cumulative total. The event id is recorded for delivery
    // tracking only.
    if (!constituents.length && !refundId) {
      const alreadyPosted = input.amountCents <= priorRefundCents;
      const alreadyPending = storedTargetCents >= input.amountCents;
      if (input.eventId) {
        await markEvent(
          db, input.eventId,
          alreadyPosted ? "duplicate-refund" : "refund-pending-reconciliation",
          invoiceId, originalPaymentId
        );
      }
      return finish(
        originalPaymentId, alreadyPosted || alreadyPending, false,
        null, null, priorRefundCents
      );
    }

    // What may post, item by item. With constituents, each item
    // is one refund at its own amount; without them, the single
    // item is this refund, or the cumulative remainder keyed to
    // a real refund id the caller named.
    type RefundItem = { refundId: string; amountCents: number; existingPaymentId: string | null };
    const items: RefundItem[] = [];
    if (constituents.length) {
      for (const c of constituents) {
        const existingPaymentId = await findRowByCustom(db, PAYMENTS_DB, COL_STRIPE_REFUND_ID, c.refundId);
        if (existingPaymentId) {
          if ((await readCustom(db, PAYMENTS_DB, COL_STRIPE_REFUND_OF, existingPaymentId)) !== originalPaymentId) {
            throw new Error("That Stripe refund is already recorded against a different payment. Review it before recording it again.");
          }
          const recordedCents = Math.abs(await paymentAmountCents(db, existingPaymentId));
          if (recordedCents !== c.amountCents) {
            throw new Error("That Stripe refund is already recorded for a different amount. Review it before recording it again.");
          }
        }
        items.push({ refundId: c.refundId, amountCents: c.amountCents, existingPaymentId });
      }
    } else if (refundId) {
      const existingPaymentId = await findRowByCustom(db, PAYMENTS_DB, COL_STRIPE_REFUND_ID, refundId);
      if (existingPaymentId) {
        if ((await readCustom(db, PAYMENTS_DB, COL_STRIPE_REFUND_OF, existingPaymentId)) !== originalPaymentId) {
          throw new Error("That Stripe refund is already recorded against a different payment. Review it before recording it again.");
        }
        if (!input.cumulative) {
          const recordedCents = Math.abs(await paymentAmountCents(db, existingPaymentId));
          if (recordedCents !== input.amountCents) {
            throw new Error("That Stripe refund is already recorded for a different amount. Review it before recording it again.");
          }
          if (input.eventId) await markEvent(db, input.eventId, "duplicate-refund", invoiceId, existingPaymentId);
          return finish(existingPaymentId, true, false, null, null, priorRefundCents);
        }
        // A cumulative amount at or below what already posted is
        // a replay. A cumulative amount above it, keyed to a
        // refund that already posted, means the increase belongs
        // to some other refund: posting the remainder under this
        // id would double-post when that refund's own event
        // arrives, so refuse it until the constituents are known.
        const plan = planStripeRefund({
          originalCents, priorRefundCents,
          amountCents: input.amountCents, cumulative: true,
        });
        if (plan.alreadyRecorded) {
          if (input.eventId) await markEvent(db, input.eventId, "duplicate-refund", invoiceId, existingPaymentId);
          return finish(existingPaymentId, true, false, null, null, plan.refundedTotalCents);
        }
        throw new Error(
          "That cumulative Stripe refund grew past the refund already recorded under this refund id. " +
          "Reconcile the charge's constituent refunds individually before recording the increase."
        );
      }
      const plan = planStripeRefund({
        originalCents, priorRefundCents,
        amountCents: input.amountCents, cumulative: input.cumulative,
      });
      if (plan.alreadyRecorded) {
        // A cumulative replay at or below the posted total:
        // nothing new to post, and no second row for the money.
        if (input.eventId) await markEvent(db, input.eventId, "duplicate-refund", invoiceId, originalPaymentId);
        return finish(originalPaymentId, true, false, null, null, plan.refundedTotalCents);
      }
      items.push({ refundId, amountCents: plan.incrementalCents, existingPaymentId: null });
    }

    const toPost = items.filter((i) => !i.existingPaymentId);
    const postedTotalCents = priorRefundCents + toPost.reduce((s, i) => s + i.amountCents, 0);
    if (postedTotalCents > originalCents) {
      throw new Error("That refund exceeds the original Stripe payment, so it cannot be recorded against this invoice.");
    }
    if (!toPost.length) {
      const lastExisting = items[items.length - 1]?.existingPaymentId ?? originalPaymentId;
      if (input.eventId) await markEvent(db, input.eventId, "duplicate-refund", invoiceId, lastExisting);
      return finish(lastExisting, true, false, null, null, priorRefundCents);
    }

    await assertPeriodOpen(db, entity, date);
    const coa = (
      (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(COA_DB)) as { cells: string }[]
    ).map((r) => JSON.parse(r.cells) as unknown as CoaRow);
    const cashId = accountIdByCode(coa, entity, CASH_ACCOUNT_CODE);
    const recvId = accountIdByCode(coa, entity, RECEIVABLES_ACCOUNT_CODE);
    if (!cashId || !recvId) throw new Error("Cash or receivables account not found for entity " + entity + ".");
    const paymentOwner = await colIndex(db, PAYMENTS_DB, "Entity");
    const marker = "@sb:" + INVOICES_DB + ":" + invoiceId;

    let lastPayId = originalPaymentId;
    let lastPayNumber = "";
    let lastEntryId: string | null = null;
    let lastEntryNumber: string | null = null;
    let postedCents = 0;
    for (const item of toPost) {
      const amount = centsToDollars(item.amountCents);
      const allocated = await allocateJournalIds(db, 2);
      const payId = await nextId(db, PAYMENTS_DB, "pay");
      const payNumber = "PAY-" + (await nextDocNumber(db, PAYMENTS_DB, 1, "PAY"));
      const memo = "Refund " + payNumber + " issued";
      await insertSeedRow(db, ENTRIES_DB, allocated.entryId, [allocated.entryId, allocated.entryNumber, date, memo, entity]);
      await insertMeta(db, ENTRIES_DB, allocated.entryId, localToday(), CREATED_BY);
      await insertSeedRow(db, LINES_DB, allocated.lineIds[0], [
        allocated.lineIds[0],
        allocated.entryNumber + " - " + RECEIVABLES_ACCOUNT_CODE + " Accounts receivable",
        allocated.entryId, recvId, amount, 0, memo,
      ]);
      await insertMeta(db, LINES_DB, allocated.lineIds[0], localToday(), CREATED_BY);
      await insertSeedRow(db, LINES_DB, allocated.lineIds[1], [
        allocated.lineIds[1],
        allocated.entryNumber + " - " + CASH_ACCOUNT_CODE + " Business checking",
        allocated.entryId, cashId, 0, amount, memo,
      ]);
      await insertMeta(db, LINES_DB, allocated.lineIds[1], localToday(), CREATED_BY);

      const payCells: unknown[] = [payId, payNumber, marker, -amount, date, "Refund", allocated.entryId];
      if (paymentOwner >= 0) {
        while (payCells.length <= paymentOwner + 1) payCells.push("");
        payCells[paymentOwner + 1] = entity;
      }
      await insertSeedRow(db, PAYMENTS_DB, payId, payCells);
      await insertMeta(db, PAYMENTS_DB, payId, localToday(), CREATED_BY);
      await writeCustom(db, PAYMENTS_DB, COL_STRIPE_REFUND_ID, payId, item.refundId);
      await writeCustom(db, PAYMENTS_DB, COL_STRIPE_REFUND_OF, payId, originalPaymentId);

      lastPayId = payId;
      lastPayNumber = payNumber;
      lastEntryId = allocated.entryId;
      lastEntryNumber = allocated.entryNumber;
      postedCents += item.amountCents;
    }

    await assertPeriodOpen(db, entity, date);
    const done = await finish(
      lastPayId, false, false, lastEntryId, lastEntryNumber,
      postedTotalCents, toPost.map((i) => i.refundId)
    );
    if (input.eventId) await markEvent(db, input.eventId, "refund-recorded", invoiceId, lastPayId);
    const postedAmount = centsToDollars(postedCents);
    auditInfo = {
      payNumber: lastPayNumber, invoiceId, amount: postedAmount,
      paidBefore: done.amountPaid + postedAmount, paidAfter: done.amountPaid,
    };
    return done;
  });
  const audit = auditInfo as { payNumber: string; invoiceId: string; amount: number; paidBefore: number; paidAfter: number } | null;
  if (audit) {
    await logAuditEvent(outerDb, {
      detail: `Recorded a Stripe refund of $${audit.amount.toFixed(2)} on invoice ${audit.invoiceId} (${audit.payNumber})`,
      dbKey: INVOICES_DB,
      dbLabel: "Invoices and payments",
      rowId: audit.invoiceId,
      actor: input.actor ?? "Stripe",
      before: `$${audit.paidBefore.toFixed(2)} paid`,
      after: `$${audit.paidAfter.toFixed(2)} paid`,
    });
  }
  return result;
}

/** Entity of an invoice, from its own posting entry; Entity 1 default. */
async function invoiceEntity(db: ActusDb, invoiceCells: unknown[]): Promise<string> {
  const jeIdx = await colIndex(db, INVOICES_DB, "Journal entry");
  const jeId = jeIdx >= 0 ? String(invoiceCells[jeIdx + 1] || "") : "";
  const idx = await colIndex(db, INVOICES_DB, "Entity");
  const owner = idx >= 0 ? String(invoiceCells[idx + 1] || "").trim() : "";
  const entry = jeId ? await readCells(db, ENTRIES_DB, jeId) : null;
  if (jeId && !entry) throw new Error("Invoice journal entry missing. Review before posting.");
  const entIdx = await colIndex(db, ENTRIES_DB, "Entity");
  const posted = entry && entIdx >= 0 ? String(entry[entIdx + 1] || "").trim() : "";
  if (owner && posted && owner !== posted) throw new Error("Invoice and journal entry belong to different businesses.");
  if (!owner && !posted) throw new Error("Missing invoice business. Review before posting.");
  return owner || posted;
}

/** Next journal-line id after a claimed one (ids are jl1, jl2, ...). */
async function nextLineIdAfter(db: ActusDb, claimedId: string): Promise<string> {
  const n = Number(claimedId.replace(/^jl/, "")) || 0;
  const rows = (await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(LINES_DB)) as { id: string }[];
  let max = n;
  for (const r of rows) {
    const m = r.id.match(/^jl(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return "jl" + (max + 1);
}

async function paymentNumberFor(db: ActusDb, paymentId: string): Promise<string> {
  const cells = await readCells(db, PAYMENTS_DB, paymentId);
  return cells ? String(cells[1] || "") : "";
}

/** The payment on one invoice whose Stripe reference is `ref`
 *  (a payment intent id, or a Checkout Session id used as the
 *  reference when the intent was not known yet). */
async function findInvoicePaymentByStripeRef(db: ActusDb, invoiceId: string, ref: string): Promise<string | null> {
  const payInvIdx = await colIndex(db, PAYMENTS_DB, "Invoice");
  if (payInvIdx < 0) return null;
  const marker = "@sb:" + INVOICES_DB + ":" + invoiceId;
  for (const r of (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(PAYMENTS_DB)) as {
    id: string;
    cells: string;
  }[]) {
    const cells = JSON.parse(r.cells) as unknown[];
    if (String(cells[payInvIdx + 1] || "") !== marker) continue;
    if ((await readCustom(db, PAYMENTS_DB, COL_STRIPE_PAYMENT_ID, r.id)) === ref) return r.id;
  }
  return null;
}

async function markEvent(db: ActusDb, eventId: string, type: string, invoiceId: string, paymentId: string): Promise<void> {
  await db
    .prepare(
      "INSERT OR IGNORE INTO stripe_webhook_events (event_id, type, invoice_id, payment_id, received_at) VALUES (?, ?, ?, ?, ?)"
    )
    .run(eventId, type, invoiceId, paymentId, new Date().toISOString());
}

/**
 * Recompute an invoice from its payments, mirroring
 * q2cRecomputeInvoice in the client: Amount paid is the sum of its
 * payments, Amount owed is amount minus paid (never below zero),
 * Status is Paid when paid covers the amount, Partially paid when
 * something is paid, otherwise the stored status (Draft stays Draft).
 * Returns the new totals.
 */
export async function finishInvoiceTotals(
  db: ActusDb,
  invoiceId: string
): Promise<{ paid: number; owed: number; status: string }> {
  const invoice = await readCells(db, INVOICES_DB, invoiceId);
  if (!invoice) throw new Error("Invoice " + invoiceId + " not found.");
  const amtIdx = await colIndex(db, INVOICES_DB, "Amount");
  const paidIdx = await colIndex(db, INVOICES_DB, "Amount paid");
  const owedIdx = await colIndex(db, INVOICES_DB, "Amount owed");
  const statusIdx = await colIndex(db, INVOICES_DB, "Status");
  const amount = amtIdx >= 0 ? Number(invoice[amtIdx + 1] || 0) : 0;

  const payInvIdx = await colIndex(db, PAYMENTS_DB, "Invoice");
  const payAmtIdx = await colIndex(db, PAYMENTS_DB, "Amount");
  const marker = "@sb:" + INVOICES_DB + ":" + invoiceId;
  let paid = 0;
  for (const r of (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(PAYMENTS_DB)) as { cells: string }[]) {
    const cells = JSON.parse(r.cells) as unknown[];
    if (payInvIdx >= 0 && String(cells[payInvIdx + 1] || "") === marker) paid += Number(cells[payAmtIdx + 1] || 0);
  }
  // Money is whole dollars in this app; round away float dust.
  paid = Math.round(paid * 100) / 100;
  const owed = Math.max(0, Math.round((amount - paid) * 100) / 100);
  let status = statusIdx >= 0 ? String(invoice[statusIdx + 1] || "Sent") : "Sent";
  if (amount > 0 && paid >= amount) status = "Paid";
  else if (paid > 0) status = "Partially paid";
  else if (status !== "Draft") status = "Sent";

  if (paidIdx >= 0) invoice[paidIdx + 1] = paid;
  if (owedIdx >= 0) invoice[owedIdx + 1] = owed;
  if (statusIdx >= 0) invoice[statusIdx + 1] = status;
  await writeCells(db, INVOICES_DB, invoiceId, invoice);
  await touchMeta(db, INVOICES_DB, invoiceId, CREATED_BY);
  return { paid, owed, status };
}
