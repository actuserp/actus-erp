// Batch B constraints centerpiece tests (Dec 14, 2026, IDs 21 to 30).
//
// The five Astra verification scenarios run here as CI tests with
// sane outcomes, plus capacity hours, unmapped stages, source
// failure, conversion windows, profit unlocked, limiting-step
// ranking, the six dashboard questions, and experiment and override
// persistence over a fake database. Live Postgres, when reachable,
// proves the migration and the seeded analysis end to end.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const lib = await import("../src/lib/constraints.ts");
const { analyzeConstraintInput, EMPTY_INPUT } = lib;
const AS_OF = "2026-12-14";

// --- The five Astra scenarios ----------------------------------------------

test("Astra stage name: Qualified and Discovery give the same verdict", () => {
  const make = (stage) => ({
    ...EMPTY_INPUT,
    deals: [1, 2, 3, 4].map(() => ({ stage, value: 100, next: "" })),
  });
  const qualified = analyzeConstraintInput(make("Qualified"), AS_OF);
  const discovery = analyzeConstraintInput(make("Discovery"), AS_OF);
  assert.equal(discovery.verdict, qualified.verdict);
  assert.equal(discovery.confidence, qualified.confidence);
  assert.deepEqual(discovery.scores, qualified.scores);
  assert.deepEqual(discovery.bottleneck, qualified.bottleneck);
  // Four small open deals with nothing else is not a demand verdict.
  assert.equal(qualified.verdict, "insufficient");
  assert.equal(qualified.confidence, "low");
});

test("Astra order load: a future Confirmed order counts as committed load", () => {
  const a = analyzeConstraintInput(
    { ...EMPTY_INPUT, orders: [{ status: "Confirmed", due: "2026-12-20", total: 4800 }] },
    AS_OF
  );
  assert.equal(a.capacity.committedOrders, 1);
  assert.equal(a.capacity.committedValue, 4800);
  assert.ok(!a.signals.some((s) => s.id === "idle-capacity"), "committed work is not idle capacity");
  assert.notEqual(a.verdict, "demand");
  assert.equal(a.confidence, "low");
});

test("Astra cancellation: a Cancelled order is excluded from load and lateness", () => {
  const a = analyzeConstraintInput(
    { ...EMPTY_INPUT, orders: [{ status: "Cancelled", due: "2026-12-01", total: 4800 }] },
    AS_OF
  );
  assert.equal(a.capacity.committedOrders, 0);
  assert.ok(!a.signals.some((s) => s.id === "overdue-orders"));
  assert.notEqual(a.verdict, "supply");
  assert.ok(a.evidence.notes.some((n) => n.includes("cancelled order")));
});

test("Astra materiality: one $1 order one day late is insufficient evidence", () => {
  const a = analyzeConstraintInput(
    { ...EMPTY_INPUT, orders: [{ status: "In production", due: "2026-12-13", total: 1 }] },
    AS_OF
  );
  assert.equal(a.verdict, "insufficient");
  assert.equal(a.confidence, "low");
  assert.ok(a.scores.supply < 1.5, `tiny item score stays small: ${a.scores.supply}`);
});

test("Astra tied evidence: verdict and bottleneck stay coherent", () => {
  const a = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      deals: [{ stage: "Qualified", value: 1500, next: "" }],
      orders: [{ status: "In production", due: "2026-12-13", total: 1 }],
    },
    AS_OF
  );
  // Either mixed, or a winner whose bottleneck sits on its own side.
  // Never supply paired with Lead generation.
  if (a.verdict === "supply") assert.notEqual(a.bottleneck?.stage, "lead-gen");
  if (a.verdict === "mixed" || a.verdict === "insufficient") assert.equal(a.bottleneck, null);
  assert.ok(["mixed", "insufficient", "demand"].includes(a.verdict), a.verdict);
});

// --- Stage meanings ----------------------------------------------------------

