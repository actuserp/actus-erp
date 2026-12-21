// Actus A priorities 5-10 (Dec 20, 2026): CRM cash idempotency and
// refunds, period lock and reversal, report filtering, project
// margin dedupe and cost coverage, role continuity, workflow
// publish validation and outbox effect keys, and constraint
// capacity with leave, commitments, confidence, and suppressed
// dollar upside. Fixture data only; no Postgres needed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const stripe = await import("../src/lib/stripe-payments.ts");
const journal = await import("../src/lib/journal-posting.ts");
const period = await import("../src/lib/period-close.ts");
const reports = await import("../src/lib/accounting-reports.ts");
const profit = await import("../src/lib/profitability.ts");
const roles = await import("../src/lib/business-roles.ts");
const proc = await import("../src/lib/process-execution.ts");
const outbox = await import("../src/lib/event-outbox.ts");
const wq = await import("../src/lib/work-queue.ts");
const constraints = await import("../src/lib/constraints.ts");

// --- Generic in-memory ActusDb -------------------------------------------
// Implements the prepare shapes the service paths use, with snapshot
// rollback so a refused posting leaves no rows behind.
const UNIQUE_KEYS = {
  custom_cols: ["db_key", "col_id"],
  stripe_webhook_events: ["event_id"],
  seed_rows: ["db_key", "id"],
  seed_dbs: ["key"],
  event_deliveries: ["entity", "trigger_id", "source_event_id", "origin_key"],
};
function fakeDb() {
  const tables = {};
  const rows = (t) => (tables[t] ??= []);
  const db = {
    tables,
    queries: [],
    async exec(sql) { db.queries.push({ q: sql, args: [] }); return undefined; },
    async withTransaction(fn) {
      const snapshot = JSON.parse(JSON.stringify(tables));
      try { return await fn(db); }
      catch (err) {
        for (const k of Object.keys(tables)) delete tables[k];
        Object.assign(tables, snapshot);
        throw err;
      }
    },
    prepare(sql) {
      const q = sql.replace(/\s+/g, " ").trim();
      return {
        async get(...args) { return (await this.all(...args))[0]; },
        async all(...args) {
          db.queries.push({ q, args });
          if (q.includes("pg_advisory_xact_lock")) return [{}];
          let m;
          if ((m = q.match(/SELECT COALESCE\(MAX\((\w+)\),\s*(-?\d+)\) AS (\w+) FROM (\w+) WHERE (.+)$/))) {
            const conds = parseConds(m[5]);
            const rs = rows(m[4]).filter((r) => conds.every((c, i) => matchCond(r, c, args[i])));
            const vals = rs.map((r) => Number(r[m[1]])).filter(Number.isFinite);
            return [{ [m[3]]: vals.length ? Math.max(...vals) : Number(m[2]) }];
          }
          if ((m = q.match(/SELECT COUNT\(\*\) AS (\w+) FROM (\w+) WHERE (.+)$/))) {
            const conds = parseConds(m[3]);
            return [{ [m[1]]: rows(m[2]).filter((r) => conds.every((c, i) => matchCond(r, c, args[i]))).length }];
          }
          if ((m = q.match(/SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY .+?)?(?: LIMIT \?)?$/))) {
            const condText = (m[3] ?? "").replace(/ FOR UPDATE$/, "");
            if (/\(| OR /.test(condText)) throw new Error("fakeDb complex where: " + q);
            const conds = condText ? parseConds(condText) : [];
            let ai = 0;
            const condVals = conds.map((c) => (c.value === "?" ? args[ai++] : c.value));
            const rs = rows(m[2]).filter((r) => conds.every((c, i) => matchCond(r, c, condVals[i])));
            if (m[1].trim() === "*") return rs.map((r) => ({ ...r }));
            const cols = m[1].split(",").map((c) => c.trim());
            return rs.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
          }
          throw new Error("fakeDb all: " + q);
        },
        async run(...args) {
          db.queries.push({ q, args });
          let m;
          if ((m = q.match(/INSERT( OR IGNORE)? INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)(?: ON CONFLICT ?\(([^)]+)\) DO (NOTHING|UPDATE SET (.+))| ON CONFLICT DO NOTHING)?$/))) {
            const cols = m[3].split(",").map((c) => c.trim());
            const vals = splitTop(m[4]);
            let ai = 0;
            const row = {};
            cols.forEach((c, i) => {
              const v = vals[i].trim();
              row[c] = v === "?" ? args[ai++] : v === "NULL" ? null : v.replace(/^'|'$/g, "");
            });
            const keys = m[5] ? m[5].split(",").map((c) => c.trim())
              : (m[1] || q.includes("ON CONFLICT DO NOTHING")) ? (UNIQUE_KEYS[m[2]] ?? ["id"]) : null;
            if (keys) {
              const ix = rows(m[2]).findIndex((r) => keys.every((k) => String(r[k]) === String(row[k])));
              if (ix >= 0) {
                if (m[6] && m[6].startsWith("UPDATE")) {
                  for (const set of splitTop(m[7])) {
                    const [col, val] = set.split("=").map((x) => x.trim());
                    rows(m[2])[ix][col] = /^excluded\./i.test(val)
                      ? row[val.split(".")[1]] : val.replace(/^'|'$/g, "");
                  }
                  return { changes: 1 };
                }
                return { changes: 0 };
              }
            }
            rows(m[2]).push(row);
            return { changes: 1 };
          }
          if ((m = q.match(/UPDATE (\w+) SET (.+?) WHERE (.+)$/))) {
            if (/\(| OR /.test(m[3])) throw new Error("fakeDb complex update: " + q);
            const sets = splitTop(m[2]);
            const conds = parseConds(m[3]);
            let ai = 0;
            const setVals = sets.map((c) => {
              const v = c.split("=").slice(1).join("=").trim();
              if (v === "?") return args[ai++];
              if (/^\w+\+\d+$/.test(v)) throw new Error("fakeDb increment: " + q);
              return v.replace(/^'|'$/g, "");
            });
            const condVals = conds.map((c) => (c.value === "?" ? args[ai++] : c.value));
            let changes = 0;
            for (const r of rows(m[1])) {
              if (conds.every((c, i) => matchCond(r, c, condVals[i]))) {
                sets.forEach((c, i) => { r[c.split("=")[0].trim()] = setVals[i]; });
                changes++;
              }
            }
            return { changes };
          }
          if ((m = q.match(/DELETE FROM (\w+) WHERE (.+)$/))) {
            const conds = parseConds(m[2]);
            tables[m[1]] = rows(m[1]).filter((r) => !conds.every((c, i) => matchCond(r, c, args[i])));
            return { changes: 1 };
          }
          throw new Error("fakeDb run: " + q);
        },
      };
    },
  };
  return db;
}
function splitTop(text) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
function parseConds(text) {
  return text.split(" AND ").map((c) => {
    const m = c.trim().match(/^(\w+)\s*(<=|>=|=|<|>)\s*(.+)$/);
    if (!m) throw new Error("fakeDb cond: " + c);
    return { col: m[1], op: m[2], value: m[3].trim().replace(/^'|'$/g, "") };
  });
}
function matchCond(row, cond, value) {
  const left = String(row[cond.col] ?? "");
  const right = String(value ?? "");
  switch (cond.op) {
    case "=": return left === right;
    case "<": return left < right;
    case "<=": return left <= right;
    case ">": return left > right;
    case ">=": return left >= right;
    default: return false;
  }
}

const E = "Entity 1";
function seedBooks(db) {
  const dbs = {
    "accounting:invoices-and-payments": ["Invoice", "Company", "Sales order", "Amount", "Amount paid", "Amount owed", "Due date", "Status", "Location", "Department", "Project", "Journal entry", "Job", "Entity"],
    "accounting:payments": ["Payment", "Invoice", "Amount", "Date", "Method", "Journal entry", "Customer", "Entity"],
    "accounting:journal-entries": ["Entry", "Date", "Memo", "Entity", "Location"],
    "accounting:journal-lines": ["Line", "Entry", "Account", "Debit", "Credit", "Memo"],
    "accounting:chart-of-accounts": ["Account", "Code", "Type", "Balance", "Entity"],
    "projects:tasks": ["Task", "Status", "Due", "Priority", "Assigned to", "Entity"],
  };
  db.tables.seed_dbs = Object.entries(dbs).map(([key, cols]) => ({
    key, cols: JSON.stringify(cols.map((c) => [c])),
  }));
  const row = (db_key, cells) => ({ db_key, id: cells[0], position: 0, cells: JSON.stringify(cells) });
  db.tables.seed_rows = [
    row("accounting:chart-of-accounts", ["ac-cash", "Business checking", "1000", "Asset", 0, E]),
    row("accounting:chart-of-accounts", ["ac-recv", "Accounts receivable", "1100", "Asset", 0, E]),
    row("accounting:journal-entries", ["je1", "JE-1", "2026-12-01", "Invoice INV-1 issued", E, ""]),
    row("accounting:journal-lines", ["jl1", "JE-1 line", "je1", "ac-recv", 100, 0, "Invoice INV-1 issued"]),
    row("accounting:journal-lines", ["jl2", "JE-1 line", "je1", "ac-cash", 0, 100, "Invoice INV-1 issued"]),
    row("accounting:invoices-and-payments",
      ["inv1", "INV-1", "@co:co1", "", 100, 0, 100, "2026-12-20", "Sent", "", "", "", "je1", "", E]),
    row("accounting:invoices-and-payments",
      ["inv2", "INV-2", "@co:co1", "", 50, 0, 50, "2026-12-20", "Sent", "", "", "", "je1", "", E]),
  ];
  db.tables.seed_rows.forEach((r, i) => { r.position = i; });
  return db;
}
const seedRowsOf = (db, key) => (db.tables.seed_rows ?? []).filter((r) => r.db_key === key);
const cellsOf = (db, key, id) => JSON.parse(seedRowsOf(db, key).find((r) => r.id === id).cells);

