// Review B1-B6 workflow fixes (Dec 16, 2026): graph-backed step
// moves, sequenced saves, distinct same-title runs, SOP ack + frozen
// skill, stable-ID queue ownership, and the typed form trigger.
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
const graphLib = await import("../src/lib/workflow-graph.js");
const { orderedTaskNodes, moveStepInGraph, deleteStepFromGraph, appendStepTarget, createSaveSequencer } = graphLib;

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
          if ((m = q.match(/SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?( ORDER BY .+?)?( LIMIT \d+)?$/))) {
            const cols = m[1].split(",").map((c) => c.trim());
            const conds = m[3] ? m[3].split(" AND ").map((c) => c.split("=")[0].trim()) : [];
            return rows(m[2])
              .filter((r) => conds.every((c, i) => String(r[c]) === String(args[i])))
              .map((r) => cols[0] === "*" ? { ...r } : Object.fromEntries(cols.map((c) => [c, r[c]])));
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
            }[m[1]];
            if (pk && q.includes("ON CONFLICT")) {
              const ix = rows(m[1]).findIndex((r) => pk.every((k) => String(r[k]) === String(row[k])));
              if (ix >= 0) { rows(m[1])[ix] = { ...rows(m[1])[ix], ...row }; return { changes: 1 }; }
            }
            rows(m[1]).push(row);
            return { changes: 1 };
          }
          if ((m = q.match(/UPDATE (\w+) SET (.+?) WHERE (.+)$/))) {
            const sets = m[2].split(",").map((c) => c.trim());
            const conds = m[3].split(" AND ").map((c) => c.trim());
            let ai = 0;
            const setVals = sets.map((c) => c.split("=")[1].trim() === "?" ? args[ai++] : c.split("=")[1].trim().replace(/'/g, ""));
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

const linear = () => ({
  nodes: [
    { id: "n-start", kind: "start", title: "Start", x: 60, y: 300 },
    { id: "n-a", kind: "task", title: "Step A", x: 300, y: 300, stepId: "s-a" },
    { id: "n-b", kind: "task", title: "Step B", x: 540, y: 300, stepId: "s-b" },
    { id: "n-c", kind: "task", title: "Step C", x: 780, y: 300, stepId: "s-c" },
    { id: "n-end", kind: "end", title: "End", x: 1020, y: 300 },
  ],
  edges: [
    { id: "e1", from: "n-start", to: "n-a" },
    { id: "e2", from: "n-a", to: "n-b" },
    { id: "e3", from: "n-b", to: "n-c" },
    { id: "e4", from: "n-c", to: "n-end" },
  ],
  steps: [
    { id: "s-a", title: "Step A", role: "Staff" },
    { id: "s-b", title: "Step B", role: "Staff" },
    { id: "s-c", title: "Step C", role: "Staff" },
  ],
});
const titles = (g) => orderedTaskNodes(g).map((n) => n.title);
const edgePairs = (g) => g.edges.map((e) => `${e.from}->${e.to}`).sort();

test("B1: moving A below B rewires edges, list, canvas, reload, and the published run", async () => {
  const moved = moveStepInGraph(linear(), "s-a", 1);
  assert.equal(moved.ok, true);
  assert.deepEqual(titles(moved.graph), ["Step B", "Step A", "Step C"], "list order B -> A -> C");
  assert.deepEqual(edgePairs(moved.graph), ["n-a->n-c", "n-b->n-a", "n-c->n-end", "n-start->n-b"]);
  const a = moved.graph.nodes.find((n) => n.id === "n-a");
  const b = moved.graph.nodes.find((n) => n.id === "n-b");
  assert.ok(b.x < a.x, "canvas blocks swapped places");
  assert.deepEqual(moved.graph.steps.map((s) => s.id), ["s-b", "s-a", "s-c"], "steps array agrees");
  const reloaded = JSON.parse(JSON.stringify(moved.graph));
  assert.deepEqual(titles(reloaded), ["Step B", "Step A", "Step C"], "reload keeps B -> A");

  const db = fakeDb();
  const v = await lib.publishVersion(db, "Entity 1", "map-b1", "current", reloaded, "Ada");
  const { run } = await lib.startRun(db, "Entity 1",
    { versionId: v.id, linkedTitle: "Job", idempotencyKey: "b1-run" }, "Ada");
  assert.equal(run.current_node_id, "n-b", "new run starts at B");
  await lib.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b1-s1" }, "Ada");
  const next = await lib.transitionRun(db, "Entity 1", run.id, { action: "complete-step", idempotencyKey: "b1-c1" }, "Ada");
  assert.equal(next.run.current_node_id, "n-a", "then A");
  // Moving back up restores A -> B.
  const back = moveStepInGraph(moved.graph, "s-a", -1);
  assert.deepEqual(titles(back.graph), ["Step A", "Step B", "Step C"]);
});

test("B1: branch moves preserve the sibling; ambiguous moves refuse untouched", () => {
  const branch = {
    nodes: [
      { id: "n-start", kind: "start", title: "Start", x: 0, y: 0 },
      { id: "n-gw", kind: "gateway-if", title: "Decision", x: 100, y: 0 },
      { id: "n-a", kind: "task", title: "A1", x: 200, y: -50, stepId: "s-a" },
      { id: "n-b", kind: "task", title: "A2", x: 300, y: -50, stepId: "s-b" },
      { id: "n-c", kind: "task", title: "C1", x: 200, y: 50, stepId: "s-c" },
      { id: "n-merge", kind: "gateway-merge", title: "Merge", x: 400, y: 0 },
      { id: "n-end", kind: "end", title: "End", x: 500, y: 0 },
    ],
    edges: [
      { id: "e1", from: "n-start", to: "n-gw" },
      { id: "e2", from: "n-gw", to: "n-a", label: "Yes" },
      { id: "e3", from: "n-gw", to: "n-c", label: "No" },
      { id: "e4", from: "n-a", to: "n-b" },
      { id: "e5", from: "n-b", to: "n-merge" },
      { id: "e6", from: "n-c", to: "n-merge" },
      { id: "e7", from: "n-merge", to: "n-end" },
    ],
    steps: [{ id: "s-a", title: "A1" }, { id: "s-b", title: "A2" }, { id: "s-c", title: "C1" }],
  };
  const moved = moveStepInGraph(branch, "s-a", 1);
  assert.equal(moved.ok, true);
  assert.ok(edgePairs(moved.graph).includes("n-gw->n-c"), "sibling branch edge preserved");
  assert.ok(edgePairs(moved.graph).includes("n-c->n-merge"), "sibling merge edge preserved");
  assert.ok(edgePairs(moved.graph).includes("n-gw->n-b") && edgePairs(moved.graph).includes("n-b->n-a"));

  const before = JSON.stringify(branch);
  const ambiguous = moveStepInGraph(branch, "s-b", 1); // next is Merge
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.requiresBranch, true);
  assert.equal(JSON.stringify(branch), before, "refusal mutates nothing");

  const deleted = deleteStepFromGraph(branch, "s-b");
  assert.ok(edgePairs(deleted.graph).includes("n-a->n-merge"), "delete reconnects to merge");
  assert.ok(edgePairs(deleted.graph).includes("n-c->n-merge"), "sibling still merges");
  assert.equal(appendStepTarget(branch).ok, false, "branched tail needs a branch choice");
});

test("B2: sequencer awaits revision, never false-Saved, conflict keeps the draft", async () => {
  const sent = [];
  let releaseFirst;
  const seq = createSaveSequencer((payload) => {
    sent.push(JSON.parse(JSON.stringify(payload)));
    if (sent.length === 1) return new Promise((r) => { releaseFirst = () => r({ ok: true, revision: 2 }); });
    return Promise.resolve({ ok: true, revision: 3 });
  });
  seq.setConfirmedRevision(1);
  const first = seq.save({ id: "m1", title: "Edit 1", revision: 1 });
  const second = seq.save({ id: "m1", title: "Edit 2", revision: 1 });
  assert.equal(seq.getState().status, "saving", "not Saved while unconfirmed");
  await new Promise((r) => setImmediate(r));
  assert.equal(sent.length, 1, "second save waits its turn");
  releaseFirst();
  assert.deepEqual(await first, { ok: true, revision: 2, seq: 1 });
  assert.equal(seq.getState().status, "saving", "later edit still unconfirmed, no false Saved");
  assert.deepEqual(await second, { ok: true, revision: 3, seq: 2 });
  assert.equal(sent[1].revision, 2, "second save carries the confirmed revision");
  assert.equal(sent[1].title, "Edit 2", "later edit not discarded by the older response");
  assert.equal(seq.getState().status, "saved");

  const conflict = createSaveSequencer(async () => ({ ok: false, error: "This process tree changed since you opened it (409)." }));
  conflict.setConfirmedRevision(5);
  const res = await conflict.save({ id: "m1", title: "My draft", revision: 5 });
  assert.equal(res.ok, false);
  assert.equal(conflict.getState().status, "conflict");
  assert.equal(conflict.getState().draft.title, "My draft", "draft preserved on conflict");

  const rejected = createSaveSequencer(async () => { throw new Error("network down"); });
  const r2 = await rejected.save({ id: "m1", title: "Offline draft" });
  assert.equal(r2.ok, false);
  assert.equal(rejected.getState().draft.title, "Offline draft");
});

test("B3: same job titles are distinct runs; a retry reuses its request id", async () => {
  const db = fakeDb();
  const v1 = await lib.publishVersion(db, "Entity 1", "map-b3", "current", linear(), "Ada");
  const first = await lib.startRun(db, "Entity 1", {
    versionId: v1.id, linkedDbKey: "projects:jobs", linkedRecordId: "job-1",
    linkedTitle: "Kitchen remodel", idempotencyKey: "req-aaa",
  }, { id: "u1", name: "Ada", role: "Admin" });
  const retry = await lib.startRun(db, "Entity 1", {
    versionId: v1.id, linkedDbKey: "projects:jobs", linkedRecordId: "job-1",
    linkedTitle: "Kitchen remodel", idempotencyKey: "req-aaa",
  }, { id: "u1", name: "Ada", role: "Admin" });
  assert.equal(retry.created, false);
  assert.equal(retry.run.id, first.run.id, "double-click / retry starts one run");
  const sameTitle = await lib.startRun(db, "Entity 1", {
    versionId: v1.id, linkedDbKey: "projects:jobs", linkedRecordId: "job-2",
    linkedTitle: "Kitchen remodel", idempotencyKey: "req-bbb",
  }, { id: "u1", name: "Ada", role: "Admin" });
  assert.notEqual(sameTitle.run.id, first.run.id, "same-named job is a distinct run");
  assert.equal(sameTitle.run.linked_record_id, "job-2", "record picker fields stored");
  assert.equal(first.run.started_by_id, "u1");

  const v2 = await lib.publishVersion(db, "Entity 1", "map-b3", "current", linear(), "Ada");
  const rerun = await lib.startRun(db, "Entity 1", {
    versionId: v2.id, linkedTitle: "Kitchen remodel", idempotencyKey: "req-ccc",
  }, "Ada");
  assert.notEqual(rerun.run.id, first.run.id, "intentional rerun on a new version is distinct");
  assert.equal(rerun.run.version_id, v2.id);
});

function seedUsers(db) {
  db.tables.seed_rows = [
    { db_key: "users:users", id: "u-staff", cells: JSON.stringify(["u-staff", "Sam Staff", "Staff", "", "Active"]) },
    { db_key: "users:users", id: "u-assign", cells: JSON.stringify(["u-assign", "Ann Assignee", "Sales", "", "Active"]) },
    { db_key: "users:users", id: "u-backup", cells: JSON.stringify(["u-backup", "Bea Backup", "Manager", "", "Active"]) },
    { db_key: "users:entity-access", id: "ea1", cells: JSON.stringify(["ea1", "Sam Staff", "Entity 1", "Entity 1"]) },
    { db_key: "users:entity-access", id: "ea2", cells: JSON.stringify(["ea2", "Ann Assignee", "Entity 1", "Entity 1"]) },
    { db_key: "users:entity-access", id: "ea3", cells: JSON.stringify(["ea3", "Bea Backup", "Entity 1", "Entity 1"]) },
  ];
}
const staff = { id: "u-staff", name: "Sam Staff", role: "Staff" };
const assignee = { id: "u-assign", name: "Ann Assignee", role: "Sales" };
const backup = { id: "u-backup", name: "Bea Backup", role: "Manager" };

test("B4/B5: SOP ack from the frozen step, then only assignee, then only backup", async () => {
  const db = fakeDb();
  seedUsers(db);
  const g = linear();
  g.steps[0] = {
    ...g.steps[0], role: "Sales", assigneeName: "Ann Assignee", assigneeUserId: "u-assign",
    backupRole: "Manager", backupUserId: "u-backup", backupName: "Bea Backup",
    responseMinutes: 30, sopId: "sop-intake", sopVersion: "v3",
    skillId: "sk-intake", skillVersion: 1,
  };
  g.steps[1] = { ...g.steps[1], skillId: "sk-other" };
  const v = await lib.publishVersion(db, "Entity 1", "map-b45", "current", g, "Ada");
  const { run } = await lib.startRun(db, "Entity 1",
    { versionId: v.id, linkedTitle: "Job", idempotencyKey: "b45-run" }, staff);

  // Staff cannot take the assignee's step, even claiming her name.
  await assert.rejects(
    lib.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b45-x1" },
      { id: "u-staff", name: "Ann Assignee", role: "Sales" }),
    /belongs to Ann Assignee/);
  // Assignee is blocked by the SOP until she acknowledges it.
  await assert.rejects(
    lib.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b45-x2" }, assignee),
    /Acknowledge SOP sop-intake version v3/);
  const ack = await lib.ackRunSop(db, "Entity 1", run.id, assignee);
  assert.equal(ack.sopId, "sop-intake");
  assert.equal(ack.personId, "u-assign", "ack keyed by stable id");
  assert.equal(await lib.sopAckedFor(db, "Entity 1", g.steps[0], assignee), true);
  assert.equal(await lib.sopAckedFor(db, "Entity 1", g.steps[0], staff), false);
  await lib.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b45-s1" }, assignee);
  const detail = await lib.getRun(db, "Entity 1", run.id);
  assert.equal(detail.currentStep.id, "s-a", "current step from frozen version");
  assert.ok(detail.events.some((e) => e.event_type === "started" && e.actor_id === "u-assign"),
    "handoff recorded with stable actor id");

  // Escalation: a second run left unclaimed past response time.
  const second = await lib.startRun(db, "Entity 1",
    { versionId: v.id, linkedTitle: "Job 2", idempotencyKey: "b45-run2" }, staff,
    "2026-12-16T09:00:00Z");
  await lib.transitionRun(db, "Entity 1", second.run.id,
    { action: "escalate-check", idempotencyKey: "b45-esc" }, staff, "2026-12-16T09:31:00Z");
  await lib.ackRunSop(db, "Entity 1", second.run.id, backup);
  await assert.rejects(
    lib.transitionRun(db, "Entity 1", second.run.id, { action: "start-step", idempotencyKey: "b45-x3" }, staff),
    /belongs to Bea Backup/);
  await assert.rejects(
    lib.transitionRun(db, "Entity 1", second.run.id, { action: "start-step", idempotencyKey: "b45-x4" }, assignee),
    /belongs to Bea Backup/, "after escalation only the backup takes it");
  await lib.transitionRun(db, "Entity 1", second.run.id, { action: "start-step", idempotencyKey: "b45-s2" }, backup);
});

test("B5: a role-only queue admits its members and nobody else", async () => {
  const db = fakeDb();
  seedUsers(db);
  const g = linear();
  g.steps[0] = { ...g.steps[0], role: "Sales" };
  const v = await lib.publishVersion(db, "Entity 1", "map-b5q", "current", g, "Ada");
  const { run } = await lib.startRun(db, "Entity 1",
    { versionId: v.id, linkedTitle: "Job", idempotencyKey: "b5q-run" }, staff);
  await assert.rejects(
    lib.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b5q-x" }, staff),
    /belongs to Sales/);
  await lib.transitionRun(db, "Entity 1", run.id, { action: "start-step", idempotencyKey: "b5q-s" }, assignee);
});

test("B4: skill comes from the frozen step's pinned version, not a later draft", async () => {
  const db = fakeDb();
  await lib.publishSkillVersion(db, "Entity 1", "sk-intake",
    { instructions: "Frozen instructions." }, [], true, "Ada");
  await lib.publishSkillVersion(db, "Entity 1", "sk-intake",
    { instructions: "Newer approved instructions." }, [], true, "Ada");
  const versions = await lib.listSkillVersions(db, "Entity 1", "sk-intake");
  const frozen = lib.frozenStepSkillPrompt(
    { id: "s-a", title: "A", skillId: "sk-intake", skillVersion: 1 }, versions);
  assert.equal(frozen.versionNo, 1);
  assert.match(frozen.system, /Frozen instructions/);
  const unpinned = lib.frozenStepSkillPrompt(
    { id: "s-a", title: "A", skillId: "sk-intake" }, versions);
  assert.equal(unpinned.versionNo, 2, "unpinned step uses the approved version");
  assert.equal(lib.frozenStepSkillPrompt({ id: "s-b", title: "B" }, versions), null);
});

test("B6: typed trigger starts the selected version once; duplicate and Paused do not", async () => {
  const db = fakeDb();
  seedUsers(db);
  db.tables.seed_rows.push({
    db_key: "workflows:workflows", id: "wf1",
    cells: JSON.stringify(["wf1", "New lead follow up", "Form submitted", 0, "Active", "", "Sales", "Entity 1"]),
  });
  const v = await lib.publishVersion(db, "Entity 1", "map-b6", "current", linear(), "Ada");
  const trigger = await lib.saveWorkflowTrigger(db, "Entity 1", {
    workflowId: "wf1", mapId: "map-b6", eventType: "form-submitted",
    sourceId: "wf-f1", filter: { field: "topic", equals: "A new bed" },
    versionId: v.id, status: "Active",
  }, { id: "u-backup", name: "Bea Backup", role: "Manager" });
  assert.equal(trigger.version_id, v.id);

  // Test preview evaluates the contract and writes nothing.
  const preview = lib.evaluateTrigger(trigger, {
    eventId: "preview", eventType: "form-submitted", sourceId: "wf-f1",
    payload: { topic: "A new bed" },
  }, "Active");
  assert.equal(preview.wouldStart, true);
  assert.equal((db.tables.process_trigger_events ?? []).length, 0, "preview consumed no event");
  assert.equal((db.tables.process_runs ?? []).length, 0, "preview started no run");

  const event = {
    formId: "wf-f1", eventId: "sub-1",
    payload: { topic: "A new bed", name: "Marge" }, linkedTitle: "Contact form: Marge",
  };
  const first = await lib.fireFormSubmittedTriggers(db, "Entity 1", event);
  assert.equal(first.length, 1);
  assert.equal(first[0].started, true);
  const runsAfterFirst = db.tables.process_runs.length;
  assert.equal(db.tables.process_runs[0].version_id, v.id, "selected version started");
  assert.equal(db.tables.process_runs[0].workflow_id, "wf1");
  assert.equal(db.tables.process_runs[0].linked_db_key, "website:form-submissions");

  const duplicate = await lib.fireFormSubmittedTriggers(db, "Entity 1", event);
  assert.equal(duplicate[0].duplicate, true, "duplicate event ignored");
  assert.equal(db.tables.process_runs.length, runsAfterFirst, "no second run");

  const noMatch = await lib.fireFormSubmittedTriggers(db, "Entity 1",
    { ...event, eventId: "sub-2", payload: { topic: "Something else" } });
  assert.equal(noMatch[0].status, "no-match");
  assert.equal(db.tables.process_runs.length, runsAfterFirst);

  // Paused suppresses, whether the trigger or the workflow is paused.
  await lib.saveWorkflowTrigger(db, "Entity 1", {
    workflowId: "wf1", mapId: "map-b6", eventType: "form-submitted",
    sourceId: "wf-f1", filter: { field: "topic", equals: "A new bed" },
    versionId: v.id, status: "Paused",
  }, backup);
  const suppressed = await lib.fireFormSubmittedTriggers(db, "Entity 1",
    { ...event, eventId: "sub-3" });
  assert.equal(suppressed[0].status, "suppressed");
  assert.equal(db.tables.process_runs.length, runsAfterFirst, "Paused starts nothing");
});

test("source: UI, route, form submit, and migration carry B1-B6", () => {
  const js = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  for (const needle of [
    "moveStepInGraph", "orderedTaskNodes(g)", "createSaveSequencer",
    "pendingRunStart", "mapRunDb", "mapRunRecord", "data-run-ack",
    "Acknowledge SOP", "wfTrigEvent", "wfTrigPreview", "Test preview",
    "data-wf-open-run", "mapStepAssignee", "mapStepBackup",
  ]) assert.ok(js.includes(needle), needle);
  assert.ok(!js.includes('"ui-" + MB.map.id + "-" + title'), "title-derived run key is gone");
  assert.ok(!js.includes("filter(function (st) { return st.skillId; })[0]"),
    "canvas first-skill pick is gone");
  const route = fs.readFileSync(path.join(root, "src/app/api/process-runs/route.ts"), "utf8");
  for (const needle of ["ackRunSop", "frozenStepSkillPrompt", "save-trigger", "preview-trigger", "actorOf(session)", "lookupLinkedRecord"]) {
    assert.ok(route.includes(needle), needle);
  }
  const submit = fs.readFileSync(
    path.join(root, "src/app/api/website/forms/[id]/submit/route.ts"), "utf8");
  assert.ok(submit.includes("processOutbox") && submit.includes("outboxEvent"),
    "form submit enqueues the outbox event in its transaction and dispatches after commit");
  const sql = fs.readFileSync(
    path.join(root, "supabase/migrations/0032_workflow_b1_b6.sql"), "utf8");
  for (const needle of ["process_workflow_triggers", "process_trigger_events", "actor_id", "started_by_id", "UNIQUE (entity, trigger_id, event_id)"]) {
    assert.ok(sql.includes(needle), needle);
  }
});