test("unmapped stages are flagged, excluded, and fixed by an explicit mapping", () => {
  const input = {
    ...EMPTY_INPUT,
    deals: [1, 2, 3, 4].map(() => ({ stage: "Site visit booked", value: 5000, next: "2026-12-20" })),
    orders: [{ status: "Delivered", due: "2026-12-01", total: 9000 }],
  };
  const before = analyzeConstraintInput(input, AS_OF);
  assert.equal(before.unmappedStages.length, 1);
  assert.equal(before.unmappedStages[0].stage, "Site visit booked");
  assert.ok(before.evidence.notes.some((n) => n.includes("unmapped")));
  const after = analyzeConstraintInput(
    { ...input, stageMeanings: [{ source: "deals", stage: "Site visit booked", meaning: "open" }] },
    AS_OF
  );
  assert.equal(after.unmappedStages.length, 0);
  assert.ok(!after.signals.some((s) => s.id === "thin-pipeline"), "mapped open deals fill the pipeline");
  assert.equal(after.stageMeanings.find((s) => s.stage === "Site visit booked")?.origin, "explicit");
});

test("explicit mapping wins over the built-in synonym", () => {
  const a = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      orders: [{ status: "Confirmed", due: "2026-12-20", total: 4800 }],
      stageMeanings: [{ source: "orders", stage: "Confirmed", meaning: "cancelled" }],
    },
    AS_OF
  );
  assert.equal(a.capacity.committedOrders, 0);
});

// --- Capacity ----------------------------------------------------------------

test("capacity: booked hours against available hours drives a supply signal", () => {
  const a = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      deals: [1, 2, 3, 4].map(() => ({ stage: "Qualified", value: 6000, next: "2026-12-20" })),
      orders: [
        { status: "Confirmed", due: "2026-12-20", total: 8000, hours: 30 },
        { status: "In production", due: "2026-12-18", total: 7000, hours: 25 },
        { status: "Delivered", due: "2026-12-01", total: 9000 },
      ],
      capacity: [
        { person: "Ada", bookedHours: 39, availableHours: 40 },
        { person: "Ben", bookedHours: 37, availableHours: 40 },
      ],
    },
    AS_OF
  );
  assert.equal(a.capacity.bookedHours, 76);
  assert.equal(a.capacity.availableHours, 80);
  assert.equal(a.capacity.utilization, 0.95);
  assert.equal(a.capacity.committedHours, 55);
  assert.ok(a.signals.some((s) => s.id === "capacity-full"));
  assert.equal(a.verdict, "supply");
  assert.equal(a.bottleneck?.stage, "fulfilment");
});

test("capacity: a full week blocks the add-more-leads prescription", () => {
  const a = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      deals: [{ stage: "New lead", value: 4000, next: "2026-12-20" }],
      quotes: [
        { status: "Declined", total: 4000 },
        { status: "Declined", total: 5000 },
        { status: "Accepted", total: 3000 },
      ],
      orders: [{ status: "Delivered", due: "2026-12-01", total: 9000 }],
      capacity: [{ person: "Ada", bookedHours: 38, availableHours: 40 }],
    },
    AS_OF
  );
  assert.ok(!a.prescriptions.some((p) => p.title === "Put more into marketing"));
});

test("capacity: leave and commitments exhausting net capacity keep the overload signal", () => {
  // Ada has 30 booked hours but leave plus planned commitments
  // consume all 40 available hours, so net capacity is zero and
  // utilization has no denominator. That must read as over
  // capacity everywhere downstream, never as 0 percent booked.
  const a = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      deals: [1, 2, 3, 4].map(() => ({ stage: "Qualified", value: 6000, next: "2026-12-20" })),
      orders: [
        { status: "Confirmed", due: "2026-12-20", total: 8000, hours: 30 },
        { status: "Delivered", due: "2026-12-01", total: 9000 },
      ],
      capacity: [
        { person: "Ada", bookedHours: 30, availableHours: 40, leaveHours: 25, committedHours: 15 },
        { person: "Ben", bookedHours: 0, availableHours: 40, leaveHours: 40 },
      ],
    },
    AS_OF
  );
  assert.equal(a.capacity.netAvailableHours, 0);
  assert.equal(a.capacity.utilization, null);
  assert.equal(a.capacity.overloaded, true);
  assert.equal(a.capacity.outstandingBookedHours, 30);
  assert.equal(a.capacity.spareHours, 0);
  assert.match(a.capacity.detail, /over capacity: 30 booked hours have no net capacity/);
  assert.doesNotMatch(a.capacity.detail, /0% booked/);
  // The overloaded person sorts first and carries the load
  // explicitly; Ben, with nothing booked, is not overloaded.
  assert.equal(a.capacity.people[0].person, "Ada");
  assert.equal(a.capacity.people[0].overloaded, true);
  assert.equal(a.capacity.people[0].outstandingBookedHours, 30);
  assert.equal(a.capacity.people[0].utilization, null);
  assert.equal(a.capacity.people[1].overloaded, false);
  assert.equal(a.capacity.people[1].outstandingBookedHours, 0);

  const full = a.signals.find((s) => s.id === "capacity-full");
  assert.ok(full, "zero net capacity with booked load is a capacity-full signal");
  assert.equal(full.weight, 3);
  assert.match(full.detail, /30 booked hours remain against 0 net available hours/);
  assert.match(full.detail, /Ada with 30 booked hours and no net capacity/);
  assert.doesNotMatch(full.detail, /0%/);
  assert.ok(!a.signals.some((s) => s.id === "idle-capacity"), "overloaded is never idle capacity");
  assert.equal(a.verdict, "supply");
  assert.equal(a.bottleneck?.stage, "fulfilment");

  const fulfilment = a.funnel.find((f) => f.stage === "fulfilment");
  assert.match(fulfilment.measured, /30 booked hours against 0 net available hours \(over capacity\)/);
  assert.match(fulfilment.detail, /no net capacity left/);
  assert.equal(fulfilment.health, "weak");
});