// --- A05 CRM cash: payment and refund idempotency -------------------------

test("A05 planStripeRefund: partial, cumulative, replay, over-refund", () => {
  assert.deepEqual(
    stripe.planStripeRefund({ originalCents: 10000, priorRefundCents: 0, amountCents: 2500 }),
    { incrementalCents: 2500, alreadyRecorded: false, refundedTotalCents: 2500 });
  assert.deepEqual(
    stripe.planStripeRefund({ originalCents: 10000, priorRefundCents: 2500, amountCents: 6000, cumulative: true }),
    { incrementalCents: 3500, alreadyRecorded: false, refundedTotalCents: 6000 });
  assert.equal(
    stripe.planStripeRefund({ originalCents: 10000, priorRefundCents: 6000, amountCents: 6000, cumulative: true }).alreadyRecorded,
    true);
  assert.throws(
    () => stripe.planStripeRefund({ originalCents: 10000, priorRefundCents: 9000, amountCents: 2000 }),
    /exceeds the original/);
  assert.throws(() => stripe.assertStripeAmountCents(10.5), /positive whole number/);
  assert.throws(() => stripe.assertStripeAmountCents(0), /positive whole number/);
});

test("A05 payment posts once; replay and wrong-invoice reuse create nothing", async () => {
  const db = seedBooks(fakeDb());
  const input = {
    invoiceId: "inv1", amountCents: 10000, stripePaymentId: "pi_fixture_1",
    date: "2026-12-10", eventId: "evt_pay_1",
  };
  const first = await stripe.recordStripePayment(input, db);
  assert.equal(first.alreadyRecorded, false);
  assert.equal(first.invoiceStatus, "Paid");
  assert.equal(first.amountOwed, 0);
  const payments = seedRowsOf(db, "accounting:payments").length;
  const entries = seedRowsOf(db, "accounting:journal-entries").length;

  const replay = await stripe.recordStripePayment(input, db);
  assert.equal(replay.alreadyRecorded, true);
  assert.equal(replay.duplicateEvent, true);
  const replayNoEvent = await stripe.recordStripePayment({ ...input, eventId: "evt_pay_2" }, db);
  assert.equal(replayNoEvent.alreadyRecorded, true);
  assert.equal(seedRowsOf(db, "accounting:payments").length, payments);
  assert.equal(seedRowsOf(db, "accounting:journal-entries").length, entries);

  await assert.rejects(
    stripe.recordStripePayment({ ...input, invoiceId: "inv2", eventId: "evt_pay_3" }, db),
    /different invoice/);
  await assert.rejects(
    stripe.recordStripePayment({ ...input, amountCents: 9000, eventId: "evt_pay_4" }, db),
    /different amount/);
  assert.equal(seedRowsOf(db, "accounting:payments").length, payments);
});

test("A05 partial refund reopens the invoice; cumulative replay posts nothing twice", async () => {
  const db = seedBooks(fakeDb());
  await stripe.recordStripePayment({
    invoiceId: "inv1", amountCents: 10000, stripePaymentId: "pi_fixture_1",
    date: "2026-12-10", eventId: "evt_pay_1",
  }, db);

  const refund = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_fixture_1",
    amountCents: 2500, date: "2026-12-11", eventId: "evt_ref_1",
  }, db);
  assert.equal(refund.alreadyRecorded, false);
  assert.equal(refund.amountPaid, 75);
  assert.equal(refund.amountOwed, 25);
  assert.equal(refund.invoiceStatus, "Partially paid");
  assert.equal(refund.refundedTotal, 25);
  const refundCells = cellsOf(db, "accounting:payments", refund.paymentId);
  assert.equal(refundCells[3], -25);
  assert.equal(refundCells[5], "Refund");
  const refundLines = seedRowsOf(db, "accounting:journal-lines")
    .map((r) => JSON.parse(r.cells)).filter((c) => c[2] === refund.journalEntryId);
  assert.equal(refundLines.reduce((s, c) => s + c[4], 0), 25);
  assert.equal(refundLines.reduce((s, c) => s + c[5], 0), 25);

  const count = seedRowsOf(db, "accounting:payments").length;
  const replay = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_fixture_1",
    amountCents: 2500, date: "2026-12-11", eventId: "evt_ref_1",
  }, db);
  assert.equal(replay.alreadyRecorded, true);
  // Cumulative charge event for the same money, then a second
  // cumulative event that adds the remainder.
  const cumulativeReplay = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_fixture_1",
    amountCents: 2500, cumulative: true, date: "2026-12-11", eventId: "evt_ref_2",
  }, db);
  assert.equal(cumulativeReplay.alreadyRecorded, true);
  assert.equal(seedRowsOf(db, "accounting:payments").length, count);

  const remainder = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_fixture_2",
    amountCents: 10000, cumulative: true, date: "2026-12-12", eventId: "evt_ref_3",
  }, db);
  assert.equal(remainder.amountPaid, 0);
  assert.equal(remainder.amountOwed, 100);
  assert.equal(remainder.refundedTotal, 100);

  await assert.rejects(stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_fixture_3",
    amountCents: 1, date: "2026-12-12", eventId: "evt_ref_4",
  }, db), /exceeds the original/);
  await assert.rejects(stripe.recordStripeRefund({
    stripePaymentId: "pi_missing", refundId: "re_fixture_4",
    amountCents: 100, date: "2026-12-12",
  }, db), /not recorded/);
});

test("PR65 cumulative charge reconciles constituent refunds; older refund.created dedupes", async () => {
  const db = seedBooks(fakeDb());
  await stripe.recordStripePayment({
    invoiceId: "inv1", amountCents: 10000, stripePaymentId: "pi_fixture_1",
    date: "2026-12-10", eventId: "evt_pay_1",
  }, db);

  // First delivery is the cumulative charge event carrying both
  // refunds: $25 older, then $35 newer, $60 cumulative. Each must
  // post under its own id at its own amount, never $60 under the
  // newest id.
  const charge = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_newer",
    amountCents: 6000, cumulative: true,
    constituentRefunds: [
      { refundId: "re_older", amountCents: 2500 },
      { refundId: "re_newer", amountCents: 3500 },
    ],
    date: "2026-12-12", eventId: "evt_charge_refunded",
  }, db);
  assert.equal(charge.alreadyRecorded, false);
  assert.deepEqual(charge.postedRefundIds, ["re_older", "re_newer"]);
  assert.equal(charge.unreconciledCents, 0);
  assert.equal(charge.refundedTotal, 60);
  assert.equal(charge.amountPaid, 40);
  assert.equal(charge.amountOwed, 60);
  const refundAmounts = seedRowsOf(db, "accounting:payments")
    .map((r) => JSON.parse(r.cells)).filter((c) => c[5] === "Refund")
    .map((c) => c[3]).sort((a, b) => a - b);
  assert.deepEqual(refundAmounts, [-35, -25]);
  const refundIds = (db.tables.custom_values ?? [])
    .filter((r) => r.col_id === stripe.COL_STRIPE_REFUND_ID)
    .map((r) => JSON.parse(r.value)).sort();
  assert.deepEqual(refundIds, ["re_newer", "re_older"]);
  const count = seedRowsOf(db, "accounting:payments").length;
  const entries = seedRowsOf(db, "accounting:journal-entries").length;

  // The older refund's own event arrives later. It is already
  // recorded under its own id, so it posts nothing a second time.
  const older = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_older",
    amountCents: 2500, date: "2026-12-12", eventId: "evt_ref_older",
  }, db);
  assert.equal(older.alreadyRecorded, true);
  assert.deepEqual(older.postedRefundIds, []);
  assert.equal(older.refundedTotal, 60);
  assert.equal(older.amountPaid, 40);

  // Replaying the cumulative charge event under a new event id
  // also posts nothing: every constituent already exists.
  const replay = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_newer",
    amountCents: 6000, cumulative: true,
    constituentRefunds: [
      { refundId: "re_older", amountCents: 2500 },
      { refundId: "re_newer", amountCents: 3500 },
    ],
    date: "2026-12-12", eventId: "evt_charge_refunded_2",
  }, db);
  assert.equal(replay.alreadyRecorded, true);
  assert.equal(seedRowsOf(db, "accounting:payments").length, count);
  assert.equal(seedRowsOf(db, "accounting:journal-entries").length, entries);
});

