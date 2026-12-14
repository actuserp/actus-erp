// Batch C executable workflows + AI step tests (Dec 14, 2026,
// IDs 13-20, 32, 33, 36, 38). Pure design comparison, step-event
// timing, escalation, SOP, proposal metrics, and rule preview,
// plus the full runner over an in-memory fixture database and,
// when live Postgres is reachable, the real migration.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const lib = await import("../src/lib/process-execution.ts");
const auto = await import("../src/lib/automation.ts");

const graph = {
  nodes: [
    { id: "n-start", kind: "start", title: "Start", x: 60, y: 300 },
    { id: "n-intake", kind: "task", title: "Intake call", x: 300, y: 300, stepId: "s-intake" },
    { id: "n-decide", kind: "gateway-if", title: "Decision: only one path is taken", x: 540, y: 300 },
    { id: "n-quote", kind: "task", title: "Draft quote with AI", x: 780, y: 180, stepId: "s-quote" },
    { id: "n-visit", kind: "task", title: "Site visit", x: 780, y: 420, stepId: "s-visit" },
    { id: "n-merge", kind: "gateway-merge", title: "Merge", x: 1020, y: 300 },
    { id: "n-end", kind: "end", title: "End", x: 1260, y: 300 },
  ],
  edges: [
    { id: "e1", from: "n-start", to: "n-intake" },
    { id: "e2", from: "n-intake", to: "n-decide" },
    { id: "e3", from: "n-decide", to: "n-quote", label: "Standard job", share: 70 },
    { id: "e4", from: "n-decide", to: "n-visit", label: "Needs a visit", share: 30 },
    { id: "e5", from: "n-quote", to: "n-merge" },
    { id: "e6", from: "n-visit", to: "n-merge" },
    { id: "e7", from: "n-merge", to: "n-end" },
  ],
  steps: [
    { id: "s-intake", title: "Intake call", role: "Office", assigneeKind: "person", executionMode: "human", queue: "Office queue", backupRole: "Owner", responseMinutes: 60, minutesPerRun: 30, reworkMinutesPerRun: 6, waitMinutesPerRun: 240, hourlyRate: 45, timesPerMonth: 20, sopId: "sop-intake", sopVersion: "v3", verified: true },
    { id: "s-quote", title: "Draft quote with AI", role: "Estimator", assigneeKind: "ai", executionMode: "ai-assisted", minutesPerRun: 10, reworkMinutesPerRun: 0, waitMinutesPerRun: 30, hourlyRate: 60, timesPerMonth: 20, aiInputTokens: 8000, aiOutputTokens: 2000, skillId: "sk-quote", verified: true },
    { id: "s-visit", title: "Site visit", role: "Field lead", assigneeKind: "person", minutesPerRun: 90, reworkMinutesPerRun: 0, waitMinutesPerRun: 2880, hourlyRate: 55, timesPerMonth: 6, verified: false },
  ],
};

