// R03 work queue, R04 constraint ranking, R05 event outbox
// (Dec 16, 2026). Pure projection and ranking over fixtures, the
// outbox over an in-memory fake, plus source assertions for the
// client wiring that only renders in a browser.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const wq = await import("../src/lib/work-queue.ts");
const outbox = await import("../src/lib/event-outbox.ts");
const exec = await import("../src/lib/process-execution.ts");
const layout = await import("../src/lib/personal-layout.ts");

const NOW = "2026-12-16T12:00:00.000Z";
const users = [
  { id: "u-ana", name: "Ana Example", role: "Installer", email: "", active: true },
  { id: "u-ben", name: "Ben Example", role: "Office", email: "", active: true },
];
function graph(stepOverrides = {}) {
  return {
    nodes: [
      { id: "n-start", kind: "start", title: "Start", x: 0, y: 0 },
      { id: "n-install", kind: "task", title: "Install", x: 1, y: 0, stepId: "s-install" },
      { id: "n-end", kind: "end", title: "End", x: 2, y: 0 },
    ],
    edges: [],
    steps: [{
      id: "s-install", title: "Install", role: "Installer",
      responseMinutes: 60, minutesPerRun: 90, reworkMinutesPerRun: 10,
      ...stepOverrides,
    }],
  };
}
function runRow(over = {}) {
  return {
    id: "run-1", entity: "Entity 1", version_id: "ver-1", map_id: "map-1",
    workflow_id: "wf-1", status: "queued", current_node_id: "n-install",
    linked_db_key: "projects:jobs", linked_record_id: "job-1",
    linked_title: "Fictional job one", started_at: "2026-12-16T09:00:00.000Z",
    ...over,
  };
}
function eventRow(over = {}) {
  return {
    id: "ev-1", run_id: "run-1", entity: "Entity 1", node_id: "n-install",
    step_id: "s-install", event_type: "queued", actor: "", actor_id: "",
    created_at: "2026-12-16T09:00:00.000Z", ...over,
  };
}
function project(over = {}) {
  return wq.projectWorkQueue({
    entity: "Entity 1", now: NOW,
    runs: [runRow()], versions: [{ id: "ver-1", map_id: "map-1", version_no: 3, graph: graph() }],
    events: [eventRow()], users,
    mapMeta: { "map-1": { workflowId: "wf-1", category: "Supply" } },
    linkedDue: { "projects:jobs:job-1": "2026-12-14" },
    ...over,
  });
}

// ---- R03 projection ----

test("R03: visit key is business/run/version/node/visit with claimant, role, SLA, wait, remaining, blocked actions, revision", () => {
  const q = project();
  assert.equal(q.open.length, 1);
  const v = q.open[0];
  assert.equal(v.key, "Entity 1/run-1/ver-1/n-install/visit-1");
  assert.equal(v.state, "waiting");
  assert.equal(v.role, "Installer");
  assert.equal(v.claimant, null);
  assert.equal(v.waitMinutes, 180);
  assert.equal(v.slaMinutes, 60);
  assert.equal(v.slaOverdueMinutes, 120);
  assert.equal(v.remainingLaborMinutes, 100);
  assert.ok(v.blockedActions.some((b) => b.action === "complete-step"));
  assert.equal(v.nextAction.action, "start-step");
  assert.ok(v.revision.length >= 8);
  assert.equal(q.badgesByWorkflow["wf-1"].open, 1);
  assert.equal(q.badgesByMap["map-1"].slaOverdue, 1);
  assert.equal(q.summary.topDelay.key, v.key);
});

test("R03: loop second visit is independent of the first visit wait and claimant", () => {
  const q = project({
    events: [
      eventRow({ id: "ev-1", created_at: "2026-12-16T06:00:00.000Z" }),
      eventRow({ id: "ev-2", event_type: "started", actor: "Ana Example", actor_id: "u-ana", created_at: "2026-12-16T06:30:00.000Z" }),
      eventRow({ id: "ev-3", event_type: "reopened", created_at: "2026-12-16T11:00:00.000Z" }),
    ],
  });
  const v = q.open[0];
  assert.equal(v.visit, 2);
  assert.equal(v.key, "Entity 1/run-1/ver-1/n-install/visit-2");
  assert.equal(v.waitMinutes, 60);
  assert.equal(v.claimant, null);
  assert.equal(v.state, "waiting");
});