test("capacity: exhausted net capacity blocks add-more-leads advice on demand and mixed verdicts", () => {
  const demand = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      deals: [{ stage: "New lead", value: 4000, next: "2026-12-20" }],
      quotes: [
        { status: "Declined", total: 4000 },
        { status: "Declined", total: 5000 },
        { status: "Accepted", total: 3000 },
      ],
      orders: [{ status: "Delivered", due: "2026-12-01", total: 9000 }],
      capacity: [{ person: "Ada", bookedHours: 30, availableHours: 40, leaveHours: 40 }],
    },
    AS_OF
  );
  assert.equal(demand.capacity.overloaded, true);
  assert.equal(demand.verdict, "demand");
  const check = demand.prescriptions.find((p) => p.title === "Check booked hours before adding leads");
  assert.ok(check, "tight capacity prescription fires on zero net capacity");
  assert.match(check.detail, /30 booked hours remain against 0 net available hours/);
  assert.doesNotMatch(check.detail, /0%/);
  assert.ok(!demand.prescriptions.some((p) => p.title === "Put more into marketing"));

  const mixed = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      deals: [{ stage: "New lead", value: 4000, next: "2026-12-20" }],
      capacity: [
        { person: "Ada", bookedHours: 20, availableHours: 40, leaveHours: 40 },
        { person: "Ben", bookedHours: 10, availableHours: 40, committedHours: 40 },
      ],
    },
    AS_OF
  );
  assert.equal(mixed.capacity.overloaded, true);
  assert.equal(mixed.capacity.outstandingBookedHours, 30);
  assert.equal(mixed.verdict, "mixed");
  const hold = mixed.prescriptions.find((p) => p.title === "Do not buy more leads into a full week");
  assert.ok(hold, "mixed verdict keeps the full-week prescription");
  assert.match(hold.detail, /30 booked hours remain against 0 net available hours/);
  assert.doesNotMatch(hold.detail, /0%/);
});

