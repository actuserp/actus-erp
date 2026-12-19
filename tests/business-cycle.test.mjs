// Complete business operating cycle demo (Dec 18, 2026).
//
// Visitor form to CRM lead to quote/order to process delay to
// constraint capacity to manager reallocation to My Day to custom
// widget review to invoice to failed payment retry to accounting
// reconciled exactly once, run for two industries through the
// same runner. Pure fixture wiring over the real cores: no
// database, no publish, no charge.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const cycle = await import("../src/lib/business-cycle.ts");

test("both industries complete the full cycle through the same runner", () => {
  const results = cycle.runBusinessCycles();
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((r) => r.scenario.industry), ["Dental clinic", "Manufacturing"]);
  for (const result of results) {
    const check = cycle.validateBusinessCycle(result);
    assert.deepEqual(check.problems, [], `${result.scenario.key}: ${check.problems.join("; ")}`);
    assert.equal(check.ok, true);
    assert.deepEqual(result.records.map((r) => r.stage), [...cycle.CYCLE_STAGES]);
  }
  // Same codebase, different businesses: no shared entity, records,
  // or amounts leak between the two runs.
  const [a, b] = results;
  assert.notEqual(a.scenario.entity, b.scenario.entity);
  assert.ok(a.records.every((r) => r.entity === a.scenario.entity));
  assert.ok(b.records.every((r) => r.entity === b.scenario.entity));
  assert.notEqual(a.scenario.amountCents, b.scenario.amountCents);
});

test("visitor form retry creates exactly one CRM lead, with consent and source", () => {
  for (const result of cycle.runBusinessCycles()) {
    assert.equal(result.form.leadsCreated, 1);
    assert.equal(result.form.submissionId, result.form.retrySubmissionId);
    assert.equal(result.form.consent, true);
    assert.equal(result.form.source, "website form");
    const lead = result.records.find((r) => r.stage === "crm-lead");
    assert.equal(lead.prevId, result.form.submissionId);
    assert.equal(lead.dbKey, "crm:deals");
  }
});

test("quote and order carry one amount into the delayed process step", () => {
  for (const result of cycle.runBusinessCycles()) {
    const quote = result.records.find((r) => r.stage === "quote");
    const order = result.records.find((r) => r.stage === "order");
    assert.equal(quote.amountCents, result.scenario.amountCents);
    assert.equal(order.amountCents, result.scenario.amountCents);
    assert.equal(order.prevId, quote.id);
    assert.equal(result.delay.linkedOrderId, order.id);
    assert.ok(result.delay.waitMinutes > 0);
    assert.ok(result.delay.slaOverdueMinutes > 0);
  }
});

test("constraint finder names the overloaded step with labor versus capacity", () => {
  const [dental, manufacturing] = cycle.runBusinessCycles();
  // 2,400 labor minutes against 20 available hours (1,200 minutes).
  assert.equal(dental.constraint.eligibleLaborMinutes, 2400);
  assert.equal(dental.constraint.availableMinutes, 1200);
  assert.equal(dental.constraint.loadRatio, 2);
  assert.equal(dental.constraint.role, "Lab coordinator");
  assert.equal(dental.constraint.overdueJobsAffected, 1);
  // 1,800 labor minutes against 15 available hours (900 minutes).
  assert.equal(manufacturing.constraint.eligibleLaborMinutes, 1800);
  assert.equal(manufacturing.constraint.availableMinutes, 900);
  assert.equal(manufacturing.constraint.loadRatio, 2);
});

test("manager reallocation brings load within capacity and moves My Day", () => {
  for (const result of cycle.runBusinessCycles()) {
    assert.equal(result.reallocation.loadRatioAfter, 1);
    assert.equal(result.reallocation.myDayBefore.length, 1);
    assert.deepEqual(result.reallocation.myDayAfter, result.reallocation.myDayBefore);
    const myDay = result.records.find((r) => r.stage === "my-day");
    assert.equal(myDay.id, result.reallocation.myDayAfter[0]);
    assert.match(myDay.title, new RegExp(result.scenario.backup.name));
  }
});

test("custom widget flags the supplier invoice over threshold for approval", () => {
  for (const result of cycle.runBusinessCycles()) {
    assert.equal(result.widget.manifestSlug, "invoice-review");
    assert.deepEqual(result.widget.flaggedInvoiceIds, [`cycle-${result.scenario.key}-supplier-invoice`]);
    assert.equal(result.widget.decision, "Approved");
  }
});

test("failed payment, retry, and duplicate webhook reconcile exactly once", () => {
  for (const result of cycle.runBusinessCycles()) {
    assert.equal(result.payment.failedAttempts, 1);
    assert.equal(result.payment.retryRecorded, true);
    assert.equal(result.payment.duplicateWebhookRecorded, false);
    assert.equal(result.payment.paymentsRecorded, 1);
    assert.equal(result.payment.journalEntries, 1);
    assert.equal(result.payment.amountPaidCents, result.scenario.amountCents);
    assert.equal(result.payment.journalDebitCents, result.scenario.amountCents);
    assert.equal(result.payment.journalCreditCents, result.scenario.amountCents);
    assert.equal(result.payment.reconciledExactlyOnce, true);
    const invoice = result.records.find((r) => r.stage === "invoice");
    assert.equal(invoice.status, "Paid");
  }
});

test("the cycle is repeatable: a second run produces the same proof", () => {
  const first = cycle.runBusinessCycles();
  const second = cycle.runBusinessCycles();
  assert.deepEqual(
    second.map((r) => r.records.map((x) => x.id)),
    first.map((r) => r.records.map((x) => x.id))
  );
  assert.deepEqual(second.map((r) => r.payment), first.map((r) => r.payment));
});

test("source: cycle wiring reuses the real cores and touches no database or charge path", () => {
  const src = fs.readFileSync(path.join(root, "src", "lib", "business-cycle.ts"), "utf8");
  for (const needle of [
    "idempotentSubmissionId",
    "projectWorkQueue",
    "rankConstraintCandidates",
    "workQueueForUser",
    "invoicesOverThreshold",
    "applyMockStripeWebhook",
  ]) {
    assert.ok(src.includes(needle), `business-cycle.ts never uses ${needle}`);
  }
  for (const banned of ["getDb", "seedDatabase", "recordStripePayment(", "fetch("]) {
    assert.ok(!src.includes(banned), `business-cycle.ts must not use ${banned}`);
  }
  assert.ok(!src.includes("—"), "business-cycle.ts contains an em dash");
  assert.ok(!src.includes("–"), "business-cycle.ts contains an en dash");
});