test("R03: paused work is separate, unlinked work buckets, vacancy is oldest-first", () => {
  const q = project({
    runs: [
      runRow({ id: "run-paused", status: "paused" }),
      runRow({ id: "run-unlinked", linked_db_key: "", linked_record_id: "", linked_title: "" }),
      runRow({ id: "run-vacant", linked_record_id: "job-2", version_id: "ver-2", map_id: "map-2", workflow_id: "wf-2" }),
    ],
    versions: [
      { id: "ver-1", map_id: "map-1", version_no: 1, graph: graph() },
      { id: "ver-2", map_id: "map-2", version_no: 1, graph: graph({ role: "Roofer" }) },
    ],
    events: [
      eventRow({ id: "e1", run_id: "run-paused" }),
      eventRow({ id: "e2", run_id: "run-unlinked", created_at: "2026-12-16T10:00:00.000Z" }),
      eventRow({ id: "e3", run_id: "run-vacant", created_at: "2026-12-16T08:00:00.000Z" }),
    ],
    mapMeta: {
      "map-1": { workflowId: "wf-1", category: "Supply" },
      "map-2": { workflowId: "wf-2", category: "Supply" },
    },
  });
  assert.equal(q.paused.length, 1);
  assert.ok(!q.open.some((v) => v.runId === "run-paused"));
  assert.equal(q.unlinked.length, 1);
  assert.equal(q.unlinked[0].bucket, "unlinked");
  const vacant = q.open.find((v) => v.runId === "run-vacant");
  assert.equal(vacant.vacancy, true);
  assert.equal(vacant.state, "blocked");
  assert.equal(q.summary.oldestVacancy.runId, "run-vacant");
  const mine = wq.workQueueForUser(q, { id: "u-ana", name: "Ana Example" });
  assert.ok(mine.mine.some((v) => v.runId === "run-unlinked"));
  assert.equal(mine.paused.length, 1);
  assert.equal(mine.vacancy.length, 1);
});

test("R03: home preference defaults ops leads to the process tree, saved choice wins", () => {
  assert.equal(layout.resolveHomePreference("Manager", null), "process-tree");
  assert.equal(layout.resolveHomePreference("Operations lead", ""), "process-tree");
  assert.equal(layout.resolveHomePreference("Installer", null), "my-day");
  assert.equal(layout.resolveHomePreference("Manager", "my-day"), "my-day");
  assert.equal(layout.resolveHomePreference("Installer", "process-tree"), "process-tree");
});

test("R03 client: Remove branch only in edit mode, singular tree label, queue in My Day and tree", () => {
  const client = read("src/app/erp/crm-app.js");
  assert.match(client, /editMode \? '<button[^>]*>Remove branch<\/button>'/);
  assert.match(client, /id="ptreeEditToggle"/);
  assert.match(client, /The one process tree for/);
  assert.match(client, /\/api\/work-queue\?entity=/);
  assert.match(client, /id="myDayQueue"/);
  assert.match(client, /data-wq-badge/);
  assert.match(client, /Top delay/);
  assert.match(client, /Oldest vacancy/);
  assert.match(client, /Active next action/);
});

// ---- R04 ranking ----