test("PR65 partial constituent list leaves shortfall unposted until its own event", async () => {
  const db = seedBooks(fakeDb());
  await stripe.recordStripePayment({
    invoiceId: "inv1", amountCents: 10000, stripePaymentId: "pi_fixture_1",
    date: "2026-12-10", eventId: "evt_pay_1",
  }, db);

  // The charge list is truncated to the newest refund. Only its
  // $35 posts; the $25 shortfall is not assigned to re_newer.
  const charge = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_newer",
    amountCents: 6000, cumulative: true,
    constituentRefunds: [{ refundId: "re_newer", amountCents: 3500 }],
    date: "2026-12-12", eventId: "evt_charge_partial_list",
  }, db);
  assert.deepEqual(charge.postedRefundIds, ["re_newer"]);
  assert.equal(charge.unreconciledCents, 2500);
  assert.equal(charge.refundedTotal, 35);
  assert.equal(charge.amountPaid, 65);

  const older = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_older",
    amountCents: 2500, date: "2026-12-12", eventId: "evt_ref_older",
  }, db);
  assert.equal(older.alreadyRecorded, false);
  assert.equal(older.refundedTotal, 60);
  assert.equal(older.amountPaid, 40);

  // A constituent already recorded at a different amount is a
  // conflict to review, and the whole batch rolls back.
  const count = seedRowsOf(db, "accounting:payments").length;
  await assert.rejects(stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_third",
    amountCents: 7000, cumulative: true,
    constituentRefunds: [
      { refundId: "re_older", amountCents: 3000 },
      { refundId: "re_third", amountCents: 1000 },
    ],
    date: "2026-12-12", eventId: "evt_charge_conflict",
  }, db), /different amount/);
  assert.equal(seedRowsOf(db, "accounting:payments").length, count);
});

// --- Refund double-post: cumulative charge with no itemized ids ----------
// charge.refunded used to substitute the webhook event id for the
// missing refund id, post the $25 under evt_..., and then post it
// again when refund.created arrived under the real re_... id:
// $50 owed on a $25 refund. The event id is delivery tracking
// only now; the cumulative total waits as a pending
// reconciliation until each confirmed refund posts under its
// own id.
async function dbWithPaidInvoice() {
  const db = seedBooks(fakeDb());
  await stripe.recordStripePayment({
    invoiceId: "inv1", amountCents: 10000, stripePaymentId: "pi_fixture_1",
    date: "2026-12-10", eventId: "evt_pay_1",
  }, db);
  return db;
}
const refundPaymentCells = (db) => seedRowsOf(db, "accounting:payments")
  .map((r) => JSON.parse(r.cells)).filter((c) => c[5] === "Refund");
const recordedRefundIds = (db) => (db.tables.custom_values ?? [])
  .filter((r) => r.col_id === stripe.COL_STRIPE_REFUND_ID)
  .map((r) => JSON.parse(r.value)).sort();
const pendingRows = (db) => db.tables.stripe_refund_reconciliations ?? [];

test("charge.refunded with no itemized refunds waits pending; refund.created posts the $25 once", async () => {
  const db = await dbWithPaidInvoice();
  const entriesBefore = seedRowsOf(db, "accounting:journal-entries").length;

  // The old shape, event id passed as the refund id, and the new
  // shape, no refund id at all: neither may post under evt_...
  const charge = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "evt_charge_no_list",
    amountCents: 2500, cumulative: true, constituentRefunds: [],
    date: "2026-12-11", eventId: "evt_charge_no_list",
  }, db);
  assert.equal(charge.alreadyRecorded, false);
  assert.deepEqual(charge.postedRefundIds, []);
  assert.equal(charge.refundId, "");
  assert.equal(charge.pendingReconciliationCents, 2500);
  assert.equal(charge.unreconciledCents, 2500);
  assert.equal(charge.refundedTotal, 0);
  assert.equal(charge.amountPaid, 100);
  assert.equal(charge.amountOwed, 0);
  assert.equal(refundPaymentCells(db).length, 0);
  assert.equal(seedRowsOf(db, "accounting:journal-entries").length, entriesBefore);
  assert.equal(pendingRows(db).length, 1);
  assert.equal(Number(pendingRows(db)[0].cumulative_cents), 2500);

  // Duplicate delivery of the same event, then the same
  // cumulative total under a new event id: pending stays $25,
  // still nothing posted.
  const duplicate = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1",
    amountCents: 2500, cumulative: true, constituentRefunds: [],
    date: "2026-12-11", eventId: "evt_charge_no_list",
  }, db);
  assert.equal(duplicate.duplicateEvent, true);
  assert.equal(duplicate.pendingReconciliationCents, 2500);
  const replay = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1",
    amountCents: 2500, cumulative: true, constituentRefunds: [],
    date: "2026-12-11", eventId: "evt_charge_no_list_2",
  }, db);
  assert.equal(replay.alreadyRecorded, true);
  assert.equal(replay.pendingReconciliationCents, 2500);
  assert.equal(pendingRows(db).length, 1);
  assert.equal(refundPaymentCells(db).length, 0);

  // The real refund arrives under its own id: one negative
  // payment, one reversing journal, $75 paid and $25 owed.
  const refund = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_25",
    amountCents: 2500, date: "2026-12-11", eventId: "evt_ref_25",
  }, db);
  assert.equal(refund.alreadyRecorded, false);
  assert.deepEqual(refund.postedRefundIds, ["re_25"]);
  assert.equal(refund.pendingReconciliationCents, 0);
  assert.equal(refund.refundedTotal, 25);
  assert.equal(refund.amountPaid, 75);
  assert.equal(refund.amountOwed, 25);
  assert.deepEqual(refundPaymentCells(db).map((c) => c[3]), [-25]);
  assert.deepEqual(recordedRefundIds(db), ["re_25"]);
  assert.equal(pendingRows(db).length, 0);
  const refundLines = seedRowsOf(db, "accounting:journal-lines")
    .map((r) => JSON.parse(r.cells)).filter((c) => c[2] === refund.journalEntryId);
  assert.equal(refundLines.length, 2);
  assert.equal(refundLines.reduce((s, c) => s + c[4], 0), 25);
  assert.equal(refundLines.reduce((s, c) => s + c[5], 0), 25);
  assert.equal(seedRowsOf(db, "accounting:journal-entries").length, entriesBefore + 1);

  // Replays of either event, in either shape, post nothing more.
  for (const replayInput of [
    { refundId: "re_25", amountCents: 2500, eventId: "evt_ref_25" },
    { refundId: "re_25", amountCents: 2500, eventId: "evt_ref_25_again" },
    { amountCents: 2500, cumulative: true, constituentRefunds: [], eventId: "evt_charge_no_list_3" },
  ]) {
    const again = await stripe.recordStripeRefund({
      stripePaymentId: "pi_fixture_1", date: "2026-12-11", ...replayInput,
    }, db);
    assert.equal(again.alreadyRecorded, true);
    assert.equal(again.amountPaid, 75);
    assert.equal(again.amountOwed, 25);
    assert.equal(again.pendingReconciliationCents, 0);
  }
  assert.equal(refundPaymentCells(db).length, 1);
  assert.equal(seedRowsOf(db, "accounting:journal-entries").length, entriesBefore + 1);
});

test("refund.created first, then charge.refunded with no list, still posts the $25 once", async () => {
  const db = await dbWithPaidInvoice();
  const refund = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_25",
    amountCents: 2500, date: "2026-12-11", eventId: "evt_ref_25",
  }, db);
  assert.equal(refund.amountPaid, 75);
  assert.equal(refund.amountOwed, 25);

  const charge = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1",
    amountCents: 2500, cumulative: true, constituentRefunds: [],
    date: "2026-12-11", eventId: "evt_charge_no_list",
  }, db);
  assert.equal(charge.alreadyRecorded, true);
  assert.deepEqual(charge.postedRefundIds, []);
  assert.equal(charge.pendingReconciliationCents, 0);
  assert.equal(charge.amountPaid, 75);
  assert.equal(charge.amountOwed, 25);
  assert.deepEqual(refundPaymentCells(db).map((c) => c[3]), [-25]);
  assert.deepEqual(recordedRefundIds(db), ["re_25"]);
  assert.equal(pendingRows(db).length, 0);
});

