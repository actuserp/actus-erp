// Review C fixes (Dec 16, 2026 review): F1 per-input freshness,
// F2 profit guidance, P1 invalid graphs and atomic run starts,
// P2 shared-person capacity, P3 collapsed channel action and a
// readable canvas default. The F1/F2 scenarios table from the
// review runs here as fixtures with the corrected outcomes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const { analyzeConstraintInput, EMPTY_INPUT } = await import("../src/lib/constraints.ts");
const proc = await import("../src/lib/process-execution.ts");

const AS_OF = "2026-12-16";
const SOURCES = ["deals", "quotes", "orders", "invoices", "tickets", "tasks", "capacity", "jobs"];

function supplyBase() {
  return {
    ...EMPTY_INPUT,
    deals: [1, 2, 3, 4].map(() => ({ stage: "Qualified", value: 6000, next: "2026-12-20" })),
    quotes: [1, 2, 3].map(() => ({ status: "Accepted", total: 6000 })),
    orders: [1, 2, 3].map(() => ({ status: "In production", due: "2026-12-01", total: 9000, hours: 20 })),
    invoices: [{ status: "Sent", due: "2026-12-01", owed: 8000 }],
    tickets: [{ status: "Open", priority: "High", due: "2026-12-01" }],
    tasks: [{ status: "In progress", due: "2026-12-01", hours: 5 }],
    capacity: [{ person: "Ada", bookedHours: 39, availableHours: 40 }],
    jobs: [{ revenue: 10000, cost: 6000, margin: 4000, hours: 20 }],
  };
}
function statuses(input, dateFor) {
  return SOURCES.map((source) => {
    const count = (input[source] ?? []).length;
    const spec = dateFor(source, count);
    return { source, status: spec.status ?? "ok", count: spec.count ?? count, lastUpdated: spec.date ?? "", detail: spec.detail ?? "ok" };
  });
}
const current = () => ({ date: AS_OF });

// --- F1/F2: the review scenarios table -------------------------------------
// Review outcomes were High/$1,855, Medium/$1,855, High/$1,855,
// High/$1,855, High/$12,243, Insufficient/$12,243. Corrected: no
// scenario with a missing, outdated, unknown, or future material
// input earns high confidence, and no supply profit headline
// appears without an explicit capacity change.

const scenarios = [
  {
    name: "original demo including a future-dated source",
    make() {
      const input = supplyBase();
      input.sourceStatus = statuses(input, (s) => (s === "tickets" ? { date: "2027-06-01" } : current()));
      return input;
    },
    verdict: "supply", confidence: "medium",
    issue: ["tickets", "future"],
  },
  {
    name: "all feed dates set to January 1, 2025",
    make() {
      const input = supplyBase();
      input.sourceStatus = statuses(input, () => ({ date: "2025-01-01" }));
      return input;
    },
    verdict: "supply", confidence: "medium",
    issue: ["orders", "outdated"],
  },
  {
    name: "only tickets current, all other feeds dated January 1, 2025",
    make() {
      const input = supplyBase();
      input.sourceStatus = statuses(input, (s) => (s === "tickets" ? current() : { date: "2025-01-01" }));
      return input;
    },
    verdict: "supply", confidence: "medium",
    issue: ["orders", "outdated"],
  },
  {
    name: "all update dates blank",
    make() {
      const input = supplyBase();
      input.sourceStatus = statuses(input, () => ({ date: "" }));
      return input;
    },
    verdict: "supply", confidence: "medium",
    issue: ["orders", "unknown"],
  },
  {
    name: "orders missing",
    make() {
      const input = supplyBase();
      input.orders = [];
      input.sourceStatus = statuses(input, (s) =>
        s === "orders" ? { status: "missing", count: 0, date: "" } : current());
      return input;
    },
    verdict: "supply", confidence: "medium",
    issue: ["orders", "missing"],
  },
  {
    name: "orders read failed",
    make() {
      const input = supplyBase();
      input.orders = [];
      input.sourceStatus = statuses(input, (s) =>
        s === "orders" ? { status: "error", count: 0, date: "" } : current());
      return input;
    },
    verdict: "insufficient", confidence: "low",
    issue: ["orders", "error"],
  },
];