// Minimal in-memory DB for the runner SQL shapes.
function fakeDb() {
  const tables = {};
  const rows = (t) => (tables[t] ??= []);
  return {
    tables,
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
          if ((m = q.match(/SELECT \* FROM (\w+) WHERE (.+?)( ORDER BY .*)?$/))) {
            const conds = m[2].split(" AND ").map((c) => c.split("=")[0].trim());
            return rows(m[1]).filter((r) => conds.every((c, i) => String(r[c]) === String(args[i])));
          }
          if ((m = q.match(/SELECT id FROM (\w+) WHERE (.+)$/))) {
            const conds = m[2].split(" AND ").map((c) => c.split("=")[0].trim());
            return rows(m[1]).filter((r) => conds.every((c, i) => String(r[c]) === String(args[i]))).map((r) => ({ id: r.id }));
          }
          if ((m = q.match(/SELECT sop_version FROM process_sop_acks WHERE entity=\? AND sop_id=\? AND sop_version=\? AND person=\?/))) {
            return rows("process_sop_acks").filter((r) => r.entity === args[0] && r.sop_id === args[1] && r.sop_version === args[2] && r.person === args[3]);
          }
          if ((m = q.match(/SELECT node_id,step_id,event_type,actor,queue,assigned_role,note,created_at FROM process_step_events WHERE run_id=\?/))) {
            return rows("process_step_events").filter((r) => r.run_id === args[0])
              .sort((a, b) => a.created_at.localeCompare(b.created_at));
          }
          if ((m = q.match(/SELECT id,phase,version_no,graph_hash,published_by,published_at FROM process_versions WHERE entity=\? AND map_id=\?/))) {
            return rows("process_versions").filter((r) => r.entity === args[0] && r.map_id === args[1]);
          }
          throw new Error("fakeDb all: " + q);
        },
        async run(...args) {
          let m;
          if ((m = q.match(/INSERT INTO (\w+) \(([^)]+)\) VALUES/))) {
            const cols = m[2].split(",").map((c) => c.trim());
            const row = {};
            cols.forEach((c, i) => { row[c] = args[i]; });
            const pk = { process_design_choices: ["entity", "map_id"], process_sop_acks: ["entity", "sop_id", "sop_version", "person"] }[m[1]];
            if (pk && q.includes("ON CONFLICT")) {
              const ix = rows(m[1]).findIndex((r) => pk.every((k) => String(r[k]) === String(row[k])));
              if (ix >= 0) { rows(m[1])[ix] = row; return { changes: 1 }; }
            }
            rows(m[1]).push(row);
            return { changes: 1 };
          }
          if ((m = q.match(/UPDATE (\w+) SET (.+?) WHERE (.+)$/))) {
            const sets = m[2].split(",").map((c) => c.trim());
            const conds = m[3].split(" AND ").map((c) => c.trim());
            let ai = 0; const setVals = sets.map((c) => c.includes("=") && c.split("=")[1].trim() === "?" ? args[ai++] : c.split("=")[1].trim().replace(/'/g, ""));
            const condVals = conds.map((c) => c.split("=")[1].trim() === "?" ? args[ai++] : c.split("=")[1].trim().replace(/'/g, ""));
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

test("ID 13/14: compare Current and Future A/B/C on labor, cost, wait, capacity", () => {
  const future = { ...graph, steps: graph.steps.map((s) => ({ ...s, verified: true, waitMinutesPerRun: 60 })) };
  const cmp = lib.compareDesigns({ current: graph, afterA: future, afterB: null, afterC: null });
  assert.equal(cmp.length, 4);
  assert.equal(cmp[0].label, "Current");
  assert.ok(cmp[0].laborHoursPerMonth > 0 && cmp[0].costPerMonth > 0);
  assert.equal(cmp[0].waitMinutesPerRun, 3150);
  assert.equal(cmp[0].estimates, 1, "unverified step is an estimate");
  assert.equal(cmp[0].verified, false);
  assert.equal(cmp[1].verified, true);
  assert.ok(cmp[1].waitMinutesPerRun < cmp[0].waitMinutesPerRun);
  assert.ok(cmp[0].capacityRunsPerMonth > 0);
  assert.equal(cmp[2].steps, 0);
});

test("BPIC colors and kind costs: person purple, tool orange, AI red", () => {
  assert.equal(lib.STEP_KIND_COLORS.person, "#7c6bd9");
  assert.equal(lib.STEP_KIND_COLORS.tool, "#dd7f2e");
  assert.equal(lib.STEP_KIND_COLORS.ai, "#c73e2c");
  assert.equal(lib.stepMonthlyCost({ id: "t", title: "CRM", assigneeKind: "tool", toolCostPerMonth: 120 }), 120);
  const ai = lib.stepMonthlyCost(graph.steps[1]);
  assert.ok(ai > 0 && ai < 300, "AI tokens plus reviewer time: " + ai);
});

test("ID 20: waiting, handling, and rework separate in the timeline", () => {
  const t = lib.summarizeEvents([
    { nodeId: "n1", stepId: "s1", eventType: "queued", actor: "", createdAt: "2026-12-14T09:00:00Z" },
    { nodeId: "n1", stepId: "s1", eventType: "started", actor: "Ada", createdAt: "2026-12-14T10:00:00Z" },
    { nodeId: "n1", stepId: "s1", eventType: "completed", actor: "Ada", createdAt: "2026-12-14T10:30:00Z" },
    { nodeId: "n1", stepId: "s1", eventType: "reopened", actor: "Bo", createdAt: "2026-12-14T11:00:00Z" },
    { nodeId: "n1", stepId: "s1", eventType: "started", actor: "Ada", createdAt: "2026-12-14T11:15:00Z" },
    { nodeId: "n1", stepId: "s1", eventType: "completed", actor: "Ada", createdAt: "2026-12-14T11:45:00Z" },
  ])[0];
  assert.equal(t.waitingMinutes, 75);
  assert.equal(t.handlingMinutes, 60);
  assert.equal(t.reworkCount, 1);
});

test("ID 15/18: escalation to backup and SOP re-acknowledgment", () => {
  assert.equal(lib.escalationDue(graph.steps[0], "2026-12-14T09:00:00Z", "2026-12-14T10:01:00Z"), true);
  assert.equal(lib.escalationDue(graph.steps[0], "2026-12-14T09:00:00Z", "2026-12-14T09:30:00Z"), false);
  assert.equal(lib.sopAckNeeded(graph.steps[0], "v2"), true);
  assert.equal(lib.sopAckNeeded(graph.steps[0], "v3"), false);
});

test("ID 19/16: publish, run for a job, route a decision, resume, idempotent twice", async () => {
  const db = fakeDb();
  const v1 = await lib.publishVersion(db, "Entity 1", "map-1", "afterA", graph, "Ada");
  assert.equal(v1.versionNo, 1);
  // Editing the drawing after publish never touches the version.
  const edited = { ...graph, steps: graph.steps.map((s) => ({ ...s, minutesPerRun: (s.minutesPerRun || 0) + 5 })) };
  const v2 = await lib.publishVersion(db, "Entity 1", "map-1", "afterA", edited, "Ada");
  assert.equal(v2.versionNo, 2);
  assert.notEqual(v1.graphHash, v2.graphHash);
  await lib.recordDesignChoice(db, "Entity 1", "map-1", "afterA", "Ada", "Client chose A");
  assert.equal((await lib.getDesignChoice(db, "Entity 1", "map-1")).chosen_phase, "afterA");

  const first = await lib.startRun(db, "Entity 1",
    { versionId: v1.id, linkedDbKey: "projects:jobs", linkedRecordId: "job-9", linkedTitle: "Kitchen remodel", idempotencyKey: "run-key-1" },
    "Ada", "2026-12-14T09:00:00Z");
  assert.equal(first.created, true);
  assert.equal(first.run.current_node_id, "n-intake");
  const again = await lib.startRun(db, "Entity 1",
    { versionId: v1.id, linkedTitle: "Kitchen remodel", idempotencyKey: "run-key-1" }, "Ada");
  assert.equal(again.created, false);
  assert.equal(again.run.id, first.run.id, "twice-run returns the same run");
  // A second job on the same map keeps its own history.
  const second = await lib.startRun(db, "Entity 1",
    { versionId: v1.id, linkedTitle: "Bath remodel", idempotencyKey: "run-key-2" }, "Ada");
  assert.notEqual(second.run.id, first.run.id);

  const runId = first.run.id;
  // SOP gate: v3 not acknowledged yet.
  await assert.rejects(
    lib.transitionRun(db, "Entity 1", runId, { action: "start-step", idempotencyKey: "k-start" }, "Ada"),
    /Acknowledge SOP/);
  await lib.ackSop(db, "Entity 1", "sop-intake", "v3", "Ada");
  await lib.transitionRun(db, "Entity 1", runId, { action: "start-step", idempotencyKey: "k-start" }, "Ada", "2026-12-14T09:30:00Z");
  const dup = await lib.transitionRun(db, "Entity 1", runId, { action: "start-step", idempotencyKey: "k-start" }, "Ada");
  assert.equal(dup.duplicate, true, "same event key twice changes nothing");
  await lib.transitionRun(db, "Entity 1", runId, { action: "pause", idempotencyKey: "k-pause" }, "Ada");
  await lib.transitionRun(db, "Entity 1", runId, { action: "resume", idempotencyKey: "k-resume" }, "Ada");
  const atDecision = await lib.transitionRun(db, "Entity 1", runId,
    { action: "complete-step", idempotencyKey: "k-complete-1" }, "Ada", "2026-12-14T10:00:00Z");
  assert.equal(atDecision.run.status, "waiting-decision");
  const routed = await lib.transitionRun(db, "Entity 1", runId,
    { action: "choose-branch", edgeId: "e3", idempotencyKey: "k-branch" }, "Ada", "2026-12-14T10:05:00Z");
  assert.equal(routed.run.current_node_id, "n-quote");
  await lib.transitionRun(db, "Entity 1", runId, { action: "start-step", idempotencyKey: "k-start-2" }, "Ada", "2026-12-14T10:10:00Z");
  const done = await lib.transitionRun(db, "Entity 1", runId,
    { action: "complete-step", idempotencyKey: "k-complete-2" }, "Ada", "2026-12-14T10:20:00Z");
  assert.equal(done.run.status, "completed", "merge passes through to End");
  const intake = done.timing.find((t) => t.nodeId === "n-intake");
  assert.equal(intake.waitingMinutes, 30);
  assert.equal(intake.handlingMinutes, 30);
  // Company boundary: another business sees nothing.
  assert.equal(await lib.getRun(db, "Entity 2", runId), null);
});

test("ID 32/33/36: skill versions, draft review, expiry, stale, metrics", async () => {
  const db = fakeDb();
  const sv1 = await lib.publishSkillVersion(db, "Entity 1", "sk-quote",
    { name: "Quote drafter", instructions: "Draft from the job notes." },
    [{ input: "Kitchen 10x12", expected: "Quote with line items" }], true, "Ada");
  const sv2 = await lib.publishSkillVersion(db, "Entity 1", "sk-quote",
    { name: "Quote drafter", instructions: "Draft with margins." }, [], true, "Ada");
  assert.equal(sv2.versionNo, 2);
  await lib.approveSkillVersion(db, "Entity 1", "sk-quote", 1);
  const versions = await lib.listSkillVersions(db, "Entity 1", "sk-quote");
  assert.equal(Number(versions.find((v) => v.version_no === 1).approved), 1, "rollback approves v1");
  assert.equal(versions.find((v) => v.version_no === 1).examples.length, 1);

  const p1 = await lib.createProposal(db, "Entity 1",
    { runId: "run-1", stepId: "s-quote", skillId: "sk-quote", skillVersion: 1, model: "test-model", beforeText: "notes", afterText: "draft quote", costUsd: 0.04, minutesSaved: 25, idempotencyKey: "prop-1" }, "Ada");
  const p1again = await lib.createProposal(db, "Entity 1",
    { afterText: "other", idempotencyKey: "prop-1" }, "Ada");
  assert.equal(p1again.created, false);
  const approved = await lib.decideProposal(db, "Entity 1", p1.proposal.id, "approved", "Bo", "notes");
  assert.equal(approved.status, "approved");
  assert.equal(approved.reviewer, "Bo");

  const stale = await lib.createProposal(db, "Entity 1",
    { beforeText: "old notes", afterText: "draft", idempotencyKey: "prop-2" }, "Ada");
  await assert.rejects(lib.decideProposal(db, "Entity 1", stale.proposal.id, "approved", "Bo", "new notes"), /stale/);
  const expired = await lib.createProposal(db, "Entity 1",
    { afterText: "draft", expiresAt: "2026-12-14T09:00:00Z", idempotencyKey: "prop-3" }, "Ada", "2026-12-14T08:00:00Z");
  await assert.rejects(
    lib.decideProposal(db, "Entity 1", expired.proposal.id, "approved", "Bo", undefined, "2026-12-14T10:00:00Z"), /expired/);
  const { metrics } = await lib.listProposals(db, "Entity 1");
  assert.equal(metrics.approved, 1);
  assert.equal(metrics.minutesSaved, 25);
  assert.equal(metrics.costUsd, 0.04);
});

test("ID 38: typed conditions preview exact writes and write nothing", () => {
  const rule = {
    name: "Big deal owner", trigger: "lead.created", actionType: "assign.owner.round_robin",
    condition: { conditions: [
      { field: "value", op: "gte", value: 5000 },
      { field: "stage", op: "in", value: ["New lead", "Qualified"] },
    ] },
  };
  const hit = auto.previewRule(rule, { value: 7500, stage: "New lead" });
  assert.equal(hit.matches, true);
  assert.ok(hit.writes.some((w) => w.includes("owner")));
  assert.ok(hit.note.includes("nothing was written"));
  const miss = auto.previewRule(rule, { value: 100, stage: "New lead" });
  assert.equal(miss.matches, false);
  assert.deepEqual(miss.writes, []);
  assert.equal(miss.checks[0].actual, 100);
});

test("source: BPIC colors, panel, migration 0022, and backup carry Batch C", () => {
  const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");
  for (const c of ["#7c6bd9", "#dd7f2e", "#c73e2c"]) assert.ok(css.includes(c), c);
  const js = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  for (const needle of ["Compare designs", "Run this process", "Run skill", "kind-", "assigneeKind", "data-choose-phase"]) {
    assert.ok(js.includes(needle), needle);
  }
  const sql = fs.readFileSync(path.join(root, "supabase/migrations/0022_executable_workflows.sql"), "utf8");
  for (const t of ["process_versions", "process_runs", "process_step_events", "process_sop_acks", "ai_skill_versions", "ai_step_proposals", "process_design_choices"]) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${t}`), t);
  }
  const backup = fs.readFileSync(path.join(root, "src/lib/backup.ts"), "utf8");
  for (const t of ["process_versions:", "process_runs:", "ai_step_proposals:"]) assert.ok(backup.includes(t), t);
  const route = fs.readFileSync(path.join(root, "src/app/api/process-runs/route.ts"), "utf8");
  assert.ok(route.includes("getSessionUser"), "session gated");
});

// --- Live Postgres -----------------------------------------------------------
import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";
const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("batch-c executable: no live Postgres reachable; live tests skipped.");
const dbName = live ? await createScratchDb(found.admin, "actus_batch_c_executable") : null;
let liveDb = null, closeDb = null;
if (live) {
  const scratchUrl = scratchDbUrl(found.url, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("batch-c executable: " + msg));
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
}
test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  await found.admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await found.admin.end();
});
const liveTest = live ? test : test.skip;

liveTest("live publish, run, decide, and proposal round-trip", async () => {
  const v = await lib.publishVersion(liveDb, "Entity 1", "map-live", "current", graph, "Ada");
  const { run } = await lib.startRun(liveDb, "Entity 1",
    { versionId: v.id, linkedTitle: "Live job", idempotencyKey: "live-run-1" }, "Ada");
  assert.equal(run.current_node_id, "n-intake");
  await lib.ackSop(liveDb, "Entity 1", "sop-intake", "v3", "Ada");
  await lib.transitionRun(liveDb, "Entity 1", run.id, { action: "start-step", idempotencyKey: "live-k1" }, "Ada");
  const atDecision = await lib.transitionRun(liveDb, "Entity 1", run.id, { action: "complete-step", idempotencyKey: "live-k2" }, "Ada");
  assert.equal(atDecision.run.status, "waiting-decision");
  const p = await lib.createProposal(liveDb, "Entity 1",
    { runId: run.id, afterText: "draft", idempotencyKey: "live-prop-1" }, "Ada");
  const decided = await lib.decideProposal(liveDb, "Entity 1", p.proposal.id, "rejected", "Bo");
  assert.equal(decided.status, "rejected");
  assert.equal(await lib.getRun(liveDb, "Entity 2", run.id), null);
});