test("incomplete constituent list saves the shortfall pending until its own event", async () => {
  const db = await dbWithPaidInvoice();
  // Cumulative $60, list truncated to the newest $35 refund.
  const charge = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_newer",
    amountCents: 6000, cumulative: true,
    constituentRefunds: [{ refundId: "re_newer", amountCents: 3500 }],
    date: "2026-12-12", eventId: "evt_charge_partial",
  }, db);
  assert.deepEqual(charge.postedRefundIds, ["re_newer"]);
  assert.equal(charge.pendingReconciliationCents, 2500);
  assert.equal(charge.amountPaid, 65);
  assert.equal(pendingRows(db).length, 1);
  assert.equal(Number(pendingRows(db)[0].cumulative_cents), 6000);

  const duplicate = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_newer",
    amountCents: 6000, cumulative: true,
    constituentRefunds: [{ refundId: "re_newer", amountCents: 3500 }],
    date: "2026-12-12", eventId: "evt_charge_partial",
  }, db);
  assert.equal(duplicate.duplicateEvent, true);
  assert.equal(duplicate.pendingReconciliationCents, 2500);
  assert.equal(refundPaymentCells(db).length, 1);

  const older = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_older",
    amountCents: 2500, date: "2026-12-12", eventId: "evt_ref_older",
  }, db);
  assert.deepEqual(older.postedRefundIds, ["re_older"]);
  assert.equal(older.pendingReconciliationCents, 0);
  assert.equal(older.amountPaid, 40);
  assert.equal(older.amountOwed, 60);
  assert.equal(pendingRows(db).length, 0);
  assert.deepEqual(recordedRefundIds(db), ["re_newer", "re_older"]);
});

test("pending charge.refunded replay processes constituents once they are available", async () => {
  // First delivery carries no itemized list (the refunds fetch
  // failed, or none had succeeded yet), so the $60 cumulative
  // total waits pending and the event id is recorded. Replaying
  // that same event once the constituents are available must
  // process them: the recorded event id is delivery tracking,
  // and refund id dedupe is what prevents a double post.
  const db = await dbWithPaidInvoice();
  const charge = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1",
    amountCents: 6000, cumulative: true, constituentRefunds: [],
    date: "2026-12-12", eventId: "evt_charge_pending_replay",
  }, db);
  assert.deepEqual(charge.postedRefundIds, []);
  assert.equal(charge.pendingReconciliationCents, 6000);
  assert.equal(charge.amountPaid, 100);
  assert.equal(refundPaymentCells(db).length, 0);

  const replay = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_newer",
    amountCents: 6000, cumulative: true,
    constituentRefunds: [
      { refundId: "re_older", amountCents: 2500 },
      { refundId: "re_newer", amountCents: 3500 },
    ],
    date: "2026-12-12", eventId: "evt_charge_pending_replay",
  }, db);
  assert.equal(replay.alreadyRecorded, false);
  assert.equal(replay.duplicateEvent, false);
  assert.deepEqual(replay.postedRefundIds, ["re_older", "re_newer"]);
  assert.equal(replay.pendingReconciliationCents, 0);
  assert.equal(replay.refundedTotal, 60);
  assert.equal(replay.amountPaid, 40);
  assert.equal(replay.amountOwed, 60);
  assert.deepEqual(refundPaymentCells(db).map((c) => c[3]).sort((a, b) => a - b), [-35, -25]);
  assert.deepEqual(recordedRefundIds(db), ["re_newer", "re_older"]);
  assert.equal(pendingRows(db).length, 0);

  // A further replay of the same event, constituents and all,
  // is a plain duplicate again: nothing left pending, and every
  // constituent already recorded under its own id.
  const again = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_newer",
    amountCents: 6000, cumulative: true,
    constituentRefunds: [
      { refundId: "re_older", amountCents: 2500 },
      { refundId: "re_newer", amountCents: 3500 },
    ],
    date: "2026-12-12", eventId: "evt_charge_pending_replay",
  }, db);
  assert.equal(again.alreadyRecorded, true);
  assert.equal(again.duplicateEvent, true);
  assert.deepEqual(again.postedRefundIds, []);
  assert.equal(again.amountPaid, 40);
  assert.equal(refundPaymentCells(db).length, 2);

  // Partial list first: the newest $35 posts and $25 waits
  // pending under the same event id. Replaying that event with
  // the full list posts only the missing $25; the $35 already
  // recorded under its own id does not post twice.
  const db2 = await dbWithPaidInvoice();
  const partial = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_newer",
    amountCents: 6000, cumulative: true,
    constituentRefunds: [{ refundId: "re_newer", amountCents: 3500 }],
    date: "2026-12-12", eventId: "evt_charge_partial_replay",
  }, db2);
  assert.deepEqual(partial.postedRefundIds, ["re_newer"]);
  assert.equal(partial.pendingReconciliationCents, 2500);
  assert.equal(partial.amountPaid, 65);

  const completed = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_newer",
    amountCents: 6000, cumulative: true,
    constituentRefunds: [
      { refundId: "re_older", amountCents: 2500 },
      { refundId: "re_newer", amountCents: 3500 },
    ],
    date: "2026-12-12", eventId: "evt_charge_partial_replay",
  }, db2);
  assert.equal(completed.alreadyRecorded, false);
  assert.equal(completed.duplicateEvent, false);
  assert.deepEqual(completed.postedRefundIds, ["re_older"]);
  assert.equal(completed.pendingReconciliationCents, 0);
  assert.equal(completed.refundedTotal, 60);
  assert.equal(completed.amountPaid, 40);
  assert.equal(completed.amountOwed, 60);
  assert.deepEqual(refundPaymentCells(db2).map((c) => c[3]).sort((a, b) => a - b), [-35, -25]);
  assert.deepEqual(recordedRefundIds(db2), ["re_newer", "re_older"]);
  assert.equal(pendingRows(db2).length, 0);
});

test("pending refund posts nothing until it succeeds, then posts once under its own id", async () => {
  const db = await dbWithPaidInvoice();
  // Charge event while its only refund is still pending: the
  // webhook passes no succeeded constituents, so the cumulative
  // total waits pending and the invoice stays paid in full.
  const charge = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1",
    amountCents: 2500, cumulative: true, constituentRefunds: [],
    date: "2026-12-11", eventId: "evt_charge_pending",
  }, db);
  assert.deepEqual(charge.postedRefundIds, []);
  assert.equal(charge.pendingReconciliationCents, 2500);
  assert.equal(charge.amountPaid, 100);
  assert.equal(refundPaymentCells(db).length, 0);

  // refund.updated with status succeeded carries the refund's
  // own id and amount.
  const succeeded = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_pending",
    amountCents: 2500, date: "2026-12-12", eventId: "evt_ref_succeeded",
  }, db);
  assert.deepEqual(succeeded.postedRefundIds, ["re_pending"]);
  assert.equal(succeeded.pendingReconciliationCents, 0);
  assert.equal(succeeded.amountPaid, 75);
  assert.equal(succeeded.amountOwed, 25);
  assert.deepEqual(refundPaymentCells(db).map((c) => c[3]), [-25]);
  assert.equal(pendingRows(db).length, 0);

  // The webhook never posts a non-succeeded refund and never
  // substitutes the event id for a refund id; a missing or
  // partial list is completed from Stripe, with the pending
  // reconciliation as the fallback.
  const route = fs.readFileSync(
    path.join(root, "src", "app", "api", "stripe", "webhook", "route.ts"), "utf8");
  assert.match(route, /obj\.status !== "succeeded"/);
  assert.match(route, /"refund\.updated"/);
  assert.doesNotMatch(route, /\?\? event\.id/);
  assert.doesNotMatch(route, /refundId[^\n]*event\.id/);
  assert.match(route, /getClient\(db\)/);
  assert.match(route, /client\.refunds\.list\(\{\s*charge: chargeId/);
  assert.match(route, /pendingReconciliationCents/);
});