for (const sc of scenarios) {
  test(`F1/F2 scenario: ${sc.name}`, () => {
    const a = analyzeConstraintInput(sc.make(), AS_OF);
    assert.equal(a.verdict, sc.verdict, a.verdictReason);
    assert.equal(a.confidence, sc.confidence);
    assert.notEqual(a.confidence, "high");
    const [source, state] = sc.issue;
    const row = a.evidence.sourceFreshness.find((f) => f.source === source);
    assert.ok(row, `freshness row for ${source}`);
    assert.equal(row.state, state);
    assert.equal(row.capsConfidence, true);
    assert.ok(row.fix.length > 10, "fix named for the affected source");
    assert.ok(
      a.evidence.notes.some((n) => n.includes(row.label) && n.includes("Fix:")),
      "screen notes identify the source and how to fix it"
    );
    // No dollar profit headline in any scenario: supply needs an
    // explicit capacity change, insufficient shows nothing.
    assert.equal(a.profitUnlocked.amount, null);
    assert.ok(!/\$\d/.test(a.dashboard.profitUnlocked) || sc.verdict === "supply" && a.profitUnlocked.scenarios.length > 0 && !/Modeled profit/.test(a.dashboard.profitUnlocked),
      a.dashboard.profitUnlocked);
  });
}

test("F1: all material inputs current earns high confidence", () => {
  const input = supplyBase();
  input.sourceStatus = statuses(input, current);
  const a = analyzeConstraintInput(input, AS_OF);
  assert.equal(a.verdict, "supply");
  assert.equal(a.confidence, "high", a.confidenceReasons.join(" "));
  assert.equal(a.evidence.confidenceCap, "high");
  assert.ok(a.evidence.sourceFreshness.every((f) => !f.capsConfidence));
});

test("F1: a confirmed empty feed is known coverage, not missing", () => {
  const input = supplyBase();
  input.jobs = [];
  input.sourceStatus = statuses(input, (s) => (s === "jobs" ? { date: "" } : current()));
  const a = analyzeConstraintInput(input, AS_OF);
  const jobs = a.evidence.sourceFreshness.find((f) => f.source === "jobs");
  assert.equal(jobs.state, "empty");
  assert.equal(jobs.capsConfidence, false);
  assert.match(jobs.detail, /confirmed/);
});

test("F1: freshnessDays is the oldest material input, never negative", () => {
  const input = supplyBase();
  input.sourceStatus = statuses(input, (s) =>
    s === "tickets" ? { date: "2027-06-01" } : s === "orders" ? { date: "2026-11-16" } : current());
  const a = analyzeConstraintInput(input, AS_OF);
  assert.equal(a.evidence.freshnessDays, 30);
  assert.ok(!a.confidenceReasons.some((r) => /-\d+ days/.test(r)));
});

test("F2: insufficient evidence carries no dollar profit anywhere", () => {
  const input = supplyBase();
  input.orders = [];
  input.sourceStatus = statuses(input, (s) =>
    s === "orders" ? { status: "error", count: 0, date: "" } : current());
  input.options = { extraCapacityHours: 200, changeCost: 1000 };
  const a = analyzeConstraintInput(input, AS_OF);
  assert.equal(a.verdict, "insufficient");
  assert.equal(a.profitUnlocked.amount, null);
  assert.equal(a.profitUnlocked.contributionPerJob, null);
  assert.deepEqual(a.profitUnlocked.scenarios, []);
  assert.ok(!JSON.stringify(a.profitUnlocked).includes("$"), JSON.stringify(a.profitUnlocked));
  assert.ok(!a.dashboard.profitUnlocked.includes("$"));
  // Assistant handoff shape from the constraints page.
  const handoff = `- Profit scenario: ${a.profitUnlocked.detail}`;
  assert.ok(!handoff.includes("$"));
});