function rankingQueue() {
  // Step A: 2 overdue jobs. Step B: 1 overdue job, older, more
  // labor. Step C: no overdue, huge labor. Lexicographic order
  // must be A, B, C regardless of any summed score.
  const mk = (mapId, nodeId, stepId, over = {}) => ({
    key: `Entity 1/run-${mapId}/ver/${nodeId}/visit-1`, entity: "Entity 1",
    runId: `run-${mapId}`, workflowId: `wf-${mapId}`, mapId, versionId: "ver",
    versionNo: 1, nodeId, stepId, visit: 1, visitEventId: "e", title: "Job",
    stepTitle: `Step ${mapId}`, category: "Supply", dependencyLinked: false,
    state: "waiting", runStatus: "queued", claimant: null, role: "Installer",
    queue: "", eligibleUserIds: ["u-ana"], eligibleCount: 1, vacancy: false,
    vacancySince: "", queuedAt: NOW, startedAt: "", waitMinutes: 100,
    handlingMinutes: 0, slaMinutes: 60, slaDueAt: "", slaRemainingMinutes: -40,
    slaOverdueMinutes: 40, remainingLaborMinutes: 60,
    linked: { dbKey: "projects:jobs", recordId: `job-${mapId}`, title: `Job ${mapId}`, dueAt: "2026-12-14", overdue: true },
    bucket: "linked", blockedActions: [],
    nextAction: { action: "start-step", label: "Start", role: "Installer" },
    escalated: false, href: "/erp", revision: "r", ...over,
  });
  const open = [
    mk("a", "n-a", "s-a"),
    mk("a", "n-a", "s-a", { key: "Entity 1/run-a2/ver/n-a/visit-1", runId: "run-a2", linked: { dbKey: "projects:jobs", recordId: "job-a2", title: "Job a2", dueAt: "2026-12-14", overdue: true } }),
    // Same job as the first A visit on another run: deduped.
    mk("a", "n-a", "s-a", { key: "Entity 1/run-a3/ver/n-a/visit-1", runId: "run-a3" }),
    mk("b", "n-b", "s-b", { slaOverdueMinutes: 5000, remainingLaborMinutes: 900 }),
    mk("c", "n-c", "s-c", { slaOverdueMinutes: 0, remainingLaborMinutes: 5000, linked: { dbKey: "projects:jobs", recordId: "job-c", title: "Job c", dueAt: "2026-12-20", overdue: false } }),
    mk("d", "n-d", "s-d", { state: "active", slaOverdueMinutes: 9999 }),
  ];
  return {
    entity: "Entity 1", generatedAt: NOW, revision: "rev", open,
    paused: [mk("e", "n-e", "s-e", { state: "paused" })],
    unlinked: [], badgesByMap: {}, badgesByWorkflow: {},
    summary: {}, history: [{ mapId: "c", nodeId: "n-c", completedRuns: 132 }],
  };
}

test("R04: lexicographic order, job and visit dedupe, active and paused never rank", () => {
  const r = wq.rankConstraintCandidates(rankingQueue(), { verdict: "supply", users });
  assert.deepEqual(r.candidates.map((c) => c.mapId), ["a", "b", "c"]);
  assert.equal(r.candidates[0].overdueJobsAffected, 2);
  assert.equal(r.winner.mapId, "a");
  assert.ok(!("score" in r.candidates[0]));
});

test("R04: 132 completed runs with a clear queue never beat waiting work", () => {
  const q = rankingQueue();
  q.open = q.open.filter((v) => v.mapId === "b");
  q.history = [{ mapId: "c", nodeId: "n-c", completedRuns: 132 }];
  const r = wq.rankConstraintCandidates(q, { verdict: "supply", users });
  assert.equal(r.candidates.length, 1);
  assert.equal(r.winner.mapId, "b");
  const clear = { ...q, open: [] };
  const r2 = wq.rankConstraintCandidates(clear, { verdict: "supply", users });
  assert.equal(r2.winner, null);
  assert.match(r2.winnerReason, /history does not create/i);
});

test("R04: mixed, stale, insufficient, and demand produce no winner; evidence is complete", () => {
  for (const opts of [{ verdict: "mixed" }, { verdict: "insufficient" }, { verdict: "supply", stale: true }, { verdict: "demand" }]) {
    const r = wq.rankConstraintCandidates(rankingQueue(), { ...opts, users });
    assert.equal(r.winner, null, JSON.stringify(opts));
    assert.ok(r.candidates.length > 0);
  }
  const r = wq.rankConstraintCandidates(rankingQueue(), { verdict: "supply", users });
  const ev = r.winner.evidence;
  assert.equal(ev.linkedJobs.length, 2);
  assert.equal(ev.role, "Installer");
  assert.ok(ev.action && ev.defer && ev.confidence);
  assert.ok(Array.isArray(ev.counterevidence));
  assert.equal(ev.experiment.baseline, 2);
  assert.ok(ev.experiment.metric && ev.experiment.owner && ev.experiment.reviewDate);
  assert.equal(ev.experiment.outcome, null);
  assert.equal(r.winner.loadRatio, null, "no capacity supplied");
});