test("two equal $25 refunds each post once, whichever event arrives first", async () => {
  // Cumulative $50 with no list first: both refunds wait, then
  // each posts under its own id. Equal amounts must not dedupe
  // against each other or against the pending total.
  const db = await dbWithPaidInvoice();
  const charge = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1",
    amountCents: 5000, cumulative: true, constituentRefunds: [],
    date: "2026-12-11", eventId: "evt_charge_two_equal",
  }, db);
  assert.equal(charge.pendingReconciliationCents, 5000);
  assert.equal(charge.amountPaid, 100);

  const first = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_equal_a",
    amountCents: 2500, date: "2026-12-11", eventId: "evt_ref_a",
  }, db);
  assert.equal(first.amountPaid, 75);
  assert.equal(first.amountOwed, 25);
  assert.equal(first.pendingReconciliationCents, 2500);
  assert.equal(pendingRows(db).length, 1);

  const second = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_equal_b",
    amountCents: 2500, date: "2026-12-11", eventId: "evt_ref_b",
  }, db);
  assert.equal(second.amountPaid, 50);
  assert.equal(second.amountOwed, 50);
  assert.equal(second.pendingReconciliationCents, 0);
  assert.equal(pendingRows(db).length, 0);
  assert.deepEqual(refundPaymentCells(db).map((c) => c[3]).sort((a, b) => a - b), [-25, -25]);
  assert.deepEqual(recordedRefundIds(db), ["re_equal_a", "re_equal_b"]);

  // One refund first, then the cumulative $50 with no list: the
  // second $25 waits pending instead of posting under the event
  // id, then posts under its own id.
  const db2 = await dbWithPaidInvoice();
  await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_equal_a",
    amountCents: 2500, date: "2026-12-11", eventId: "evt_ref_a",
  }, db2);
  const charge2 = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1",
    amountCents: 5000, cumulative: true, constituentRefunds: [],
    date: "2026-12-11", eventId: "evt_charge_two_equal",
  }, db2);
  assert.deepEqual(charge2.postedRefundIds, []);
  assert.equal(charge2.pendingReconciliationCents, 2500);
  assert.equal(charge2.amountPaid, 75);
  assert.equal(refundPaymentCells(db2).length, 1);

  const second2 = await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_equal_b",
    amountCents: 2500, date: "2026-12-11", eventId: "evt_ref_b",
  }, db2);
  assert.equal(second2.amountPaid, 50);
  assert.equal(second2.amountOwed, 50);
  assert.equal(second2.pendingReconciliationCents, 0);
  assert.deepEqual(refundPaymentCells(db2).map((c) => c[3]).sort((a, b) => a - b), [-25, -25]);
  assert.deepEqual(recordedRefundIds(db2), ["re_equal_a", "re_equal_b"]);
});

test("PR65 refund locks the original payment before reading refund state", async () => {
  const db = seedBooks(fakeDb());
  await stripe.recordStripePayment({
    invoiceId: "inv1", amountCents: 10000, stripePaymentId: "pi_fixture_1",
    date: "2026-12-10", eventId: "evt_pay_1",
  }, db);
  db.queries.length = 0;
  await stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_newer",
    amountCents: 6000, cumulative: true,
    constituentRefunds: [
      { refundId: "re_older", amountCents: 2500 },
      { refundId: "re_newer", amountCents: 3500 },
    ],
    date: "2026-12-12", eventId: "evt_charge_lock",
  }, db);
  const idx = (pred) => db.queries.findIndex(pred);
  const paymentLock = idx((x) =>
    x.q.includes("pg_advisory_xact_lock") &&
    x.args[0] === "actus-stripe-refund-payment:pi_fixture_1");
  const refundLocks = db.queries
    .filter((x) => x.q.includes("pg_advisory_xact_lock") && String(x.args[0]).startsWith("actus-stripe-refund:"))
    .map((x) => x.args[0]);
  const rowLock = idx((x) => /FROM seed_rows WHERE db_key = \? AND id = \? FOR UPDATE/.test(x.q));
  const firstCustomRead = idx((x) => x.q.includes("FROM custom_values"));
  const priorRefundRead = idx((x) =>
    x.q.includes("FROM custom_values") && x.args[1] === stripe.COL_STRIPE_REFUND_OF);
  const eventRead = idx((x) => x.q.includes("FROM stripe_webhook_events"));
  assert.ok(paymentLock >= 0, "advisory lock keyed to the original Stripe payment");
  assert.deepEqual(refundLocks, ["actus-stripe-refund:re_newer", "actus-stripe-refund:re_older"]);
  assert.ok(rowLock > paymentLock, "original payment row locked FOR UPDATE");
  // The one custom read before the row lock identifies the
  // original payment row to lock; it runs after the advisory
  // payment lock and reads no refund state.
  assert.ok(firstCustomRead > paymentLock, "original lookup only after the advisory lock");
  const refundIdRead = idx((x) =>
    x.q.includes("FROM custom_values") && x.args[1] === stripe.COL_STRIPE_REFUND_ID);
  assert.ok(refundIdRead > rowLock, "refund idempotency read only after the locks");
  assert.ok(priorRefundRead > rowLock, "prior refunds read only after the locks");
  assert.ok(eventRead > rowLock, "event idempotency read only after the locks");
});

test("A05 webhook handles refund events through the refund service", () => {
  const route = fs.readFileSync(
    path.join(root, "src", "app", "api", "stripe", "webhook", "route.ts"), "utf8");
  assert.match(route, /charge\.refunded/);
  assert.match(route, /refund\.created/);
  assert.match(route, /recordStripeRefund/);
  // PR65: the charge's refunds reconcile individually, at their
  // own amounts, instead of the cumulative total landing on the
  // newest refund id.
  assert.match(route, /constituentRefunds/);
  assert.match(route, /amountCents: Number\(r\.amount\)/);
  assert.doesNotMatch(route, /newestRefund\?\.id/);
});

test("A05 fetched refunds are restricted to the charge.refunded snapshot and capped at its cumulative total", () => {
  // Delayed delivery: the event was created at t=1500 with a
  // cumulative 5000, but by delivery time a second 5000 refund
  // exists, created at t=2000. It must not post at the event
  // date under this event; its own later event posts it.
  const delayed = stripe.selectStripeRefundConstituentsForEvent({
    candidates: [
      { refundId: "re_first", amountCents: 5000, created: 1000 },
      { refundId: "re_after_event", amountCents: 5000, created: 2000 },
    ],
    eventCreated: 1500,
    cumulativeCents: 5000,
  });
  assert.deepEqual(delayed, [{ refundId: "re_first", amountCents: 5000 }]);

  // Same-second and pending-at-the-event refunds pass the
  // created check, so the cumulative cap is the backstop: a
  // candidate that would overshoot the event total is skipped
  // and a smaller constituent can still fill it exactly.
  const capped = stripe.selectStripeRefundConstituentsForEvent({
    candidates: [
      { refundId: "re_first", amountCents: 3000, created: 1000 },
      { refundId: "re_same_second", amountCents: 3000, created: 1500 },
      { refundId: "re_small", amountCents: 2000, created: 1500 },
    ],
    eventCreated: 1500,
    cumulativeCents: 5000,
  });
  assert.deepEqual(capped, [
    { refundId: "re_first", amountCents: 3000 },
    { refundId: "re_small", amountCents: 2000 },
  ]);
  assert.equal(capped.reduce((s, r) => s + r.amountCents, 0), 5000);

  // A refund the event payload itself named is snapshot truth
  // and wins the cap over a fetched-only refund.
  const payloadWins = stripe.selectStripeRefundConstituentsForEvent({
    candidates: [
      { refundId: "re_fetched_only", amountCents: 5000, created: 1000 },
      { refundId: "re_in_payload", amountCents: 5000, created: 1400, fromEventPayload: true },
    ],
    eventCreated: 1500,
    cumulativeCents: 5000,
  });
  assert.deepEqual(payloadWins, [{ refundId: "re_in_payload", amountCents: 5000 }]);

  // The route applies the restriction at the Stripe fetch and
  // again through the selector, for payload and fetched alike.
  const route = fs.readFileSync(
    path.join(root, "src", "app", "api", "stripe", "webhook", "route.ts"), "utf8");
  assert.ok(route.includes("created: { lte: event.created }"), "fetch restricted at Stripe");
  assert.ok(route.includes("r.created <= event.created"), "fetched refunds rechecked");
  assert.ok(route.includes("selectStripeRefundConstituentsForEvent"), "snapshot selector used");
  assert.ok(route.includes("eventCreated: event.created"), "selector bound to the event");
  assert.ok(route.includes("cumulativeCents: amountCents"), "selector capped at the cumulative total");
});

// --- A06 period lock, reversal, report filter -----------------------------

test("A06 reversal posts swapped lines once; retry returns the same reversal", async () => {
  const db = seedBooks(fakeDb());
  const first = await journal.reverseJournalEntry(db, { entryId: "je1", date: "2026-12-15" });
  assert.equal(first.alreadyRecorded, false);
  const lines = seedRowsOf(db, "accounting:journal-lines")
    .map((r) => JSON.parse(r.cells)).filter((c) => c[2] === first.entryId);
  assert.equal(lines.length, 2);
  assert.equal(lines.find((c) => c[3] === "ac-recv")[5], 100);
  assert.equal(lines.find((c) => c[3] === "ac-cash")[4], 100);

  const retry = await journal.reverseJournalEntry(db, { entryId: "je1", date: "2026-12-16" });
  assert.equal(retry.alreadyRecorded, true);
  assert.equal(retry.entryId, first.entryId);
  assert.equal(seedRowsOf(db, "accounting:journal-entries").length, 2);

  await assert.rejects(
    journal.reverseJournalEntry(db, { entryId: "je1", date: "2026-11-30" }),
    /before the entry/);
});