test("capacity: zero net capacity with nothing booked is not an overload, and a fullest overloaded person is named", () => {
  const empty = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      orders: [{ status: "Delivered", due: "2026-12-01", total: 9000 }],
      capacity: [{ person: "Ada", bookedHours: 0, availableHours: 40, leaveHours: 40 }],
    },
    AS_OF
  );
  assert.equal(empty.capacity.utilization, null);
  assert.equal(empty.capacity.overloaded, false);
  assert.equal(empty.capacity.outstandingBookedHours, 0);
  assert.match(empty.capacity.detail, /no net capacity and nothing booked/);
  assert.doesNotMatch(empty.capacity.detail, /0% booked/);
  assert.ok(!empty.signals.some((s) => s.id === "capacity-full"));

  // Aggregate net capacity is positive here, but the fullest
  // person is overloaded on her own row and must not read as 0%.
  const mixedRows = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      deals: [1, 2, 3, 4].map(() => ({ stage: "Qualified", value: 6000, next: "2026-12-20" })),
      orders: [{ status: "Confirmed", due: "2026-12-20", total: 8000, hours: 30 }],
      capacity: [
        { person: "Ada", bookedHours: 10, availableHours: 40, leaveHours: 40 },
        { person: "Ben", bookedHours: 30, availableHours: 40 },
      ],
    },
    AS_OF
  );
  assert.equal(mixedRows.capacity.utilization, 1);
  assert.equal(mixedRows.capacity.overloaded, false);
  assert.equal(mixedRows.capacity.people[0].person, "Ada");
  assert.equal(mixedRows.capacity.people[0].overloaded, true);
  const full = mixedRows.signals.find((s) => s.id === "capacity-full");
  assert.ok(full);
  assert.match(full.detail, /Ada with 10 booked hours and no net capacity/);
  assert.doesNotMatch(full.detail, /Ada at 0%/);
});

// --- Evidence quality ----------------------------------------------------------

test("a failed required source withholds the verdict", () => {
  const a = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      orders: [{ status: "In production", due: "2026-12-01", total: 9000 }],
      sourceStatus: [
        { source: "orders", status: "error", count: 0, lastUpdated: "", detail: "read failed" },
        { source: "deals", status: "ok", count: 0, lastUpdated: "2026-12-14", detail: "ok" },
      ],
    },
    AS_OF
  );
  assert.equal(a.verdict, "insufficient");
  assert.match(a.verdictReason, /withheld/);
});

test("missing sources are reported as missing, never as zero activity", () => {
  const a = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      sourceStatus: [{ source: "capacity", status: "missing", count: 0, lastUpdated: "", detail: "none" }],
    },
    AS_OF
  );
  assert.ok(a.evidence.notes.some((n) => n.includes("Missing sources: capacity")));
});

test("stale sources cap confidence and are named", () => {
  const input = {
    ...EMPTY_INPUT,
    deals: [1, 2, 3, 4].map(() => ({ stage: "Qualified", value: 6000, next: "2026-12-20" })),
    orders: [1, 2, 3].map(() => ({ status: "In production", due: "2026-12-01", total: 9000 })),
    invoices: [{ status: "Sent", due: "2026-12-01", owed: 8000 }],
    sourceStatus: [{ source: "orders", status: "ok", count: 3, lastUpdated: "2026-08-01", detail: "ok" }],
  };
  const a = analyzeConstraintInput(input, AS_OF);
  assert.equal(a.verdict, "supply");
  assert.notEqual(a.confidence, "high");
  assert.ok(a.evidence.freshnessDays > 90);
});

// --- Conversion window ---------------------------------------------------------

test("conversion compares a window with its baseline and the target", () => {
  const quotes = [
    { status: "Accepted", total: 5000, date: "2026-12-01", service: "Install" },
    { status: "Declined", total: 5000, date: "2026-11-20", service: "Install" },
    { status: "Declined", total: 5000, date: "2026-11-10", service: "Repair" },
    { status: "Accepted", total: 5000, date: "2026-08-15", service: "Install" },
    { status: "Accepted", total: 5000, date: "2026-08-01", service: "Install" },
    { status: "Accepted", total: 5000, date: "2026-07-20", service: "Repair" },
  ];
  const a = analyzeConstraintInput({ ...EMPTY_INPUT, quotes, options: { windowDays: 90, targetWins: 4 } }, AS_OF);
  assert.equal(a.conversion.decided, 3);
  assert.equal(a.conversion.accepted, 1);
  assert.equal(a.conversion.baselineDecided, 3);
  assert.equal(a.conversion.baselineRate, 1);
  assert.equal(a.conversion.targetWins, 4);
  assert.ok(a.conversion.byService.some((g) => g.service === "Install"));
});

// --- Profit unlocked and limiting step -----------------------------------------

