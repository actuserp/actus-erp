// Codex review batch 2 (Dec 14, 2026): regression tests for the
// verified findings. Constraints conversion/demand cap/stage
// rename scope, run panel rebinding, approved skill snapshot,
// published version phase, SOP ack version, and decision routing.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const constraints = await import("../src/lib/constraints.ts");
const proc = await import("../src/lib/process-execution.ts");
const { analyzeConstraintInput, EMPTY_INPUT } = constraints;
const AS_OF = "2026-12-14";

// --- Constraints -------------------------------------------------------------

test("completed quotes count as decided and accepted", () => {
  const quotes = [
    { status: "Completed", total: 5000, date: "2026-12-01", service: "Install" },
    { status: "Invoiced", total: 5000, date: "2026-11-20", service: "Install" },
    { status: "Declined", total: 5000, date: "2026-11-10", service: "Install" },
    { status: "Completed", total: 5000, date: "2026-08-15", service: "Install" },
    { status: "Declined", total: 5000, date: "2026-08-01", service: "Install" },
    { status: "Declined", total: 5000, date: "2026-07-20", service: "Install" },
  ];
  const a = analyzeConstraintInput({ ...EMPTY_INPUT, quotes, options: { windowDays: 90 } }, AS_OF);
  assert.equal(a.conversion.decided, 3, "completed and invoiced quotes are decided");
  assert.equal(a.conversion.accepted, 2);
  assert.equal(a.conversion.baselineDecided, 3);
  assert.equal(a.conversion.baselineRate, 1 / 3);
});

test("backlog orders are not double counted in the demand cap", () => {
  const a = analyzeConstraintInput(
    {
      ...EMPTY_INPUT,
      deals: [{ stage: "Qualified", value: 10000, next: "2026-12-20" }],
      orders: [
        // Overdue AND committed: one backlog job, not two.
        { status: "In production", due: "2026-12-01", total: 10000, hours: 20 },
        // Overdue and open: a second backlog job.
        { status: "New", due: "2026-12-01", total: 10000 },
        { status: "Delivered", due: "2026-12-01", total: 10000 },
      ],
      invoices: [{ status: "Sent", due: "2026-12-01", owed: 6000 }],
      tickets: [{ status: "Open", priority: "High", due: "2026-12-01" }],
      capacity: [{ person: "Ada", bookedHours: 40, availableHours: 40 }],
      jobs: [{ revenue: 10000, cost: 6000, margin: 4000, hours: 20 }],
      options: { extraCapacityHours: 200 },
    },
    AS_OF
  );
  assert.equal(a.verdict, "supply");
  // Demand cap: 0.5 expected wins + 2 backlog jobs = 2.5 jobs.
  // Double counting the overdue committed order would give 3.5.
  assert.equal(a.profitUnlocked.incrementalJobs, 2.5);
  assert.equal(a.profitUnlocked.amount, 10000);
});