test("A06 blank-business entry and malformed dates cannot bypass the lock", async () => {
  const db = seedBooks(fakeDb());
  db.tables.seed_rows.push({
    db_key: "accounting:journal-entries", id: "je-blank", position: 99,
    cells: JSON.stringify(["je-blank", "JE-9", "2026-12-01", "No business", "", ""]),
  });
  await assert.rejects(
    journal.reverseJournalEntry(db, { entryId: "je-blank", date: "2026-12-15" }),
    /names no business/);
  await assert.rejects(period.assertPeriodOpen(db, E, "2026-2-3"), /must be a date/);
  await assert.rejects(period.assertPeriodOpen(db, "", "2026-12-01"), /needs a business/);
});

test("A06 period close is idempotent exactly and refuses overlaps; refund in closed period refused", async () => {
  const db = seedBooks(fakeDb());
  await stripe.recordStripePayment({
    invoiceId: "inv1", amountCents: 10000, stripePaymentId: "pi_fixture_1",
    date: "2026-12-10", eventId: "evt_pay_1",
  }, db);
  const closed = await period.closePeriod(db, {
    entity: E, periodStart: "2026-12-01", periodEnd: "2026-12-31", actor: "Ada Example",
  });
  const again = await period.closePeriod(db, {
    entity: E, periodStart: "2026-12-01", periodEnd: "2026-12-31", actor: "Ada Example",
  });
  assert.equal(again.id, closed.id);
  await assert.rejects(period.closePeriod(db, {
    entity: E, periodStart: "2026-12-15", periodEnd: "2027-01-15", actor: "Ada Example",
  }), /overlaps the closed period/);
  const count = seedRowsOf(db, "accounting:payments").length;
  await assert.rejects(stripe.recordStripeRefund({
    stripePaymentId: "pi_fixture_1", refundId: "re_closed",
    amountCents: 1000, date: "2026-12-20", eventId: "evt_ref_closed",
  }, db), /period is closed/);
  assert.equal(seedRowsOf(db, "accounting:payments").length, count);
});

test("A06 report filter: another business cannot lend location or pay a bill", () => {
  const input = {
    coa: [
      { id: "a-cash", name: "Cash", code: "1000", type: "Asset", balance: 0, entity: E },
      { id: "a-inc", name: "Sales", code: "4000", type: "Income", balance: 0, entity: E },
      { id: "b-inc", name: "Sales", code: "4000", type: "Income", balance: 0, entity: "Entity 2" },
    ],
    entries: [{ id: "je1", date: "2026-12-10", entity: E, location: "" }],
    lines: [
      { id: "jl1", entry: "je1", account: "a-cash", debit: 1000, credit: 0 },
      { id: "jl2", entry: "je1", account: "a-inc", debit: 0, credit: 1000 },
      // Account belongs to Entity 2 while the entry is Entity 1.
      { id: "jl3", entry: "je1", account: "b-inc", debit: 0, credit: 500 },
    ],
    // Same invoice id in Entity 2 with a location must not move the
    // Entity 1 entry into that location filter.
    invoices: [{
      id: "inv1", amount: 1000, owed: 0, dueDate: "2026-12-20", status: "Paid",
      location: "North", entity: "Entity 2", journalEntry: "je1",
    }],
    bills: [{
      id: "bill1", vendor: "Vendor", date: "2026-12-01", dueDate: "2026-12-20",
      amount: 300, owed: 300, location: "", entity: E, journalEntry: "",
    }],
    billPayments: [{ billId: "bill1", amount: 300, entity: "Entity 2", journalEntry: "" }],
    expenses: [], payments: [],
    entities: [{ tag: E, legalName: "Demo" }, { tag: "Entity 2", legalName: "Second" }],
    locations: [{ id: "loc-north", entity: "Entity 2", name: "North", status: "Active" }],
    scope: { entities: [E], locationKeys: ["Entity 1::North"], isAdmin: true },
    from: "2026-12-01", to: "2026-12-31",
  };
  const north = reports.computeAccountingReports(input);
  assert.equal(north.profitLoss.incomeTotal, 0, "Entity 2 location does not pull Entity 1 entry in");

  const all = reports.computeAccountingReports({
    ...input, scope: { entities: [E], locationKeys: null, isAdmin: true },
  });
  assert.equal(all.profitLoss.incomeTotal, 1000, "mismatched account line excluded");
  assert.ok(JSON.stringify(all).includes("different business"), "mismatch is noted");
  const apTotal = JSON.stringify(all.apAging);
  assert.ok(apTotal.includes("300"), "Entity 2 bill payment does not pay Entity 1 bill");
});

// --- A07 project margin dedupe and coverage -------------------------------

function profitFor({ jobs, time, expenses, invoices, users }) {
  return profit.computeJobProfit({
    jobs, time, expenses, invoices, users,
    companyName: (id) => id,
    companyEntity: () => E,
    activeEntity: E,
    visible: (row, i) => (String(row[i] || "") || E) === E,
  });
}

test("A07 duplicate time, expense, invoice, and job rows count once", () => {
  const job = ["j1", "Kitchen", "@co:co1", "In progress", "", "", "", "", "", E];
  const time = ["tt1", "Install", "@sb:projects:jobs:j1", "Brian Example", 10, "2026-12-04", ""];
  const expense = ["ex1", "Lumber", "Materials", 120, "2026-12-04", E, "", "", "", "", "Filed", "@sb:projects:jobs:j1"];
  const invoice = ["inv1", "INV-1", "@co:co1", "", 5000, "", "", "", "Unpaid", "", "", "", "", "@sb:projects:jobs:j1"];
  const [result] = profitFor({
    jobs: [job, [...job]],
    time: [time, [...time]],
    expenses: [expense, [...expense]],
    invoices: [invoice, [...invoice]],
    users: [["u1", "Brian Example", "Staff", "", "Active", 65, ""]],
  });
  assert.equal(result.revenue, 5000);
  assert.equal(result.timeHours, 10);
  assert.equal(result.timeCost, 650);
  assert.equal(result.expenseCost, 120);
  assert.equal(result.duplicateRowsIgnored, 3);
  assert.equal(result.costCoverage, "incomplete");
  assert.match(result.costCoverageNotes.join(" "), /duplicate rows were ignored/);
});

test("A07 missing rate and draft documents mark coverage incomplete", () => {
  const [result] = profitFor({
    jobs: [["j1", "Kitchen", "@co:co1", "In progress", "", "", "", "", "", E]],
    time: [["tt1", "Install", "@sb:projects:jobs:j1", "No Rate Person", 10, "2026-12-04", ""]],
    expenses: [["ex1", "Lumber", "Materials", 120, "2026-12-04", E, "", "", "", "", "Rejected", "@sb:projects:jobs:j1"]],
    invoices: [
      ["inv1", "INV-1", "@co:co1", "", 5000, "", "", "", "Unpaid", "", "", "", "", "@sb:projects:jobs:j1"],
      ["inv2", "INV-2", "@co:co1", "", 9000, "", "", "", "Draft", "", "", "", "", "@sb:projects:jobs:j1"],
    ],
    users: [],
  });
  assert.equal(result.revenue, 5000, "draft invoice excluded");
  assert.equal(result.expenseCost, 0, "rejected expense excluded");
  assert.equal(result.timeCost, 10 * profit.PROFIT_DEFAULT_RATE);
  assert.equal(result.costCoverage, "incomplete");
  assert.match(result.costCoverageNotes.join(" "), /No cost rate recorded/);
  assert.match(result.costCoverageNotes.join(" "), /draft or void invoice/);
});

// --- A08 role continuity ----------------------------------------------------