test("profit unlocked is capped by demand and subtracts change cost", () => {
  const a = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      deals: [{ stage: "Qualified", value: 10000, next: "2026-12-20" }],
      orders: [
        { status: "In production", due: "2026-12-01", total: 10000, hours: 20 },
        { status: "Delivered", due: "2026-12-01", total: 10000 },
      ],
      invoices: [{ status: "Sent", due: "2026-12-01", owed: 6000 }],
      tickets: [{ status: "Open", priority: "High", due: "2026-12-01" }],
      capacity: [{ person: "Ada", bookedHours: 40, availableHours: 40 }],
      jobs: [{ revenue: 10000, cost: 6000, margin: 4000, hours: 20 }],
      options: { extraCapacityHours: 200, changeCost: 1000 },
    },
    AS_OF
  );
  assert.equal(a.verdict, "supply");
  assert.equal(a.profitUnlocked.contributionPerJob, 4000);
  assert.equal(a.profitUnlocked.cappedBy, "demand");
  assert.ok(a.profitUnlocked.amount < 200 / 20 * 4000, "demand caps the estimate");
  assert.match(a.profitUnlocked.detail, /change cost/);
});

test("limiting step ranks by queued hours and missed dates", () => {
  const a = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      deals: [1, 2, 3, 4].map(() => ({ stage: "Qualified", value: 6000, next: "2026-12-20" })),
      orders: [1, 2, 3].map(() => ({ status: "In production", due: "2026-12-01", total: 9000 })),
      processes: [
        { id: "p1", title: "Quiet process", kind: "workflow", category: "Supply", pain: 50, painLabel: "50 runs", href: "/erp#/workflows/workflows/p1", queuedHours: 0, overdueCount: 0 },
        { id: "p2", title: "Jammed install step", kind: "workflow", category: "Supply", pain: 2, painLabel: "2 runs", href: "/erp#/workflows/workflows/p2", queuedHours: 40, overdueCount: 3 },
      ],
    },
    AS_OF
  );
  assert.equal(a.limitingStep?.title, "Jammed install step");
  assert.equal(a.constrainedProcesses[0].title, "Jammed install step");
});

test("dashboard answers the six questions", () => {
  const a = analyzeConstraintInput(EMPTY_INPUT, AS_OF);
  for (const key of ["limitingGrowth", "evidence", "process", "profitUnlocked", "owner", "interventionResult"]) {
    assert.ok(typeof a.dashboard[key] === "string" && a.dashboard[key].length > 10, key);
  }
  assert.match(a.dashboard.owner, /No owner assigned/);
});

// --- Persistence over a fake database ------------------------------------------

function fakeDb() {
  const meanings = [];
  const experiments = [];
  const overrides = [];
  return {
    meanings, experiments, overrides,
    exec: async () => {},
    prepare(sql) {
      return {
        all: async (...params) => {
          if (sql.includes("FROM constraint_stage_meanings WHERE entity")) return meanings.filter((r) => r.entity === params[0]);
          if (sql.includes("FROM constraint_stage_meanings WHERE source")) return meanings.filter((r) => r.source === params[0] && r.stage_key === params[1]);
          if (sql.includes("FROM constraint_experiments")) return experiments.filter((r) => r.entity === params[0]);
          throw new Error("unexpected all: " + sql);
        },
        get: async (...params) => {
          if (sql.includes("FROM constraint_verdict_overrides")) return overrides.filter((r) => r.entity === params[0] && r.active === 1).slice(-1)[0];
          throw new Error("unexpected get: " + sql);
        },
        run: async (...params) => {
          if (sql.startsWith("INSERT INTO constraint_stage_meanings")) {
            const [entity, source, stage_key, stage_label, meaning] = params;
            const found = meanings.find((r) => r.entity === entity && r.source === source && r.stage_key === stage_key);
            if (found) { found.stage_label = stage_label; found.meaning = meaning; }
            else meanings.push({ entity, source, stage_key, stage_label, meaning });
            return { changes: 1 };
          }
          if (sql.startsWith("DELETE FROM constraint_stage_meanings")) {
            const [entity, source, stage_key] = params;
            const i = meanings.findIndex((r) => r.entity === entity && r.source === source && r.stage_key === stage_key);
            if (i >= 0) meanings.splice(i, 1);
            return { changes: 1 };
          }
          if (sql.startsWith("INSERT INTO constraint_experiments")) {
            const [id, entity, title, side, bottleneck_stage, owner, target_metric, target_value, baseline_value, baseline_detail, review_date, intervention, created_by, created_at] = params;
            experiments.push({ id, entity, title, side, bottleneck_stage, owner, target_metric, target_value, baseline_value, baseline_detail, status: "active", review_date, intervention, result_value: null, result_note: "", created_by, created_at, completed_at: "" });
            return { changes: 1 };
          }
          if (sql.startsWith("UPDATE constraint_experiments")) {
            const [result_value, result_note, completed_at, entity, id] = params;
            const row = experiments.find((r) => r.entity === entity && r.id === id);
            if (row) { row.status = "completed"; row.result_value = result_value; row.result_note = result_note; row.completed_at = completed_at; }
            return { changes: row ? 1 : 0 };
          }
          if (sql.startsWith("UPDATE constraint_verdict_overrides")) {
            for (const r of overrides) if (r.entity === params[0]) r.active = 0;
            return { changes: 1 };
          }
          if (sql.startsWith("INSERT INTO constraint_verdict_overrides")) {
            const [id, entity, verdict, cause, evidence, review_date, owner, created_by, created_at] = params;
            overrides.push({ id, entity, verdict, cause, evidence, review_date, owner, created_by, created_at, active: 1 });
            return { changes: 1 };
          }
          throw new Error("unexpected run: " + sql);
        },
      };
    },
  };
}