test("R04: queued minutes relative to actual weekly availability, with missing and ambiguous data", () => {
  const q = rankingQueue();
  const user = users[0];
  const capacity = [{person:user.name, availableHours:20}];
  const load = (minutes, rows = capacity) => {
    q.open = [{ ...q.open[0], eligibleUserIds:[user.id], remainingLaborMinutes: minutes }];
    return wq.rankConstraintCandidates(q, {users, capacity: rows, verdict:"supply"}).candidates[0].loadRatio;
  };
  assert.equal(load(60), 0.05);
  assert.equal(load(2400), 2);
  const visit = q.open[0];
  const multi = {...q,open:[visit,{...visit,key:"another",stepId:"another"}]};
  const shared = wq.rankConstraintCandidates(multi,{users,capacity,verdict:"supply"}).candidates;
  assert.deepEqual(shared.map(c=>c.availableMinutes),[600,600]);
  assert.deepEqual(shared.map(c=>c.loadRatio),[4,4]);
  assert.equal(load(0), null);
  assert.equal(load(60, [...capacity, ...capacity]), null);
  assert.equal(load(60, [{...capacity[0], week:"1999-01-04"}]), null);
});

test("R04: uncovered work has zero staffed people, zero eligible labor, null load ratio", () => {
  const q = rankingQueue();
  q.open = [ { ...q.open[0], eligibleUserIds: [], eligibleCount: 0, vacancy: true, state: "blocked" } ];
  const r = wq.rankConstraintCandidates(q, { verdict: "supply", users });
  assert.equal(r.candidates[0].uncovered, true);
  assert.equal(r.candidates[0].staffedCount, 0);
  assert.equal(r.candidates[0].eligibleLaborMinutes, 0);
  assert.equal(r.candidates[0].loadRatio, null);
});

test("R04: Operations is root cause only with a linked dependency", () => {
  const q = rankingQueue();
  q.open = q.open.filter((v) => v.mapId === "a").map((v) => ({ ...v, category: "Operations", dependencyLinked: false }));
  let r = wq.rankConstraintCandidates(q, { verdict: "supply", users });
  assert.equal(r.winner, null);
  assert.match(r.candidates[0].ineligibleReason, /dependency/i);
  q.open = q.open.map((v) => ({ ...v, dependencyLinked: true }));
  r = wq.rankConstraintCandidates(q, { verdict: "supply", users });
  assert.equal(r.winner.mapId, "a");
});

// ---- R05 outbox ----