test("A08 vacancy coverage dedupes across days while open, per business", async () => {
  const db = seedBooks(fakeDb());
  const role = (await roles.createBusinessRole(db, E, { name: "Estimator" }, { id: "u-mgr", name: "Mina Manager", role: "Manager" }, "2026-12-16T09:00:00.000Z")).role;
  const actor = { id: "u-mgr", name: "Mina Manager", role: "Manager" };
  const first = await roles.ensureVacancyCoverageTask(db, E, role.id, actor, "2026-12-16T09:00:00.000Z");
  assert.equal(first.created, true);
  const nextDay = await roles.ensureVacancyCoverageTask(db, E, role.id, actor, "2026-12-17T09:00:00.000Z");
  assert.equal(nextDay.created, false);
  assert.equal(nextDay.task.id, first.task.id);
  assert.equal(seedRowsOf(db, "projects:tasks").length, 1);

  // Completing coverage lets a later vacancy create a fresh task.
  const taskRow = seedRowsOf(db, "projects:tasks")[0];
  const cells = JSON.parse(taskRow.cells);
  cells[2] = "Done";
  taskRow.cells = JSON.stringify(cells);
  const later = await roles.ensureVacancyCoverageTask(db, E, role.id, actor, "2026-12-18T09:00:00.000Z");
  assert.equal(later.created, true);
  assert.equal(seedRowsOf(db, "projects:tasks").length, 2);
});

// --- A09 workflow validation and effect keys --------------------------------

function graphWith({ steps = [], edges, nodes } = {}) {
  return {
    nodes: nodes ?? [
      { id: "start", kind: "start", title: "Start" },
      { id: "n1", kind: "task", title: "Work", stepId: "s1" },
      { id: "end", kind: "end", title: "End" },
    ],
    edges: edges ?? [
      { id: "e1", from: "start", to: "n1" },
      { id: "e2", from: "n1", to: "end" },
    ],
    steps: steps.length ? steps : [{ id: "s1", title: "Work" }],
  };
}

test("A09 publish validation: backup, response, approver, retry, timeout", () => {
  assert.deepEqual(proc.validateGraph(graphWith()), []);
  const errorsFor = (step) => proc.validateGraph(graphWith({ steps: [step] })).join(" ");
  assert.match(errorsFor({ id: "s1", title: "Work", backupRole: "Owner" }), /no response time/);
  assert.match(errorsFor({ id: "s1", title: "Work", responseMinutes: 60 }), /nowhere to escalate/);
  assert.match(errorsFor({ id: "s1", title: "Approve quote" }), /names no approver/);
  assert.match(errorsFor({ id: "s1", title: "Work", retryLimit: 99 }), /retry limit/);
  assert.match(errorsFor({ id: "s1", title: "Work", timeoutMinutes: 0 }), /timeout must be more than zero/);
  assert.match(errorsFor({ id: "s1", title: "Work", minutesPerRun: -5 }), /invalid minutesPerRun/);
  // Legacy published versions still start runs.
  assert.deepEqual(
    proc.validateGraph(graphWith({ steps: [{ id: "s1", title: "Work", responseMinutes: 60 }] }),
      { legacyPublished: true }), []);
});

test("A09 publish validation: branch labels, shares, and loop exits", () => {
  const decision = (edges) => ({
    nodes: [
      { id: "start", kind: "start", title: "Start" },
      { id: "decide", kind: "gateway-if", title: "Decide" },
      { id: "n1", kind: "task", title: "Work", stepId: "s1" },
      { id: "end", kind: "end", title: "End" },
    ],
    edges: [{ id: "e0", from: "start", to: "decide" }, ...edges],
    steps: [{ id: "s1", title: "Work" }],
  });
  const unlabeled = proc.validateGraph(decision([
    { id: "e1", from: "decide", to: "n1" },
    { id: "e2", from: "decide", to: "end" },
    { id: "e3", from: "n1", to: "end" },
  ])).join(" ");
  assert.match(unlabeled, /branch with no label/);
  const badShares = proc.validateGraph(decision([
    { id: "e1", from: "decide", to: "n1", label: "Yes", share: 70 },
    { id: "e2", from: "decide", to: "end", label: "No", share: 20 },
    { id: "e3", from: "n1", to: "end" },
  ])).join(" ");
  assert.match(badShares, /add to 100/);
  const loopNoDecision = proc.validateGraph({
    nodes: [
      { id: "start", kind: "start", title: "Start" },
      { id: "n1", kind: "task", title: "Work", stepId: "s1" },
      { id: "n2", kind: "task", title: "Again", stepId: "s2" },
      { id: "end", kind: "end", title: "End" },
    ],
    edges: [
      { id: "e0", from: "start", to: "n1" },
      { id: "e1", from: "n1", to: "n2" },
      { id: "e2", from: "n2", to: "n1" },
      { id: "e3", from: "n2", to: "end" },
    ],
    steps: [{ id: "s1", title: "Work" }, { id: "s2", title: "Again" }],
  }).join(" ");
  assert.match(loopNoDecision, /loop .* has no decision/);
  const loopWithExit = proc.validateGraph(decision([
    { id: "e1", from: "decide", to: "n1", label: "Rework", share: 30 },
    { id: "e2", from: "decide", to: "end", label: "Done", share: 70 },
    { id: "e3", from: "n1", to: "decide" },
  ]));
  assert.deepEqual(loopWithExit, []);
});

test("A09 manual rerun with one request key queues one delivery and one effect key", async () => {
  const db = fakeDb();
  db.tables.event_deliveries = [{
    id: "del-1", entity: E, trigger_id: "trg-1", workflow_id: "wf-1",
    source_event_id: "evt-1", origin: "auto", origin_key: "auto", rerun_of: "",
    status: "failed", attempts: 5, next_attempt_at: "", lease_owner: "",
    lease_expires_at: "", last_error: "boom", paused_reason: "", run_id: "",
    replay_count: 0, created_at: "2026-12-16T09:00:00.000Z",
    updated_at: "2026-12-16T09:00:00.000Z", delivered_at: "",
  }];
  const first = await outbox.rerunDelivery(db, E, "del-1", "Ada Example", "2026-12-16T10:00:00.000Z", "req-1");
  const retry = await outbox.rerunDelivery(db, E, "del-1", "Ada Example", "2026-12-16T10:01:00.000Z", "req-1");
  assert.equal(retry.id, first.id);
  assert.equal(db.tables.event_deliveries.length, 2);
  const second = await outbox.rerunDelivery(db, E, "del-1", "Ada Example", "2026-12-16T10:02:00.000Z", "req-2");
  assert.notEqual(second.id, first.id);
  assert.equal(db.tables.event_deliveries.length, 3);
  assert.equal(outbox.deliveryEffectKey(first.id), "outbox:" + first.id);
});

// --- A10 constraint capacity and dollars ------------------------------------

function queueWithTwoSteps() {
  const visit = (id, step) => ({
    key: `run-${id}/n-${step}/visit-1`, entity: E, runId: `run-${id}`,
    workflowId: "wf-1", mapId: "map-1", versionId: "v1", versionNo: 1,
    nodeId: `n-${step}`, stepId: `s-${step}`, visit: 1, visitEventId: `ev-${id}`,
    title: step, stepTitle: step, category: "Supply", dependencyLinked: true,
    state: "waiting", runStatus: "running", claimant: null, role: "Estimator",
    queue: "", eligibleUserIds: ["u1"], eligibleCount: 1, vacancy: false,
    vacancySince: "", queuedAt: "2026-12-15T09:00:00.000Z", startedAt: "",
    waitMinutes: 1440, handlingMinutes: 0, slaMinutes: null, slaDueAt: "",
    slaRemainingMinutes: null, slaOverdueMinutes: 60, remainingLaborMinutes: 600,
    linked: { dbKey: "projects:jobs", recordId: `job-${id}`, title: `Job ${id}`, dueAt: "2026-12-15", overdue: true },
    bucket: "linked", blockedActions: [],
    nextAction: { action: "start-step", label: "Start", role: "Estimator" },
    escalated: false, href: "/erp#/workflows/workflows/wf-1",
  });
  return {
    generatedAt: "2026-12-16T09:00:00.000Z", revision: "rev-1",
    open: [visit(1, "Estimate"), visit(2, "Install")],
    paused: [], history: [],
  };
}

test("A10 one worker: 1200 minutes less leave and commitments caps both queues at 600", () => {
  const ranking = wq.rankConstraintCandidates(queueWithTwoSteps(), {
    verdict: "supply", asOf: "2026-12-16",
    users: [{ id: "u1", name: "Uma Example", role: "Staff" }],
    capacity: [{ person: "u1", availableHours: 20, leaveHours: 5, committedHours: 5 }],
  });
  assert.deepEqual(ranking.candidates.map((c) => c.availableMinutes).sort(), [300, 300]);
  assert.equal(ranking.candidates.reduce((s, c) => s + c.availableMinutes, 0), 600);
  assert.ok(ranking.candidates.every((c) => c.capacityNotes.join(" ").includes("leave")));
  assert.ok(ranking.candidates.every((c) => c.capacityConfidence === "medium"));

  const unknown = wq.rankConstraintCandidates(queueWithTwoSteps(), {
    verdict: "supply", asOf: "2026-12-16",
    users: [{ id: "u1", name: "Uma Example", role: "Staff" }],
    capacity: [{ person: "u1", availableHours: 20, leaveHours: null }],
  });
  assert.ok(unknown.candidates.every((c) => c.loadRatio === null));
  assert.ok(unknown.candidates.every((c) => c.capacityConfidence === "low"));
});