test("stage meaning mapping follows a rename and stays per business", async () => {
  const db = fakeDb();
  await lib.setStageMeaning(db, "Entity 1", "deals", "Site visit booked", "open", "Owner");
  await lib.setStageMeaning(db, "Entity 2", "deals", "Site visit booked", "committed", "Owner");
  const moved = await lib.carryStageMeaningRename(db, "crm:deals", "Site visit booked", "Walkthrough booked");
  assert.equal(moved, 2);
  assert.deepEqual(await lib.listStageMeanings(db, "Entity 1"), [
    { source: "deals", stage: "Walkthrough booked", meaning: "open" },
  ]);
  assert.deepEqual(await lib.listStageMeanings(db, "Entity 2"), [
    { source: "deals", stage: "Walkthrough booked", meaning: "committed" },
  ]);
});

test("experiment keeps owner, target, review date, baseline, and result", async () => {
  const db = fakeDb();
  const created = await lib.createExperiment(
    db, "Entity 1",
    {
      title: "Clear overdue installs", side: "supply", bottleneckStage: "fulfilment",
      owner: "Ada", targetMetric: "supply score", targetValue: 2, baselineValue: 6.4,
      baselineDetail: JSON.stringify({ verdict: "supply" }), reviewDate: "2026-12-21",
      intervention: "Saturday install crew",
    },
    "Owner"
  );
  assert.equal(created.owner, "Ada");
  assert.equal(created.baselineValue, 6.4);
  const done = await lib.completeExperiment(db, "Entity 1", created.id, 1.8, "Backlog cleared");
  assert.equal(done.status, "completed");
  assert.equal(done.resultValue, 1.8);
  // Another business cannot complete or see it.
  assert.equal(await lib.completeExperiment(db, "Entity 2", created.id, 0, "no"), null);
  assert.equal((await lib.listExperiments(db, "Entity 2")).length, 0);
});

test("owner override records cause, evidence, and review date", async () => {
  const db = fakeDb();
  const saved = await lib.setVerdictOverride(
    db, "Entity 1",
    { verdict: "supply", cause: "One installer out", evidence: "Booked 39 of 40 hours", reviewDate: "2026-12-21", owner: "Ada" },
    "Owner"
  );
  assert.equal(saved.verdict, "supply");
  const a = analyzeConstraintInput({ ...EMPTY_INPUT, override: saved }, AS_OF);
  assert.equal(a.confirmedVerdict, "supply");
  assert.match(a.dashboard.limitingGrowth, /owner confirmed supply/);
  await lib.clearVerdictOverride(db, "Entity 1");
  assert.equal(await lib.getVerdictOverride(db, "Entity 1"), null);
});

// --- Wiring --------------------------------------------------------------------

test("POST /api/constraints is session gated", async () => {
  const { POST } = await import("../src/app/api/constraints/route.ts");
  const res = await POST(
    new Request("http://localhost/api/constraints", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "map-stage", source: "deals", stage: "X", meaning: "open" }),
    })
  );
  assert.equal(res.status, 401);
});