function fakeDb() {
  const tables = { event_outbox: [], event_deliveries: [], event_delivery_audit: [], process_workflow_triggers: [], seed_dbs: [], seed_rows: [] };
  const unique = {
    event_outbox: ["entity", "source_key"],
    event_deliveries: ["entity", "trigger_id", "source_event_id", "origin_key"],
  };
  return {
    tables,
    async exec() {},
    prepare(sql) {
      const q = sql.replace(/\s+/g, " ").trim();
      return {
        async get(...args) { return (await this.all(...args))[0]; },
        async all(...args) {
          let m;
          if ((m = q.match(/SELECT COUNT\(\*\) AS c FROM (\w+) WHERE (.+)$/))) {
            const conds = m[2].split(" AND ").map((c) => c.split("=")[0].trim());
            return [{ c: tables[m[1]].filter((r) => conds.every((c, i) => String(r[c]) === String(args[i]))).length }];
          }
          if (q.startsWith("SELECT d.*")) {
            return tables.event_deliveries
              .filter((d) => d.entity === args[0] && d.workflow_id === args[1])
              .map((d) => ({ ...d, event_type: (tables.event_outbox.find((e) => e.id === d.source_event_id) || {}).event_type, source_key: (tables.event_outbox.find((e) => e.id === d.source_event_id) || {}).source_key }));
          }
          if ((m = q.match(/SELECT \* FROM event_deliveries WHERE (entity=\? AND )?next_attempt_at<=\?/))) {
            const [entity, now, leaseNow, limit] = m[1] ? args : [null, ...args];
            return tables.event_deliveries
              .filter((d) => (!entity || d.entity === entity) && d.next_attempt_at <= now &&
                (d.status === "pending" || (d.status === "claimed" && d.lease_expires_at < leaseNow)))
              .slice(0, limit).map((r) => ({ ...r }));
          }
          if ((m = q.match(/SELECT (?:\*|cols|id, cells|cells) FROM (\w+) WHERE (.+?)( ORDER BY .*)?$/))) {
            const conds = m[2].split(" AND ").map((c) => c.split("=")[0].trim());
            return tables[m[1]].filter((r) => conds.every((c, i) => String(r[c]) === String(args[i])));
          }
          throw new Error("fakeDb all: " + q);
        },
        async run(...args) {
          let m;
          if ((m = q.match(/INSERT INTO (\w+) \(([^)]+)\) VALUES/))) {
            const cols = m[2].split(",").map((c) => c.trim());
            const row = {};
            cols.forEach((c, i) => { row[c] = args[i]; });
            const pk = unique[m[1]];
            if (pk && q.includes("ON CONFLICT") &&
              tables[m[1]].some((r) => pk.every((k) => String(r[k]) === String(row[k])))) {
              return { changes: 0 };
            }
            tables[m[1]].push(row);
            return { changes: 1 };
          }
          if ((m = q.match(/UPDATE event_deliveries SET (.+?) WHERE (.+)$/))) {
            let ai = 0;
            const assigns = m[1].split(",").map((part) => {
              const [col, expr] = part.split("=").map((x) => x.trim());
              if (expr === "?") { const idx = ai++; return [col, () => args[idx]]; }
              if (expr === `${col}+1`) return [col, (r) => (Number(r[col]) || 0) + 1];
              return [col, () => expr.replace(/^'|'$/g, "")];
            });
            const where = m[2];
            const id = args[ai++];
            const nextLimit = where.includes("next_attempt_at<=?") ? args[ai++] : null;
            const leaseNow = where.includes("lease_expires_at<?") ? args[ai++] : null;
            let changes = 0;
            for (const r of tables.event_deliveries) {
              if (r.id !== id) continue;
              if (nextLimit && !(r.next_attempt_at <= nextLimit)) continue;
              if (leaseNow && !(r.status === "pending" || (r.status === "claimed" && r.lease_expires_at < leaseNow))) continue;
              for (const [col, fn] of assigns) r[col] = fn(r);
              changes++;
            }
            return { changes };
          }
          throw new Error("fakeDb run: " + q);
        },
      };
    },
  };
}
function triggerRow(over = {}) {
  return {
    id: "trig-1", entity: "Entity 1", workflow_id: "wf-1", map_id: "map-1",
    event_type: "quote-accepted", source_id: "", filter_json: "{}",
    version_id: "ver-1", status: "Paused", paused_reason: "Waiting on staffing",
    previous_version_id: "", created_by_id: "", updated_at: NOW, ...over,
  };
}
const quoteEvent = {
  entity: "Entity 1", eventType: "quote-accepted",
  sourceId: "sales:quotes-and-proposals", recordDbKey: "sales:quotes-and-proposals",
  recordId: "q-1", recordRevision: "1", occurredAt: NOW,
  payload: { title: "Fictional quote", status: "Accepted", amount: 1200 },
  origin: "seed-row",
};