test("F2: supply model needs an explicit capacity change, then exposes assumptions", () => {
  const input = supplyBase();
  input.sourceStatus = statuses(input, current);
  const noHours = analyzeConstraintInput(input, AS_OF);
  assert.equal(noHours.profitUnlocked.amount, null);
  assert.equal(noHours.profitUnlocked.cappedBy, "explicit capacity change required");
  assert.match(noHours.profitUnlocked.detail, /enter the added or freed hours/i);
  assert.match(noHours.profitUnlocked.detail, /Demand ceiling/);
  assert.match(noHours.profitUnlocked.detail, /change cost/);

  const withHours = analyzeConstraintInput(
    { ...input, options: { extraCapacityHours: 40, changeCost: 500 } }, AS_OF);
  const sc = withHours.profitUnlocked.scenarios[0];
  assert.equal(sc.label, "Supply scenario: add or free capacity");
  assert.equal(sc.addedHours, 40);
  assert.equal(sc.contributionPerJob, 4000);
  assert.ok(sc.demandCeilingJobs > 0);
  assert.equal(sc.changeCost, 500);
  assert.equal(withHours.profitUnlocked.amount, sc.amount);
  assert.match(sc.detail, /modeled, not a forecast/);
  assert.match(sc.detail, /40 added or freed hours/);
  assert.ok(sc.assumptions.length > 0);
});

test("F2: mixed evidence gets labeled separate scenarios, no headline", () => {
  const input = {
    ...EMPTY_INPUT,
    deals: [{ stage: "New lead", value: 3000, next: "2026-12-05" }],
    quotes: [
      { status: "Accepted", total: 3000 },
      { status: "Accepted", total: 4000 },
    ],
    orders: [
      { status: "Awaiting parts", due: "2026-12-20", total: 3000, hours: 10 },
      { status: "Delivered", due: "2026-12-05", total: 4000 },
    ],
    invoices: [{ status: "Sent", due: "2026-12-03", owed: 3000 }],
    tickets: [{ status: "Resolved", priority: "Low", due: "2026-12-06" }],
    tasks: [{ status: "Done", due: "2026-12-05" }],
    capacity: [{ person: "Ada", bookedHours: 20, availableHours: 40 }],
    jobs: [{ revenue: 5000, cost: 3000, margin: 2000, hours: 10 }],
    options: { extraCapacityHours: 20, changeCost: 250 },
  };
  input.sourceStatus = statuses(input, current);
  const a = analyzeConstraintInput(input, AS_OF);
  assert.equal(a.verdict, "mixed", a.verdictReason);
  assert.equal(a.profitUnlocked.amount, null, "no single headline for mixed");
  assert.deepEqual(a.profitUnlocked.scenarios.map((s) => s.id), ["supply", "demand"]);
  for (const sc of a.profitUnlocked.scenarios) {
    assert.match(sc.detail, /scenario:.*\(modeled, not a forecast\)/);
    assert.match(sc.detail, /Demand ceiling/);
    assert.match(sc.detail, /change cost of \$250/);
    assert.ok(sc.contributionPerJob > 0);
    assert.ok(sc.assumptions.length > 0);
  }
  assert.equal(a.profitUnlocked.scenarios[0].addedHours, 20);
  assert.match(a.dashboard.profitUnlocked, /no single profit headline/);
});

test("F2: no causal marketing claim on either side", () => {
  const supply = supplyBase();
  supply.sourceStatus = statuses(supply, current);
  const a = analyzeConstraintInput(supply, AS_OF);
  assert.ok(!/doubl/i.test(a.verdictReason), a.verdictReason);
  const demand = analyzeConstraintInput({
    ...EMPTY_INPUT,
    deals: [{ stage: "New lead", value: 3000, next: "2026-12-20" }],
    quotes: [
      { status: "Accepted", total: 3000 }, { status: "Declined", total: 4000 },
      { status: "Declined", total: 5000 }, { status: "Declined", total: 6000 },
    ],
    orders: [{ status: "Delivered", due: "2026-12-05", total: 3000 }],
    invoices: [{ status: "Paid", due: "2026-12-08", owed: 0 }],
    tickets: [{ status: "Resolved", priority: "Low", due: "2026-12-06" }],
    tasks: [{ status: "Done", due: "2026-12-05" }],
  }, AS_OF);
  assert.equal(demand.verdict, "demand");
  assert.ok(!/doubl/i.test(demand.verdictReason), demand.verdictReason);
  assert.ok(!/would double|will double/i.test(demand.profitUnlocked.detail));
  const src = fs.readFileSync(path.join(root, "src/lib/constraints.ts"), "utf8");
  assert.ok(!src.includes("Doubling marketing would"), "causal claim removed from source");
});