test("source: constraint sits at the top of My Day and the page asks six questions", () => {
  const crm = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");
  const myDay = crm.slice(crm.indexOf("function renderMyDay()"));
  assert.ok(myDay.indexOf("myDayConstraint") < myDay.indexOf('myDaySection("Overdue"'), "constraint card is above the task lists");
  assert.ok(crm.includes('previewFetch("/api/constraints?entity="'), "My Day reads the constraint analysis");
  const page = fs.readFileSync(path.join(root, "src", "app", "constraints", "page.tsx"), "utf8");
  for (const q of ["What is limiting growth?", "What is the evidence?", "Which process?", "How much profit is unlocked?", "Who owns it?", "What did the intervention do?"]) {
    assert.ok(page.includes(q), q);
  }
  assert.ok(!page.includes("—") && !page.includes("–"), "no em or en dashes");
});

test("source: migration 0021 and backup carry the constraint tables", () => {
  const sql = fs.readFileSync(path.join(root, "supabase", "migrations", "0021_constraints_centerpiece.sql"), "utf8");
  for (const table of ["constraint_stage_meanings", "constraint_experiments", "constraint_verdict_overrides"]) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`), table);
  }
  const backup = fs.readFileSync(path.join(root, "src", "lib", "backup.ts"), "utf8");
  for (const table of ["constraint_stage_meanings:", "constraint_experiments:", "constraint_verdict_overrides:"]) {
    assert.ok(backup.includes(table), table);
  }
});

// --- Live Postgres ---------------------------------------------------------------

import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("batch-b constraints: no live Postgres reachable; live tests skipped.");
const dbName = live ? await createScratchDb(found.admin, "actus_batch_b_constraints") : null;
let liveDb = null;
let closeDb = null;
if (live) {
  const scratchUrl = scratchDbUrl(found.url, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("batch-b constraints: " + msg));
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
  await closeDb();
  liveDb = dbMod.getDb();
}
test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  await found.admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await found.admin.end();
});
const liveTest = live ? test : test.skip;

liveTest("live seeded analysis reads capacity hours and names a verdict", async () => {
  const a = await lib.analyzeConstraints(liveDb, "Entity 1");
  assert.equal(a.capacity.status, "ok");
  assert.ok(a.capacity.availableHours > 0);
  assert.ok(a.capacity.committedOrders >= 1, "seeded Confirmed order counts as load");
  assert.ok(["supply", "demand", "mixed"].includes(a.verdict), a.verdictReason);
  assert.ok(a.sourceStatus.every((s) => s.status !== "error"), JSON.stringify(a.sourceStatus));
});

liveTest("live stage mapping, experiment, and override round-trip per business", async () => {
  await lib.setStageMeaning(liveDb, "Entity 1", "deals", "Walkthrough booked", "open", "Tester");
  assert.deepEqual(await lib.listStageMeanings(liveDb, "Entity 1"), [
    { source: "deals", stage: "Walkthrough booked", meaning: "open" },
  ]);
  assert.equal((await lib.listStageMeanings(liveDb, "Entity 2")).length, 0);
  const moved = await lib.carryStageMeaningRename(liveDb, "crm:deals", "Walkthrough booked", "Site visit booked");
  assert.equal(moved, 1);
  assert.equal((await lib.listStageMeanings(liveDb, "Entity 1"))[0].stage, "Site visit booked");
  const exp = await lib.createExperiment(
    liveDb, "Entity 1",
    {
      title: "Live experiment", side: "supply", bottleneckStage: "fulfilment", owner: "Ada",
      targetMetric: "supply score", targetValue: 2, baselineValue: 6,
      baselineDetail: "{}", reviewDate: "2026-12-21", intervention: "Extra crew",
    },
    "Tester"
  );
  const done = await lib.completeExperiment(liveDb, "Entity 1", exp.id, 1.5, "Worked");
  assert.equal(done.status, "completed");
  await lib.setVerdictOverride(
    liveDb, "Entity 1",
    { verdict: "supply", cause: "Crew short", evidence: "Hours booked", reviewDate: "2026-12-21", owner: "Ada" },
    "Tester"
  );
  assert.equal((await lib.getVerdictOverride(liveDb, "Entity 1")).cause, "Crew short");
  assert.equal(await lib.getVerdictOverride(liveDb, "Entity 2"), null);
});