// Fake DB for stage meanings + the process runner SQL shapes.
function fakeDb() {
  const tables = {};
  const rows = (t) => (tables[t] ??= []);
  return {
    tables,
    exec: async () => {},
    prepare(sql) {
      const q = sql.replace(/\s+/g, " ").trim();
      return {
        async get(...args) { return (await this.all(...args))[0]; },
        async all(...args) {
          let m;
          if ((m = q.match(/SELECT COALESCE\(MAX\(version_no\),0\) AS v FROM (\w+) WHERE entity=\? AND (?:map_id|skill_id)=\?(?: AND phase=\?)?/))) {
            const rs = rows(m[1]).filter((r) => r.entity === args[0] && (r.map_id === args[1] || r.skill_id === args[1]) && (args[2] === undefined || r.phase === args[2]));
            return [{ v: rs.reduce((mx, r) => Math.max(mx, r.version_no), 0) }];
          }
          if (q.includes("FROM constraint_stage_meanings WHERE entity")) {
            return rows("constraint_stage_meanings").filter((r) => r.entity === args[0]);
          }
          if (q.includes("FROM constraint_stage_meanings WHERE source")) {
            return rows("constraint_stage_meanings").filter((r) => r.source === args[0] && r.stage_key === args[1]);
          }
          if ((m = q.match(/SELECT sop_version FROM process_sop_acks WHERE (.+)$/))) {
            const conds = m[1].split(" AND ").map((c) => c.split("=")[0].trim());
            return rows("process_sop_acks").filter((r) => conds.every((c, i) => String(r[c]) === String(args[i])));
          }
          if ((m = q.match(/SELECT node_id,step_id,event_type,actor,queue,assigned_role,note,created_at FROM process_step_events WHERE run_id=\?/))) {
            return rows("process_step_events").filter((r) => r.run_id === args[0])
              .sort((a, b) => a.created_at.localeCompare(b.created_at));
          }
          if ((m = q.match(/SELECT (?:\*|id) FROM (\w+) WHERE (.+?)( ORDER BY .*)?$/))) {
            const conds = m[2].split(" AND ").map((c) => c.split("=")[0].trim());
            return rows(m[1]).filter((r) => conds.every((c, i) => String(r[c]) === String(args[i])));
          }
          throw new Error("fakeDb all: " + q);
        },
        async run(...args) {
          let m;
          if ((m = q.match(/INSERT INTO (\w+) \(([^)]+)\) VALUES/))) {
            const cols = m[2].split(",").map((c) => c.trim());
            const row = {};
            cols.forEach((c, i) => { row[c] = args[i]; });
            const pk = {
              process_design_choices: ["entity", "map_id"],
              process_sop_acks: ["entity", "sop_id", "sop_version", "person"],
              constraint_stage_meanings: ["entity", "source", "stage_key"],
            }[m[1]];
            if (pk && q.includes("ON CONFLICT")) {
              const ix = rows(m[1]).findIndex((r) => pk.every((k) => String(r[k]) === String(row[k])));
              if (ix >= 0) { rows(m[1])[ix] = { ...rows(m[1])[ix], ...row }; return { changes: 1 }; }
            }
            rows(m[1]).push(row);
            return { changes: 1 };
          }
          if ((m = q.match(/DELETE FROM (\w+) WHERE (.+)$/))) {
            const conds = m[2].split(" AND ").map((c) => c.split("=")[0].trim());
            const before = rows(m[1]).length;
            tables[m[1]] = rows(m[1]).filter((r) => !conds.every((c, i) => String(r[c]) === String(args[i])));
            return { changes: before - tables[m[1]].length };
          }
          if ((m = q.match(/UPDATE (\w+) SET (.+?) WHERE (.+)$/))) {
            const sets = m[2].split(",").map((c) => c.trim());
            const conds = m[3].split(" AND ").map((c) => c.trim());
            let ai = 0;
            const setVals = sets.map((c) => (c.split("=")[1].trim() === "?" ? args[ai++] : c.split("=")[1].trim().replace(/'/g, "")));
            const condVals = conds.map((c) => (c.split("=")[1].trim() === "?" ? args[ai++] : c.split("=")[1].trim().replace(/'/g, "")));
            let changes = 0;
            for (const r of rows(m[1])) {
              if (conds.every((c, i) => String(r[c.split("=")[0].trim()]) === String(condVals[i]))) {
                sets.forEach((c, i) => { r[c.split("=")[0].trim()] = setVals[i]; });
                changes++;
              }
            }
            return { changes };
          }
          throw new Error("fakeDb run: " + q);
        },
      };
    },
  };
}

test("stage renames: several at once, swaps keep meanings, scope is the stage column", async () => {
  const db = fakeDb();
  await constraints.setStageMeaning(db, "Entity 1", "deals", "Site visit booked", "open", "Owner");
  await constraints.setStageMeaning(db, "Entity 1", "deals", "Walkthrough booked", "committed", "Owner");
  await constraints.setStageMeaning(db, "Entity 2", "deals", "Site visit booked", "cancelled", "Owner");
  // Swap in one edit plus a second business on one side.
  const moved = await constraints.carryStageMeaningRenames(db, "crm:deals", [
    { oldLabel: "Site visit booked", newLabel: "Walkthrough booked" },
    { oldLabel: "Walkthrough booked", newLabel: "Site visit booked" },
  ]);
  assert.equal(moved, 3);
  const e1 = await constraints.listStageMeanings(db, "Entity 1");
  assert.deepEqual(e1.sort((a, b) => a.stage.localeCompare(b.stage)), [
    { source: "deals", stage: "Site visit booked", meaning: "committed" },
    { source: "deals", stage: "Walkthrough booked", meaning: "open" },
  ]);
  assert.deepEqual(await constraints.listStageMeanings(db, "Entity 2"), [
    { source: "deals", stage: "Walkthrough booked", meaning: "cancelled" },
  ]);
  // A database that is not a constraint source carries nothing.
  assert.equal(await constraints.carryStageMeaningRenames(db, "crm:contacts", [
    { oldLabel: "Walkthrough booked", newLabel: "Other" },
  ]), 0);
  // The column route only carries mappings for the Stage/Status
  // column, and the client sends explicit renames (zero-row stages).
  const route = fs.readFileSync(path.join(root, "src/app/api/columns/update/route.ts"), "utf8");
  assert.ok(route.includes('colLabel === "Stage" || colLabel === "Status"'));
  assert.ok(route.includes("optionRenames"));
  const js = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  assert.ok(js.includes("patch.optionRenames = optionRenames"));
});

// --- Process execution ---------------------------------------------------------

const graph = {
  nodes: [
    { id: "n-start", kind: "start", title: "Start" },
    { id: "n-intake", kind: "task", title: "Intake", stepId: "s-intake" },
    { id: "n-decide", kind: "gateway-if", title: "Decision" },
    { id: "n-quote", kind: "task", title: "Quote", stepId: "s-quote" },
    { id: "n-visit", kind: "task", title: "Visit", stepId: "s-visit" },
    { id: "n-end", kind: "end", title: "End" },
  ],
  edges: [
    { id: "e1", from: "n-start", to: "n-intake" },
    { id: "e2", from: "n-intake", to: "n-decide" },
    { id: "e3", from: "n-decide", to: "n-quote", label: "Standard" },
    { id: "e4", from: "n-decide", to: "n-visit", label: "Visit first" },
    { id: "e5", from: "n-quote", to: "n-end" },
    { id: "e6", from: "n-visit", to: "n-end" },
  ],
  steps: [
    { id: "s-intake", title: "Intake", sopId: "sop-intake", sopVersion: "v3" },
    { id: "s-quote", title: "Quote", skillId: "sk-quote" },
    { id: "s-visit", title: "Visit" },
  ],
};

test("published version must match the phase the run starts from", async () => {
  const db = fakeDb();
  const current = await proc.publishVersion(db, "Entity 1", "map-1", "current", graph, "Ada");
  const future = await proc.publishVersion(db, "Entity 1", "map-1", "afterA", graph, "Ada");
  await assert.rejects(
    proc.startRun(db, "Entity 1",
      { versionId: future.id, phase: "current", linkedTitle: "Job", idempotencyKey: "r-phase" }, "Ada"),
    /not current/);
  const ok = await proc.startRun(db, "Entity 1",
    { versionId: current.id, phase: "current", linkedTitle: "Job", idempotencyKey: "r-phase-2" }, "Ada");
  assert.equal(ok.created, true);
  // Panel picks the latest version of the phase on screen and
  // sends that phase with the start request.
  const js = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  assert.ok(js.includes("v.phase === MB.phase"), "latest version filtered by phase");
  assert.ok(js.includes('action: "start-run", versionId: MB.latestVersionId, phase: MB.phase'));
});

test("SOP acknowledgment is checked against the exact version", async () => {
  const db = fakeDb();
  const v = await proc.publishVersion(db, "Entity 1", "map-1", "current", graph, "Ada");
  const { run } = await proc.startRun(db, "Entity 1",
    { versionId: v.id, linkedTitle: "Job", idempotencyKey: "r-sop" }, "Ada");
  // Old version only: still blocked.
  await proc.ackSop(db, "Entity 1", "sop-intake", "v2", "Ada");
  await assert.rejects(
    proc.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "k1" }, "Ada"),
    /Acknowledge SOP sop-intake version v3/);
  // Current version acked as well: the v2 row must not shadow it.
  await proc.ackSop(db, "Entity 1", "sop-intake", "v3", "Ada");
  const started = await proc.transitionRun(db, "Entity 1", run.id,
    { action: "start-step", idempotencyKey: "k1" }, "Ada");
  assert.equal(started.run.status, "running");
  await assert.rejects(proc.ackSop(db, "Entity 1", "sop-intake", "", "Ada"), /exact version/);
});

test("completing never implicitly chooses a decision branch", async () => {
  const db = fakeDb();
  const v = await proc.publishVersion(db, "Entity 1", "map-1", "current", graph, "Ada");
  const { run } = await proc.startRun(db, "Entity 1",
    { versionId: v.id, linkedTitle: "Job", idempotencyKey: "r-decide" }, "Ada");
  await proc.ackSop(db, "Entity 1", "sop-intake", "v3", "Ada");
  await proc.transitionRun(db, "Entity 1", run.id,
    { action: "start-step", idempotencyKey: "k-start" }, "Ada");
  const atDecision = await proc.transitionRun(db, "Entity 1", run.id,
    { action: "complete-step", idempotencyKey: "k-complete" }, "Ada");
  assert.equal(atDecision.run.status, "waiting-decision");
  await assert.rejects(
    proc.transitionRun(db, "Entity 1", run.id, { action: "complete-step", idempotencyKey: "k-sneak" }, "Ada"),
    /Pick one of its branches/);
  const still = await proc.getRun(db, "Entity 1", run.id);
  assert.equal(still.run.current_node_id, "n-decide", "run did not move into the first branch");
  const routed = await proc.transitionRun(db, "Entity 1", run.id,
    { action: "choose-branch", edgeId: "e4", idempotencyKey: "k-branch" }, "Ada");
  assert.equal(routed.run.current_node_id, "n-visit");

  // A task with several outgoing connections needs an explicit edge.
  const branching = {
    nodes: [
      { id: "n-start", kind: "start", title: "Start" },
      { id: "n-a", kind: "task", title: "A", stepId: "s-a" },
      { id: "n-b", kind: "task", title: "B", stepId: "s-b" },
      { id: "n-c", kind: "task", title: "C", stepId: "s-c" },
      { id: "n-end", kind: "end", title: "End" },
    ],
    edges: [
      { id: "e1", from: "n-start", to: "n-a" },
      { id: "e2", from: "n-a", to: "n-b", label: "To B" },
      { id: "e3", from: "n-a", to: "n-c", label: "To C" },
      { id: "e4", from: "n-b", to: "n-end" },
      { id: "e5", from: "n-c", to: "n-end" },
    ],
    steps: [{ id: "s-a", title: "A" }, { id: "s-b", title: "B" }, { id: "s-c", title: "C" }],
  };
  const v2 = await proc.publishVersion(db, "Entity 1", "map-2", "current", branching, "Ada");
  const second = await proc.startRun(db, "Entity 1",
    { versionId: v2.id, linkedTitle: "Job 2", idempotencyKey: "r-branch-task" }, "Ada");
  await proc.transitionRun(db, "Entity 1", second.run.id,
    { action: "start-step", idempotencyKey: "k-start-2" }, "Ada");
  await assert.rejects(
    proc.transitionRun(db, "Entity 1", second.run.id, { action: "complete-step", idempotencyKey: "k2" }, "Ada"),
    /branches\. Pick which connection/);
  const moved = await proc.transitionRun(db, "Entity 1", second.run.id,
    { action: "complete-step", edgeId: "e3", idempotencyKey: "k2" }, "Ada");
  assert.equal(moved.run.current_node_id, "n-c");
});

test("the approved skill snapshot is what executes", async () => {
  const db = fakeDb();
  await proc.publishSkillVersion(db, "Entity 1", "sk-quote",
    { name: "Quote", instructions: "APPROVED instructions.", contextNotes: "Approved context." },
    [{ input: "Kitchen", expected: "Line items" }], true, "Ada");
  // Skill edited and a newer version published, then rolled back.
  await proc.publishSkillVersion(db, "Entity 1", "sk-quote",
    { name: "Quote", instructions: "UNAPPROVED edit.", contextNotes: "Edited context." },
    [], true, "Ada");
  await proc.approveSkillVersion(db, "Entity 1", "sk-quote", 1);
  const versions = await proc.listSkillVersions(db, "Entity 1", "sk-quote");
  const prompt = proc.approvedSkillPrompt(versions);
  assert.equal(prompt.versionNo, 1);
  assert.match(prompt.system, /APPROVED instructions\./);
  assert.match(prompt.system, /Approved context\./);
  assert.match(prompt.system, /Kitchen/);
  assert.doesNotMatch(prompt.system, /UNAPPROVED/);
  assert.equal(proc.approvedSkillPrompt([]), null);
  // The route prompts with the approved snapshot and records its
  // version; the live skill is only the no-approved-version draft.
  const route = fs.readFileSync(path.join(root, "src/app/api/process-runs/route.ts"), "utf8");
  assert.ok(route.includes("approved ? approved.system"));
  assert.ok(route.includes("skillVersion: approved ? approved.versionNo : 0"));
});

test("run panel controls bind once across refreshes", () => {
  const js = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  const start = js.indexOf("function bindMapRunPanel()");
  const end = js.indexOf("function renderMapBuilder()", start);
  const panel = js.slice(start, end);
  assert.ok(panel.includes("el.dataset.runBound"), "bind guard present");
  // The only addEventListener in the panel is inside bindOnce:
  // every control goes through the guard, so a refresh that keeps
  // Choose/Publish/Start in the DOM cannot stack handlers on them.
  assert.equal((panel.match(/addEventListener/g) || []).length, 1);
  assert.ok((panel.match(/bindOnce\(/g) || []).length >= 7);
  // Decision runs offer branch buttons, not Complete.
  assert.ok(js.includes('data-run-act="choose-branch"'));
  assert.ok(js.includes("Complete via "));
});