test("R05: enqueue dedupes entity+trigger+source, source mismatch creates no delivery, loop depth capped", async () => {
  const db = fakeDb();
  db.tables.process_workflow_triggers.push(triggerRow(), triggerRow({ id: "trig-2", source_id: "other-source" }));
  const first = await outbox.enqueueOutboxEvent(db, quoteEvent);
  assert.equal(first.created, true);
  assert.equal(first.deliveries.length, 1);
  assert.equal(first.event.sourceKey, "quote-accepted:sales:quotes-and-proposals:q-1:1");
  const again = await outbox.enqueueOutboxEvent(db, quoteEvent);
  assert.equal(again.created, false);
  assert.equal(again.deliveries.length, 1);
  assert.equal(db.tables.event_outbox.length, 1);
  assert.equal(db.tables.event_deliveries.length, 1);
  const loop = await outbox.enqueueOutboxEvent(db, { ...quoteEvent, recordId: "q-2", causationDepth: 3 });
  assert.equal(loop.suppressedLoop, true);
  assert.equal(db.tables.event_outbox.length, 1);
});

test("R05: paused suppresses with reason; manual rerun is separate; failed replay is audited", async () => {
  const db = fakeDb();
  db.tables.process_workflow_triggers.push(triggerRow());
  const { deliveries } = await outbox.enqueueOutboxEvent(db, quoteEvent);
  const results = await outbox.processOutbox(db, { entity: "Entity 1", now: NOW });
  assert.equal(results[0].status, "suppressed");
  assert.match(db.tables.event_deliveries[0].paused_reason, /Waiting on staffing/);
  const rerun = await outbox.rerunDelivery(db, "Entity 1", deliveries[0].id, "Ana Example", NOW);
  assert.notEqual(rerun.id, deliveries[0].id);
  assert.equal(rerun.origin, "manual");
  assert.equal(db.tables.event_deliveries.length, 2);
  assert.ok(db.tables.event_delivery_audit.some((a) => a.action === "manual-rerun"));
  await assert.rejects(() => outbox.replayDelivery(db, "Entity 1", deliveries[0].id, "Ana Example", NOW), /Only a failed/);
  db.tables.event_deliveries[0].status = "failed";
  db.tables.event_deliveries[0].attempts = 5;
  db.tables.event_deliveries[0].last_error = "boom";
  const replayed = await outbox.replayDelivery(db, "Entity 1", deliveries[0].id, "Ana Example", NOW);
  assert.equal(replayed.status, "pending");
  assert.equal(replayed.attempts, 0);
  assert.ok(db.tables.event_delivery_audit.some((a) => a.action === "replay" && /boom/.test(a.detail)));
});

test("R05: bounded lease claim, backoff, retry then failed at max attempts", async () => {
  assert.equal(outbox.retryBackoffSeconds(1), 30);
  assert.equal(outbox.retryBackoffSeconds(2), 60);
  assert.equal(outbox.retryBackoffSeconds(99), 3600);
  const db = fakeDb();
  // Active trigger whose version does not exist: dispatch fails
  // in startRun, so the delivery retries with backoff.
  db.tables.process_workflow_triggers.push(triggerRow({ status: "Active", paused_reason: "" }));
  await outbox.enqueueOutboxEvent(db, quoteEvent);
  const claimed = await outbox.claimDeliveries(db, { workerId: "w1", now: NOW, limit: 500, leaseSeconds: 9999 });
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].attempts, 1);
  const leaseMs = Date.parse(claimed[0].leaseExpiresAt) - Date.parse(NOW);
  assert.equal(leaseMs, outbox.OUTBOX_MAX_LEASE_SECONDS * 1000);
  const second = await outbox.claimDeliveries(db, { workerId: "w2", now: NOW });
  assert.equal(second.length, 0);
  db.tables.event_deliveries[0].status = "pending";
  db.tables.event_deliveries[0].attempts = outbox.OUTBOX_MAX_ATTEMPTS - 1;
  db.tables.event_deliveries[0].next_attempt_at = NOW;
  const results = await outbox.processOutbox(db, { entity: "Entity 1", now: NOW });
  assert.equal(results[0].status, "failed");
  assert.ok(db.tables.event_delivery_audit.some((a) => a.action === "failed"));
});

