// C04: BPIC complete order fixture.
//
// A third synthetic business runs lead to outreach to diagnostic
// to issue to calendar to proposal to project to invoice to
// payment, every stage linked. A duplicate Stripe webhook posts
// nothing twice (test mode pending with no keys, mock idempotency;
// the real path is recordStripePayment). Dashboards, search,
// exports, and the assistant stay inside the active business. My
// Day carries workflow and issue shortcuts. The 6 project and 50
// task baseline is preserved. Widgets and hosted stay held.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const fixtureLib = await import("../src/lib/bpic-order-fixture.ts");

const fixture = fixtureLib.buildBpicOrderFixture();

test("C04: third synthetic business, complete order trace linked", () => {
  assert.equal(fixture.businesses.length, 3);
  assert.equal(fixture.businesses[2].entity, "Entity 3");
  assert.equal(fixture.businesses[2].legalName, "Business Process Improvement Consultant");
  assert.deepEqual(
    fixture.trace.map((r) => r.stage),
    ["lead", "outreach", "diagnostic", "issue", "calendar", "proposal", "project", "invoice", "payment"]
  );
  const check = fixtureLib.validateBpicOrderTrace(fixture);
  assert.equal(check.ok, true, check.problems.join("; "));
  // Every stage opens a real record shape.
  for (const record of fixture.trace) {
    assert.ok(record.open.endsWith(record.id), record.open);
    assert.equal(record.entity, "Entity 3");
  }
  const invoice = fixture.trace.find((r) => r.stage === "invoice");
  const payment = fixture.trace.find((r) => r.stage === "payment");
  assert.equal(invoice.status, "Paid");
  assert.equal(payment.prevId, invoice.id);
  assert.equal(fixture.journal.debit, fixture.journal.credit);
});

test("C04: 6 projects and 50 tasks baseline preserved", () => {
  assert.equal(fixture.projects.length, 6);
  assert.equal(fixture.tasks.length, 50);
  assert.ok(fixture.projects.some((p) => p.id === "c04-project-1"), "trace project is one of the six");
  for (const task of fixture.tasks) {
    assert.ok(fixture.projects.some((p) => p.id === task.projectId), task.id);
    assert.equal(task.entity, "Entity 3");
  }
  // Rebuilding the fixture is deterministic: no drift, no overwrite.
  assert.deepEqual(fixtureLib.buildBpicOrderFixture(), fixture);
});

test("C04: duplicate Stripe webhook posts nothing twice", () => {
  // No keys in this environment: test mode is pending, named as such.
  const pending = fixtureLib.stripeTestModeStatus({});
  assert.equal(pending.status, "pending");
  assert.match(pending.reason, /mock idempotency only/);
  assert.equal(fixtureLib.stripeTestModeStatus({ STRIPE_SECRET_KEY: "sk_test_fictional" }).status, "configured-test");
  assert.equal(fixtureLib.stripeTestModeStatus({ STRIPE_SECRET_KEY: "sk_live_fictional" }).status, "refused-live");

  const event = {
    eventId: "evt_fictional_1",
    stripePaymentId: "pi_fictional_1",
    invoiceId: "c04-invoice-1",
    amountCents: 100000,
  };
  let state = fixtureLib.emptyMockStripeState("c04-invoice-1");
  const first = fixtureLib.applyMockStripeWebhook(state, event);
  state = first.state;
  assert.equal(first.alreadyRecorded, false);
  assert.equal(state.payments.length, 1);
  assert.equal(state.journalEntries.length, 1);
  assert.equal(state.amountPaid, 1000);

  // Same event redelivered: duplicate, no double post.
  const duplicate = fixtureLib.applyMockStripeWebhook(state, event);
  assert.equal(duplicate.alreadyRecorded, true);
  assert.equal(duplicate.duplicateEvent, true);
  assert.equal(duplicate.state.payments.length, 1);
  assert.equal(duplicate.state.journalEntries.length, 1);
  assert.equal(duplicate.state.amountPaid, 1000);

  // Same payment under a second event type: still one posting.
  const secondEvent = fixtureLib.applyMockStripeWebhook(state, { ...event, eventId: "evt_fictional_2" });
  assert.equal(secondEvent.alreadyRecorded, true);
  assert.equal(secondEvent.state.payments.length, 1);
  assert.equal(secondEvent.state.journalEntries.length, 1);

  // The real webhook path is the shared idempotent recorder.
  const webhook = read("src/app/api/stripe/webhook/route.ts");
  assert.match(webhook, /recordStripePayment/);
  const payments = read("src/lib/stripe-payments.ts");
  assert.match(payments, /stripe_webhook_events/);
  assert.match(payments, /duplicateEvent/);
});

test("C04: dashboards, search, exports, and assistant stay in one business", () => {
  const surfaces = fixtureLib.isolatedSurfaces(fixture, "Entity 3");
  // Dashboard totals count only the BPIC invoice, not the other
  // business's same-keyword $7,000 invoice.
  assert.equal(surfaces.dashboard.invoiceTotal, 1000);
  assert.equal(surfaces.dashboard.openIssues, 1);
  assert.equal(surfaces.dashboard.records, fixture.trace.length + 1);
  // Search finds the Harbor records of this business only.
  assert.ok(surfaces.search.length > 0);
  assert.ok(surfaces.search.every((r) => r.entity === "Entity 3"));
  assert.ok(!surfaces.search.some((r) => r.id.startsWith("c04-other")));
  // Export carries no other-business row or amount.
  assert.ok(!surfaces.exportCsv.includes("c04-other"));
  assert.ok(!surfaces.exportCsv.includes("7000"));
  assert.ok(surfaces.exportCsv.includes("c04-invoice-1"));
  // Assistant context names no other business record.
  assert.ok(!surfaces.assistantContext.includes("c04-other"));
  assert.ok(!surfaces.assistantContext.includes("Fictional Harbor Other"));
  assert.ok(surfaces.assistantContext.includes("c04-issue-1"));

  // The same surfaces for Entity 1 see only Entity 1.
  const demo = fixtureLib.isolatedSurfaces(fixture, "Entity 1");
  assert.equal(demo.dashboard.records, 1);
  assert.equal(demo.dashboard.invoiceTotal, 0);
  assert.ok(!demo.exportCsv.includes("c04-invoice-1"));
  assert.ok(!demo.assistantContext.includes("Entity 3"));
});

test("C04: My Day shortcuts open the workflow and the issue", () => {
  const shortcuts = fixtureLib.myDayShortcuts(fixture);
  assert.equal(shortcuts.workflow.open, "seed:workflows:workflows:c04-workflow-1");
  assert.equal(shortcuts.issue.open, "seed:bpic:issue-tracking:c04-issue-1");
  assert.equal(shortcuts.workflow.entity, "Entity 3");
  assert.equal(shortcuts.issue.entity, "Entity 3");

  const crm = read("src/app/erp/crm-app.js");
  assert.match(crm, /Workflow shortcut/);
  assert.match(crm, /Issue shortcut/);
  assert.match(crm, /myDayShortcuts/);
  // The shortcut buttons ride the existing open handler: workflow
  // items open the builder, issue items open the record.
  assert.match(crm, /parts\[1\] === "workflows" && parts\[2\] === "workflows"\) openWorkflow\(parts\[3\]\)/);
  assert.match(crm, /openSeedRecord\(parts\[1\], parts\[2\], parts\[3\]\)/);
});