test("A10 capacity analysis subtracts leave and commitments and dedupes rows", () => {
  const input = {
    ...constraints.EMPTY_INPUT,
    deals: [{ stage: "Qualified", value: 10000, next: "2026-12-20" }],
    orders: [{ status: "In production", due: "2026-12-01", total: 10000, hours: 20 }],
    invoices: [{ status: "Sent", due: "2026-12-01", owed: 6000 }],
    tickets: [{ status: "Open", priority: "High", due: "2026-12-01" }],
    capacity: [
      { person: "Ada Example", bookedHours: 30, availableHours: 40, leaveHours: 5, committedHours: 5, week: "2026-12-14" },
      { person: "Ada Example", bookedHours: 30, availableHours: 40, leaveHours: 5, committedHours: 5, week: "2026-12-14" },
    ],
    jobs: [{ revenue: 10000, cost: 6000, margin: 4000, hours: 20 }],
    options: { extraCapacityHours: 40, changeCost: 500 },
  };
  const a = constraints.analyzeConstraintInput(input, "2026-12-16");
  assert.equal(a.capacity.availableHours, 40);
  assert.equal(a.capacity.leaveHours, 5);
  assert.equal(a.capacity.plannedCommitmentHours, 5);
  assert.equal(a.capacity.netAvailableHours, 30);
  assert.equal(a.capacity.utilization, 1);
  assert.equal(a.capacity.people.length, 1);
  assert.match(a.capacity.detail, /net available/);
});

test("A10 missing job cost suppresses dollar upside; recorded cost allows it", () => {
  const base = {
    ...constraints.EMPTY_INPUT,
    deals: [{ stage: "Qualified", value: 10000, next: "2026-12-20" }],
    orders: [
      { status: "In production", due: "2026-12-01", total: 10000, hours: 20 },
      { status: "Delivered", due: "2026-12-01", total: 10000 },
    ],
    invoices: [{ status: "Sent", due: "2026-12-01", owed: 6000 }],
    tickets: [{ status: "Open", priority: "High", due: "2026-12-01" }],
    capacity: [{ person: "Ada Example", bookedHours: 40, availableHours: 40 }],
    options: { extraCapacityHours: 200, changeCost: 1000 },
  };
  const missing = constraints.analyzeConstraintInput(
    { ...base, jobs: [{ revenue: 10000, cost: 0, margin: 10000, hours: 20 }] }, "2026-12-16");
  assert.equal(missing.profitUnlocked.amount, null);
  assert.equal(missing.profitUnlocked.contributionPerJob, null);
  assert.ok(!/Modeled profit/.test(missing.profitUnlocked.detail));

  const noJobs = constraints.analyzeConstraintInput({ ...base, jobs: [] }, "2026-12-16");
  assert.equal(noJobs.profitUnlocked.amount, null, "order value alone invents no margin");
  assert.equal(noJobs.profitUnlocked.contributionPerJob, null);

  const recorded = constraints.analyzeConstraintInput(
    { ...base, jobs: [{ revenue: 10000, cost: 6000, margin: 4000, hours: 20 }] }, "2026-12-16");
  assert.equal(recorded.profitUnlocked.contributionPerJob, 4000);
  assert.ok(recorded.profitUnlocked.amount !== null);
});

test("A10 approved leave hours prorate to the week; pending leave does not subtract", () => {
  const rows = [
    { Employee: "Ada Example", Status: "Approved", Start: "2026-12-14", End: "2026-12-18", Days: 5 },
    { Employee: "Ada Example", Status: "Pending", Start: "2026-12-14", End: "2026-12-18", Days: 5 },
    { Employee: "Ben Example", Status: "Approved", Start: "2026-12-14", End: "2026-12-18", Days: 5 },
  ];
  assert.equal(constraints.approvedLeaveHoursForWeek(rows, "Ada Example", "2026-12-14"), 40);
  assert.equal(constraints.approvedLeaveHoursForWeek(rows, "Ada Example", "2026-12-21"), 0);
  // Friday 2026-12-18 to Monday 2026-12-21 is two working days:
  // eight hours in each week, not calendar prorated 12 and 4.
  const spanning = [
    { Employee: "Ada Example", Status: "Approved", Start: "2026-12-18", End: "2026-12-21", Days: 2 },
  ];
  assert.equal(constraints.approvedLeaveHoursForWeek(spanning, "Ada Example", "2026-12-14"), 8);
  assert.equal(constraints.approvedLeaveHoursForWeek(spanning, "Ada Example", "2026-12-21"), 8);
});

test("PR65 wire panel loads for Finance, unrelated refunds ack, failed leave read is unknown", () => {
  const wire = fs.readFileSync(path.join(root, "src/app/api/stripe/wire/route.ts"), "utf8");
  // GET uses the POST accounting-write gate (Finance included);
  // the full account number stays behind accounting export.
  assert.ok(wire.includes('requirePermission(request, { action: "update", resource: "accounting" })'));
  assert.ok(wire.includes("maySeeFullAccount ? settings.accountNumber : maskAccountNumber(settings.accountNumber)"));
  const webhook = fs.readFileSync(path.join(root, "src/app/api/stripe/webhook/route.ts"), "utf8");
  assert.ok(webhook.includes("Refund is not for an Actus invoice or recorded payment."));
  const cons = fs.readFileSync(path.join(root, "src/lib/constraints.ts"), "utf8");
  assert.ok(cons.includes('leave.status.status === "ok" ? approvedLeave'));
  assert.ok(cons.includes("capacity, jobs, leave].map"));
  // A reported leave failure caps confidence and is named.
  const analysis = constraints.analyzeConstraintInput({
    deals: [], quotes: [], orders: [], invoices: [], tickets: [], tasks: [], jobs: [],
    capacity: [{ person: "Ada Example", bookedHours: 10, availableHours: 40, leaveHours: null }],
    sourceStatus: [{ source: "leave", status: "error", count: 0, lastUpdated: "", detail: "Reading leave failed" }],
  }, "2026-12-16");
  assert.equal(analysis.capacity.confidence, "low");
  assert.ok(analysis.evidence.sourceFreshness.some((f) => f.source === "leave" && f.state === "error" && f.capsConfidence));
});

test("PR65 live unattributed profitability mirrors CSV exclusions", () => {
  const app = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  const start = app.indexOf("function profitUnattributed");
  const body = app.slice(start, app.indexOf("function profitMarginText", start));
  assert.ok(body.includes("seenInv") && body.includes("seenExp"), "duplicate ids count once");
  assert.ok(body.includes('"draft", "void", "voided", "cancelled", "canceled"'), "invoice exclusions mirror computeUnattributed");
  assert.ok(body.includes('"canceled", "rejected"'), "expense exclusions include rejected");
});

test("PR65 pending-only refund list posts nothing; succeeded refund.updated reconciles", () => {
  const webhook = fs.readFileSync(path.join(root, "src/app/api/stripe/webhook/route.ts"), "utf8");
  assert.ok(webhook.includes('"refund.updated"'), "refund.updated handled");
  assert.ok(webhook.includes("refunds.length > 0 && constituentRefunds.length === 0"));
  assert.ok(webhook.includes("Charge refunds have not succeeded yet."));
});

test("PR65 duplicate refund totals take the business posting lock first", () => {
  const src = fs.readFileSync(path.join(root, "src/lib/stripe-payments.ts"), "utf8");
  const refundFn = src.slice(src.indexOf("recordStripeRefundLocked"));
  const lockAt = refundFn.indexOf("await lockPeriodBusiness(db, entity);");
  const finishAt = refundFn.indexOf("const finish = async");
  assert.ok(lockAt >= 0 && finishAt > lockAt, "business lock precedes every finish() duplicate path");
});

test("PR65 conflicting capacity rows stay ambiguous in queue ranking", () => {
  const analysis = constraints.analyzeConstraintInput({
    ...constraints.EMPTY_INPUT,
    workQueue: queueWithTwoSteps(),
    workQueueUsers: [{ id: "u1", name: "Uma Example", role: "Staff" }],
    capacity: [
      { person: "Uma Example", bookedHours: 10, availableHours: 40, week: "2026-12-14" },
      { person: "Uma Example", bookedHours: 10, availableHours: 8, week: "2026-12-14" },
    ],
  }, "2026-12-16");
  assert.ok(analysis.constraintRanking.candidates.length > 0);
  assert.ok(analysis.constraintRanking.candidates.every((c) => c.loadRatio === null));
  assert.ok(analysis.constraintRanking.candidates.every((c) => c.capacityConfidence === "low"));
});