// --- P1: invalid graphs and atomic starts -----------------------------------

const step = (id, title, extra = {}) => ({
  id, title, role: "Office", assigneeKind: "person", minutesPerRun: 30, verified: true, ...extra,
});
function chainGraph(steps) {
  const nodes = [{ id: "start", kind: "start", title: "Start" }];
  const edges = [];
  let prev = "start";
  steps.forEach((s, i) => {
    nodes.push({ id: "n" + i, kind: "task", title: s.title, stepId: s.id });
    edges.push({ id: "e" + i, from: prev, to: "n" + i });
    prev = "n" + i;
  });
  nodes.push({ id: "end", kind: "end", title: "End" });
  edges.push({ id: "e-end", from: prev, to: "end" });
  return { nodes, edges, steps };
}

test("P1: disconnected Start and End cannot publish", async () => {
  const graph = {
    nodes: [
      { id: "start", kind: "start", title: "Start" },
      { id: "end", kind: "end", title: "End" },
    ],
    edges: [], steps: [],
  };
  const errors = proc.validateGraph(graph);
  assert.ok(errors.some((e) => /Start is not connected/.test(e)), errors.join(" "));
  assert.ok(errors.some((e) => /End cannot be reached/.test(e)), errors.join(" "));
  await assert.rejects(
    proc.publishVersion({}, "Entity 1", "map-x", "current", graph, "Ada"),
    /Start is not connected/);
});

test("P1: reachable exit, branch targets, and every step reachable", () => {
  assert.deepEqual(proc.validateGraph(chainGraph([step("s1", "One")])), []);
  // Start straight to End is a valid empty process.
  assert.deepEqual(proc.validateGraph({
    nodes: [
      { id: "start", kind: "start", title: "Start" },
      { id: "end", kind: "end", title: "End" },
    ],
    edges: [{ id: "e", from: "start", to: "end" }], steps: [],
  }), []);
  const unreachable = chainGraph([step("s1", "One")]);
  unreachable.nodes.push({ id: "orphan", kind: "task", title: "Orphan", stepId: "s2" });
  unreachable.steps.push(step("s2", "Orphan"));
  unreachable.edges.push({ id: "e-orphan", from: "orphan", to: "end" });
  assert.ok(proc.validateGraph(unreachable).some((e) => /cannot be reached from Start/.test(e)));
  const badBranch = chainGraph([step("s1", "One")]);
  badBranch.edges.push({ id: "e-bad", from: "n0", to: "nowhere" });
  assert.ok(proc.validateGraph(badBranch).some((e) => /missing node/.test(e)));
  const oneBranch = {
    nodes: [
      { id: "start", kind: "start", title: "Start" },
      { id: "decide", kind: "gateway-if", title: "Decide" },
      { id: "end", kind: "end", title: "End" },
    ],
    edges: [
      { id: "e1", from: "start", to: "decide" },
      { id: "e2", from: "decide", to: "end" },
    ],
    steps: [],
  };
  assert.ok(proc.validateGraph(oneBranch).some((e) => /at least two branch/.test(e)));
  const noExit = chainGraph([step("s1", "One"), step("s2", "Two")]);
  noExit.edges = noExit.edges.filter((e) => e.to !== "end");
  noExit.edges.push({ id: "loop", from: "n1", to: "n0" });
  assert.ok(proc.validateGraph(noExit).some((e) => /no path to End|End cannot be reached/.test(e)));
  const unplaced = chainGraph([step("s1", "One")]);
  unplaced.steps.push(step("s9", "Never placed"));
  assert.ok(proc.validateGraph(unplaced).some((e) => /not placed on the canvas/.test(e)));
});