test("R05: overdue fires once per due revision; moving the due date fires again", async () => {
  const db = fakeDb();
  const cols = [["Invoice"], ["Company"], ["Amount owed"], ["Due date"], ["Status"], ["Entity"]];
  db.tables.seed_dbs.push({ key: "accounting:invoices-and-payments", cols: JSON.stringify(cols) });
  const cells = (due) => ["inv-1", "INV-1", "Fictional Co", 500, due, "Sent", "Entity 1"];
  db.tables.seed_rows.push({ db_key: "accounting:invoices-and-payments", id: "inv-1", cells: JSON.stringify(cells("2026-12-10")) });
  let scan = await outbox.scanOverdueInvoices(db, { now: NOW });
  assert.equal(scan.enqueued, 1);
  scan = await outbox.scanOverdueInvoices(db, { now: NOW });
  assert.equal(scan.enqueued, 0);
  db.tables.seed_rows[0].cells = JSON.stringify(cells("2026-12-12"));
  scan = await outbox.scanOverdueInvoices(db, { now: NOW });
  assert.equal(scan.enqueued, 1);
  assert.equal(db.tables.event_outbox.length, 2);
});

test("R05: seed-row detection for quote, job, payment; no event on no-op", () => {
  const qCols = [["Quote"], ["Status"], ["Entity"]];
  const accepted = outbox.detectSeedRowOutboxEvent({
    dbKey: "sales:quotes-and-proposals", rowId: "q-1", cols: qCols,
    beforeCells: ["q-1", "Q-1", "Sent", "Entity 1"],
    afterCells: ["q-1", "Q-1", "Accepted", "Entity 1"],
  });
  assert.equal(accepted.eventType, "quote-accepted");
  assert.equal(accepted.recordRevision, "next");
  assert.equal(outbox.detectSeedRowOutboxEvent({
    dbKey: "sales:quotes-and-proposals", rowId: "q-1", cols: qCols,
    beforeCells: ["q-1", "Q-1", "Accepted", "Entity 1"],
    afterCells: ["q-1", "Q-1", "Accepted", "Entity 1"],
  }), null);
  const job = outbox.detectSeedRowOutboxEvent({
    dbKey: "projects:jobs", rowId: "job-1", cols: [["Job"], ["Status"], ["Entity"]],
    beforeCells: null, afterCells: ["job-1", "Fictional job", "Completed", "Entity 1"],
  });
  assert.equal(job.eventType, "job-completed");
  const pay = outbox.detectSeedRowOutboxEvent({
    dbKey: "accounting:payments", rowId: "pay-1",
    cols: [["Payment"], ["Invoice"], ["Amount"], ["Date"], ["Entity"]],
    beforeCells: null,
    afterCells: ["pay-1", "PAY-1", "inv-1", 250, "2026-12-16", "Entity 1"],
  });
  assert.equal(pay.eventType, "payment-received");
  assert.equal(pay.payload.amount, 250);
});

test("R05: typed conditions evaluate; builder and migration carry the contract", () => {
  const verdict = exec.evaluateTrigger(
    { event_type: "payment-received", source_id: "accounting:payments", status: "Active", version_id: "ver-1",
      filter: { conditions: [{ field: "amount", op: "gte", value: "100" }, { field: "status", op: "in", value: "Paid,Partially paid" }] } },
    { eventId: "e1", eventType: "payment-received", sourceId: "accounting:payments", payload: { amount: 250, status: "Paid" } },
    "Active"
  );
  assert.equal(verdict.wouldStart, true);
  const client = read("src/app/erp/crm-app.js");
  for (const label of ["Quote accepted", "Invoice overdue", "Payment received", "Job completed", "Paused reason", "Previous version", "Manual rerun", "Replay failed", "Test preview"]) {
    assert.match(client, new RegExp(label), label);
  }
  const migration = read("supabase/migrations/0038_work_queue_outbox.sql");
  assert.match(migration, /UNIQUE \(entity, source_key\)/);
  assert.match(migration, /UNIQUE \(entity, trigger_id, source_event_id, origin_key\)/);
  assert.match(migration, /event_outbox_immutable/);
  assert.match(migration, /user_home_preferences/);
});