// Minimal in-memory DB with the SQL shapes startRun uses, plus an
// optional one-time event-insert failure to force the P1 fault.
function fakeDb({ failEventOnce = false } = {}) {
  const tables = { process_versions: [], process_runs: [], process_step_events: [] };
  let failEvent = failEventOnce;
  return {
    tables,
    prepare(sql) {
      const q = sql.replace(/\s+/g, " ").trim();
      return {
        async get(...args) { return (await this.all(...args))[0]; },
        async all(...args) {
          let m;
          if ((m = q.match(/SELECT COALESCE\(MAX\(version_no\),0\) AS v FROM (\w+)/))) {
            const rs = tables[m[1]].filter((r) => r.entity === args[0] && r.map_id === args[1] && r.phase === args[2]);
            return [{ v: rs.reduce((mx, r) => Math.max(mx, r.version_no), 0) }];
          }
          if ((m = q.match(/SELECT \* FROM (\w+) WHERE (.+)$/))) {
            const conds = m[2].split(" AND ").map((c) => c.split("=")[0].trim());
            return tables[m[1]].filter((r) => conds.every((c, i) => String(r[c]) === String(args[i])));
          }
          if ((m = q.match(/SELECT id FROM (\w+) WHERE (.+)$/))) {
            const conds = m[2].split(" AND ").map((c) => c.split("=")[0].trim());
            return tables[m[1]].filter((r) => conds.every((c, i) => String(r[c]) === String(args[i]))).map((r) => ({ id: r.id }));
          }
          throw new Error("fakeDb all: " + q);
        },
        async run(...args) {
          let m;
          if ((m = q.match(/INSERT INTO (\w+) \(([^)]+)\) VALUES/))) {
            if (m[1] === "process_step_events" && failEvent) {
              failEvent = false;
              throw new Error("forced initial event failure");
            }
            const cols = m[2].split(",").map((c) => c.trim());
            const row = {};
            cols.forEach((c, i) => { row[c] = args[i]; });
            tables[m[1]].push(row);
            return { changes: 1 };
          }
          if ((m = q.match(/UPDATE (\w+) SET (.+?) WHERE (.+)$/))) {
            const sets = m[2].split(",").map((c) => c.trim());
            const conds = m[3].split(" AND ").map((c) => c.trim());
            let ai = 0;
            const setVals = sets.map((c) => (c.split("=")[1].trim() === "?" ? args[ai++] : c.split("=")[1].trim().replace(/'/g, "")));
            const condVals = conds.map((c) => (c.split("=")[1].trim() === "?" ? args[ai++] : c.split("=")[1].trim().replace(/'/g, "")));
            let changes = 0;
            for (const r of tables[m[1]]) {
              if (conds.every((c, i) => String(r[c.split("=")[0].trim()]) === String(condVals[i]))) {
                sets.forEach((c, i) => { r[c.split("=")[0].trim()] = setVals[i]; });
                changes++;
              }
            }
            return { changes };
          }
          if ((m = q.match(/DELETE FROM (\w+) WHERE (\w+)=\?/))) {
            const before = tables[m[1]].length;
            tables[m[1]] = tables[m[1]].filter((r) => String(r[m[2]]) !== String(args[0]));
            return { changes: before - tables[m[1]].length };
          }
          throw new Error("fakeDb run: " + q);
        },
      };
    },
  };
}

test("P1: forced first-step failure leaves no run or event; retry makes one complete run", async () => {
  const db = fakeDb({ failEventOnce: true });
  const graph = chainGraph([step("s1", "Intake"), step("s2", "Deliver")]);
  const v = await proc.publishVersion(db, "Entity 1", "map-1", "current", graph, "Ada");
  await assert.rejects(
    proc.startRun(db, "Entity 1", { versionId: v.id, linkedTitle: "Job", idempotencyKey: "k1" }, "Ada"),
    /forced initial event failure/);
  assert.equal(db.tables.process_runs.length, 0, "no hollow run left behind");
  assert.equal(db.tables.process_step_events.length, 0, "no orphan event left behind");
  const retry = await proc.startRun(db, "Entity 1",
    { versionId: v.id, linkedTitle: "Job", idempotencyKey: "k1" }, "Ada");
  assert.equal(retry.created, true);
  assert.equal(retry.run.status, "running");
  assert.equal(retry.run.current_node_id, "n0");
  assert.equal(db.tables.process_runs.length, 1);
  assert.equal(db.tables.process_step_events.length, 1);
  assert.equal(db.tables.process_step_events[0].event_type, "queued");
  const again = await proc.startRun(db, "Entity 1",
    { versionId: v.id, linkedTitle: "Job", idempotencyKey: "k1" }, "Ada");
  assert.equal(again.created, false);
  assert.equal(again.run.id, retry.run.id);
  assert.equal(db.tables.process_runs.length, 1, "retry never duplicates");
  assert.equal(db.tables.process_step_events.length, 1);
});

test("P1: a legacy hollow run is completed on retry, not handed back empty", async () => {
  const db = fakeDb();
  const graph = chainGraph([step("s1", "Intake")]);
  const v = await proc.publishVersion(db, "Entity 1", "map-1", "current", graph, "Ada");
  db.tables.process_runs.push({
    id: "run-hollow", entity: "Entity 1", version_id: v.id, map_id: "map-1",
    linked_db_key: "", linked_record_id: "", linked_title: "Job", status: "running",
    current_node_id: "", idempotency_key: "k-hollow", started_by: "Ada",
    started_at: "2026-12-16T09:00:00Z", completed_at: "",
  });
  const { run, created } = await proc.startRun(db, "Entity 1",
    { versionId: v.id, idempotencyKey: "k-hollow" }, "Ada");
  assert.equal(created, false);
  assert.equal(run.id, "run-hollow");
  assert.equal(run.current_node_id, "n0");
  assert.equal(db.tables.process_step_events.length, 1);
});

test("P1: starting a legacy invalid published design writes nothing", async () => {
  const db = fakeDb();
  db.tables.process_versions.push({
    id: "pv-bad", entity: "Entity 1", map_id: "map-1", phase: "current", version_no: 1,
    graph_json: JSON.stringify({
      nodes: [
        { id: "start", kind: "start", title: "Start" },
        { id: "end", kind: "end", title: "End" },
      ],
      edges: [], steps: [],
    }),
    graph_hash: "x", published_by: "Ada", published_at: "",
  });
  await assert.rejects(
    proc.startRun(db, "Entity 1", { versionId: "pv-bad", idempotencyKey: "k-bad" }, "Ada"),
    /cannot run/);
  assert.equal(db.tables.process_runs.length, 0);
  assert.equal(db.tables.process_step_events.length, 0);
});

// --- P2: shared-person capacity ----------------------------------------------

test("P2: two mandatory 30-minute steps for Sam carry 160 runs, not 320", () => {
  const graph = chainGraph([
    step("s1", "First", { assigneeName: "Sam" }),
    step("s2", "Second", { assigneeName: "Sam" }),
  ]);
  const summary = proc.summarizeDesign("current", graph);
  assert.equal(summary.capacityRunsPerMonth, 160);
  assert.equal(summary.bottleneckResource, "Sam");
  assert.match(summary.capacityBasis, /Sam 60 min\/run/);
  assert.match(summary.capacityBasis, /not measured throughput/);
  // Steps-only graph (no canvas) is one mandatory sequence.
  assert.equal(proc.designCapacity({ nodes: [], edges: [], steps: graph.steps }).capacityRunsPerMonth, 160);
});

test("P2: two independent people as a pipeline carry 320 at steady state", () => {
  const graph = chainGraph([
    step("s1", "First", { assigneeName: "Sam" }),
    step("s2", "Second", { assigneeName: "Alex" }),
  ]);
  assert.equal(proc.summarizeDesign("current", graph).capacityRunsPerMonth, 320);
});

test("P2: mutually exclusive branches do not sum, unused alternatives do not inflate", () => {
  const branch = (shareA, shareB, minsB) => ({
    nodes: [
      { id: "start", kind: "start", title: "Start" },
      { id: "decide", kind: "gateway-if", title: "Decide" },
      { id: "na", kind: "task", title: "Path A", stepId: "sa" },
      { id: "nb", kind: "task", title: "Path B", stepId: "sb" },
      { id: "merge", kind: "gateway-merge", title: "Merge" },
      { id: "end", kind: "end", title: "End" },
    ],
    edges: [
      { id: "e1", from: "start", to: "decide" },
      { id: "e2", from: "decide", to: "na", share: shareA },
      { id: "e3", from: "decide", to: "nb", share: shareB },
      { id: "e4", from: "na", to: "merge" },
      { id: "e5", from: "nb", to: "merge" },
      { id: "e6", from: "merge", to: "end" },
    ],
    steps: [
      step("sa", "Path A", { assigneeName: "Sam", minutesPerRun: 30 }),
      step("sb", "Path B", { assigneeName: "Sam", minutesPerRun: minsB }),
    ],
  });
  // Either path takes Sam 30 minutes: 320 runs, not 160.
  assert.equal(proc.designCapacity(branch(50, 50, 30)).capacityRunsPerMonth, 320);
  // A zero-share 600-minute alternative is never taken.
  assert.equal(proc.designCapacity(branch(100, 0, 600)).capacityRunsPerMonth, 320);
  // Shares weight the expectation: 75% at 30 + 25% at 90 = 45 min/run.
  assert.equal(proc.designCapacity(branch(75, 25, 90)).capacityRunsPerMonth, 213);
});

// --- P3: collapsed channel action, readable canvas ---------------------------

test("P3: channel invite is a collapsed toolbar action, canvas opens readable", () => {
  const js = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");
  // Collapsed by default, expands on the toolbar button.
  assert.ok(js.includes('"Add team channel"'), "unlinked channel is one small action");
  assert.ok(js.includes('aria-expanded="false"'), "toggle starts collapsed");
  assert.ok(js.includes("panel.hidden = true"), "panel starts hidden");
  assert.ok(js.includes('toolbar.appendChild(strip)'), "action lives in the toolbar");
  assert.ok(!js.includes("host.insertBefore(strip, host.firstChild);\n        fillRecordChannel(strip"),
    "old top-of-page panel is gone");
  assert.ok(css.includes(".ch-record-panel[hidden]"), "hidden panel stays hidden");
  // Readable default: 100% zoom, Fit is the secondary command.
  assert.ok(js.includes("function mapReadableDefault()"), "readable default exists");
  assert.ok(js.includes("MB.zoom = 1;"), "opens at 100 percent");
  assert.ok(js.includes("if (!MB.fitDone) { MB.fitDone = true; mapReadableDefault(); }"),
    "open uses the readable default, not fit");
  assert.ok(js.includes("Fit whole canvas"), "Fit remains as a secondary command");
  // Builder node labels are separated, not joined. The workflow
  // page is the builder, so there is no preview strip label.
  assert.ok(js.includes('class="map-node-title"'), "step title is its own element");
  assert.ok(!js.includes("wf-canvas-kind"), "joined kind label removed");
  // Capacity mirror in the canvas summary.
  assert.ok(js.includes("function mapDesignCapacity(graph)"), "canvas capacity aggregates by person");
  assert.ok(js.includes("160 hours per person per month"), "basis is stated on screen");
});

test("P3/F1/F2: constraints page exposes freshness, scenario inputs, scenarios", () => {
  const page = fs.readFileSync(path.join(root, "src/app/constraints/page.tsx"), "utf8");
  assert.ok(page.includes("Source status and freshness"));
  assert.ok(page.includes("Added or freed hours (supply scenario)"));
  assert.ok(page.includes("extraCapacityHours"));
  assert.ok(page.includes("scenarios"), "mixed scenarios render");
  assert.ok(page.includes("confirmed") || page.includes("Confirmed") || page.includes("empty, which is different from missing"));
});
