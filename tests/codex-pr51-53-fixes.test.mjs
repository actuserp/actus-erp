// Codex PR #51 to #53 findings (Dec 16, 2026): eight regression
// proofs. Fictional fixture data only. The 6 projects and 50 tasks
// fixture stands in for the live Projects the Doctor, repair, seed,
// and widget task paths must never overwrite or delete.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const maps = await import("../src/lib/maps.ts");
const baseline = await import("../scripts/baseline-inventory.mjs");
const br = await import("../src/lib/business-roles.ts");
const pe = await import("../src/lib/process-execution.ts");
const wq = await import("../src/lib/work-queue.ts");
const apps = await import("../src/lib/widget-apps.ts");
const actions = await import("../src/lib/widget-actions.ts");
const ai = await import("../src/lib/ai.ts");

// Minimal in-memory DB for the prepare shapes these libraries use:
// equality, <>, LIKE, literals, COUNT, MAX, INSERT (with ON
// CONFLICT DO UPDATE), UPDATE, DELETE, snapshot transactions.
function fakeDb() {
  const tables = {};
  const rows = (t) => (tables[t] ??= []);
  function condValue(raw, args, state) {
    const v = raw.trim();
    if (v === "?") return args[state.i++];
    if (/^'.*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
    if (/^-?\d+$/.test(v)) return Number(v);
    return v;
  }
  function matchConds(row, condText, args) {
    if (!condText) return true;
    const state = { i: 0 };
    return condText.split(/ AND /i).every((cond) => {
      const m = cond.trim().match(/^(\w+)\s*(<>|!=|=|LIKE)\s*(.+)$/i);
      if (!m) throw new Error("fakeDb cond: " + cond);
      const want = condValue(m[3], args, state);
      const got = row[m[1]];
      if (/like/i.test(m[2])) {
        const pat = String(want).replace(/%/g, ".*");
        return new RegExp("^" + pat + "$").test(String(got ?? ""));
      }
      if (m[2] === "<>" || m[2] === "!=") return String(got ?? "") !== String(want ?? "");
      return String(got ?? "") === String(want ?? "");
    });
  }
  const db = {
    tables,
    async exec() { return undefined; },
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
          if (q.includes("pg_advisory_xact_lock")) return [{}];
          let m;
          if ((m = q.match(/^SELECT COUNT\(\*\) AS (\w+) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY .+)?$/i))) {
            const cond = (m[3] ?? "").replace(/ FOR UPDATE$/i, "");
            return [{ [m[1]]: rows(m[2]).filter((r) => matchConds(r, cond, args)).length }];
          }
          if ((m = q.match(/^SELECT COALESCE\(MAX\((\w+)\),\s*(-?\d+)\)(?: \+ 1)? AS (\w+) FROM (\w+)(?: WHERE (.+))?$/i))) {
            const rs = rows(m[4]).filter((r) => matchConds(r, m[5] ?? "", args));
            const vals = rs.map((r) => Number(r[m[1]])).filter(Number.isFinite);
            const base = vals.length ? Math.max(...vals) : Number(m[2]);
            return [{ [m[3]]: q.includes("+ 1") ? base + 1 : base }];
          }
          if ((m = q.match(/^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY .+?)?(?: LIMIT \d+)?$/i))) {
            const cond = (m[3] ?? "").replace(/ FOR UPDATE$/i, "");
            const rs = rows(m[2]).filter((r) => matchConds(r, cond, args));
            if (m[1].trim() === "*" || m[1].trim() === "1") return rs.map((r) => ({ ...r }));
            const cols = m[1].split(",").map((c) => c.trim());
            return rs.map((r) => Object.fromEntries(cols.map((c) => {
              const alias = c.match(/^(\w+)(?: AS (\w+))?$/i);
              return [alias[2] ?? alias[1], r[alias[1]]];
            })));
          }
          throw new Error("fakeDb all: " + q);
        },
        async run(...args) {
          let m;
          if ((m = q.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES \((.+)\)(?: ON CONFLICT \(([^)]+)\) DO UPDATE SET (.+))?$/i))) {
            const cols = m[2].split(",").map((c) => c.trim());
            const vals = m[3].split(",").map((c) => c.trim());
            const state = { i: 0 };
            const row = {};
            cols.forEach((c, i) => { row[c] = condValue(vals[i], args, state); });
            if (m[4]) {
              const keys = m[4].split(",").map((c) => c.trim());
              const ix = rows(m[1]).findIndex((r) => keys.every((k) => String(r[k]) === String(row[k])));
              if (ix >= 0) {
                for (const set of m[5].split(",").map((x) => x.trim())) {
                  const [col, val] = set.split("=").map((x) => x.trim());
                  rows(m[1])[ix][col] = val.startsWith("EXCLUDED.") ? row[val.slice(9)] : condValue(val, [], { i: 0 });
                }
                return { changes: 1 };
              }
            }
            rows(m[1]).push(row);
            return { changes: 1 };
          }
          if ((m = q.match(/^UPDATE (\w+) SET (.+?) WHERE (.+)$/i))) {
            const sets = m[2].split(",").map((c) => c.trim());
            const state = { i: 0 };
            const setVals = sets.map((c) => condValue(c.split("=").slice(1).join("="), args, state));
            const condArgs = args.slice(state.i);
            let changes = 0;
            for (const r of rows(m[1])) {
              if (matchConds(r, m[3], condArgs)) {
                sets.forEach((c, i) => { r[c.split("=")[0].trim()] = setVals[i]; });
                changes++;
              }
            }
            return { changes };
          }
          if ((m = q.match(/^DELETE FROM (\w+) WHERE (.+)$/i))) {
            const before = rows(m[1]).length;
            tables[m[1]] = rows(m[1]).filter((r) => !matchConds(r, m[2], args));
            return { changes: before - tables[m[1]].length };
          }
          throw new Error("fakeDb run: " + q);
        },
      };
    },
  };
  return db;
}

const graph = { nodes: [], edges: [], steps: [] };

// 1: spine seed key clash is scoped to the business, insert + update.
test("1: a second business can create and mark its own process tree spine", async () => {
  const db = fakeDb();
  db.tables.process_maps = [];
  const spine = "actus:process-tree";
  await maps.saveMap(db, { id: "tree-1", title: "Tree One", seedKey: spine, current: graph, entity: "Entity 1" }, null, "Admin");
  // Insert path: Entity 2 spine used to clash with Entity 1 globally.
  const second = await maps.saveMap(db, { id: "tree-2", title: "Tree Two", seedKey: spine, current: graph, entity: "Entity 2" }, null, "Admin");
  assert.equal(second.entity, "Entity 2");
  // Same business still gets exactly one spine.
  await assert.rejects(
    maps.saveMap(db, { id: "tree-1b", title: "Second", seedKey: spine, current: graph, entity: "Entity 1" }, null, "Admin"),
    /changed since you opened it/);
  // Update path: an Entity 3 branch takes the marker while other
  // businesses already hold theirs.
  await maps.saveMap(db, { id: "branch-3", title: "Branch", seedKey: null, current: graph, entity: "Entity 3" }, null, "Admin");
  const marked = await maps.saveMap(db,
    { id: "branch-3", title: "Tree Three", seedKey: spine, current: graph, entity: "Entity 3", revision: 1 },
    null, "Admin");
  assert.equal(marked.revision, 2);
  // Update path inside one business still refuses a second spine.
  await maps.saveMap(db, { id: "branch-1", title: "Branch", seedKey: null, current: graph, entity: "Entity 1" }, null, "Admin");
  await assert.rejects(maps.saveMap(db,
    { id: "branch-1", title: "Branch", seedKey: spine, current: graph, entity: "Entity 1", revision: 1 },
    null, "Admin"), /changed since you opened it/);
  assert.equal(db.tables.process_maps.filter((r) => r.seed_key === spine).length, 3);
});

// 2: baseline inventory records build artifacts and is not clean.
test("2: baseline inventory records .next and node_modules, clean false", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "actus-baseline-artifacts-"));
  try {
    fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "x", version: "0.0.1" }));
    fs.mkdirSync(path.join(tmp, ".next"), { recursive: true });
    fs.writeFileSync(path.join(tmp, ".next", "BUILD_ID"), "abc");
    fs.mkdirSync(path.join(tmp, "node_modules", "left-pad"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "node_modules", "left-pad", "index.js"), "x");
    fs.mkdirSync(path.join(tmp, "sub", "node_modules"), { recursive: true });
    const dirty = baseline.buildBaselineInventory(tmp, {});
    assert.equal(dirty.clean, false, "artifacts present means not clean");
    assert.ok(dirty.inventory.buildArtifacts.some((p) => p.startsWith(".next")), JSON.stringify(dirty.inventory.buildArtifacts));
    assert.ok(dirty.inventory.buildArtifacts.some((p) => p.startsWith("node_modules")), JSON.stringify(dirty.inventory.buildArtifacts));
    assert.ok(dirty.inventory.buildArtifacts.some((p) => p.startsWith("sub/node_modules")), JSON.stringify(dirty.inventory.buildArtifacts));
    // Inventory stays usable: artifact contents are not walked.
    assert.ok(!dirty.inventory.fileCount || dirty.inventory.fileCount <= 2);
    fs.rmSync(path.join(tmp, ".next"), { recursive: true });
    fs.rmSync(path.join(tmp, "node_modules"), { recursive: true });
    fs.rmSync(path.join(tmp, "sub"), { recursive: true });
    const clean = baseline.buildBaselineInventory(tmp, {});
    assert.deepEqual(clean.inventory.buildArtifacts, []);
    assert.equal(clean.clean, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 3: direct handoff authorization derives the holder server-side.
test("3: a non-manager cannot transfer another person's visit by naming themselves as from", async () => {
  const db = fakeDb();
  const E = "Entity 1";
  const T0 = "2026-12-16T09:00:00.000Z";
  const mgr = { id: "u-mgr", name: "Mina Manager", role: "Manager" };
  const lead = { id: "u-lead", name: "Lena Lead", role: "Staff" };
  const backup = { id: "u-backup", name: "Ben Backup", role: "Staff" };
  const other = { id: "u-other", name: "Ola Other", role: "Staff" };
  db.tables.seed_rows = [];
  for (const [i, u] of [mgr, lead, backup, other].entries()) {
    db.tables.seed_rows.push({ db_key: "users:users", id: u.id, position: i,
      cells: JSON.stringify([u.id, u.name, u.role, "2026-12-16", "Active", 50, u.id + "@example.test"]) });
    db.tables.seed_rows.push({ db_key: "users:entity-access", id: "ea-" + u.id, position: i,
      cells: JSON.stringify(["ea-" + u.id, u.name, E, E]) });
  }
  db.tables.seed_rows.push({ db_key: "users:roles-and-permissions", id: "ro0", position: 0,
    cells: JSON.stringify(["ro0", "Staff", "0", "", ""]) });
  db.tables.seed_dbs = [];
  const office = (await br.createBusinessRole(db, E, { name: "Office lead" }, mgr, T0)).role;
  await br.assignRole(db, E, { businessRoleId: office.id, userId: lead.id, kind: "primary", effectiveFrom: T0 }, mgr, T0);
  const version = await pe.publishVersion(db, E, "map-x", "current", {
    nodes: [
      { id: "n-start", kind: "start", title: "Start" },
      { id: "n-intake", kind: "task", title: "Intake", stepId: "s-intake" },
      { id: "n-end", kind: "end", title: "End" },
    ],
    edges: [{ id: "e1", from: "n-start", to: "n-intake" }, { id: "e2", from: "n-intake", to: "n-end" }],
    steps: [{ id: "s-intake", title: "Intake", businessRoleId: office.id, minutesPerRun: 30, timesPerMonth: 20, verified: true }],
  }, mgr.name);
  const run = (await pe.startRun(db, E, { versionId: version.id, linkedTitle: "Fictional job", idempotencyKey: "run-x" }, mgr, T0)).run;
  await pe.transitionRun(db, E, run.id, { action: "start-step", idempotencyKey: "k-start" }, lead, "2026-12-16T09:10:00.000Z");
  const detail = await pe.getRun(db, E, run.id);
  // The spoof: Ola names herself as from and hands Lena's visit to Ben.
  await assert.rejects(br.transferRunVisit(db, E, {
    runId: run.id, visitKey: detail.visitKey, expectedRevision: detail.revision,
    destinationUserId: backup.id, fromUserId: other.id,
    reason: "Cover.", requestId: "req-spoof",
  }, other, "2026-12-16T09:15:00.000Z"), /Only an Admin or Manager, or the person holding/);
  assert.equal((db.tables.process_run_transfers ?? []).length, 0, "spoof wrote no transfer");
  // The holder naming someone else as from is also refused.
  await assert.rejects(br.transferRunVisit(db, E, {
    runId: run.id, visitKey: detail.visitKey, expectedRevision: detail.revision,
    destinationUserId: backup.id, fromUserId: other.id,
    reason: "Cover.", requestId: "req-wrong-from",
  }, lead, "2026-12-16T09:16:00.000Z"), /person holding|from/i);
  // The actual holder can still hand off directly.
  const direct = await br.transferRunVisit(db, E, {
    runId: run.id, visitKey: detail.visitKey, expectedRevision: detail.revision,
    destinationUserId: backup.id, fromUserId: lead.id,
    reason: "Illness cover.", requestId: "req-direct",
  }, lead, "2026-12-16T09:20:00.000Z");
  assert.equal(direct.transfer.fromUserId, lead.id);
  assert.equal(direct.transfer.status, "pending-acceptance");
});

// 4: accepted holder is the work-queue claimant and sees My Day.
test("4: accepted holder replaces the original starter as claimant", () => {
  const users = [
    { id: "u-ana", name: "Ana Example", role: "Installer", email: "", active: true },
    { id: "u-ben", name: "Ben Example", role: "Office", email: "", active: true },
  ];
  const q = wq.projectWorkQueue({
    entity: "Entity 1", now: "2026-12-16T12:00:00.000Z",
    runs: [{
      id: "run-1", entity: "Entity 1", version_id: "ver-1", map_id: "map-1",
      workflow_id: "wf-1", status: "running", current_node_id: "n-install",
      linked_db_key: "", linked_record_id: "", linked_title: "",
      started_at: "2026-12-16T09:00:00.000Z", holder_user_id: "u-ben",
    }],
    versions: [{ id: "ver-1", map_id: "map-1", version_no: 1, graph: {
      nodes: [{ id: "n-install", kind: "task", title: "Install", x: 1, y: 0, stepId: "s-install" }],
      edges: [],
      steps: [{ id: "s-install", title: "Install", role: "Office", responseMinutes: 60, minutesPerRun: 90 }],
    } }],
    events: [
      { id: "ev-1", run_id: "run-1", entity: "Entity 1", node_id: "n-install", step_id: "s-install", event_type: "queued", actor: "", actor_id: "", created_at: "2026-12-16T09:00:00.000Z" },
      { id: "ev-2", run_id: "run-1", entity: "Entity 1", node_id: "n-install", step_id: "s-install", event_type: "started", actor: "Ana Example", actor_id: "u-ana", created_at: "2026-12-16T09:10:00.000Z" },
      { id: "ev-3", run_id: "run-1", entity: "Entity 1", node_id: "n-install", step_id: "s-install", event_type: "transfer-accepted", actor: "Ben Example", actor_id: "u-ben", created_at: "2026-12-16T10:00:00.000Z" },
    ],
    users,
  });
  assert.equal(q.open.length, 1);
  assert.deepEqual(q.open[0].claimant, { id: "u-ben", name: "Ben Example" });
  assert.equal(q.open[0].state, "active");
  const benDay = wq.workQueueForUser(q, { id: "u-ben", name: "Ben Example" });
  assert.equal(benDay.mine.length, 1, "replacement sees the work in My Day");
  const anaDay = wq.workQueueForUser(q, { id: "u-ana", name: "Ana Example" });
  assert.equal(anaDay.mine.length, 0, "original starter no longer claims it");
});

// 5 + 6: retainer list permission and reachable retainer-task branch.
test("5+6: retainer list loads on records:read and retainer-task branch is reachable", () => {
  const manifest = apps.retainerExceptionsManifest("Tester");
  assert.ok(manifest.permissions.includes("records:read"));
  assert.ok(!manifest.permissions.includes("approvals:request"),
    "least privilege: retainer widget never requests approvals");
  const route = read("src/app/api/widgets/route.ts");
  // The list load is a read for every app kind that shares it.
  assert.match(route, /action === "approval-list" \? \["records:read", "approvals:request"\]/);
  assert.match(route, /action === "approval-request" \? "approvals:request"/);
  assert.match(route, /action === "approval-decide" \? "approvals:decide"/);
  // retainer-task is handled outside the approval- prefix branch.
  assert.ok(route.includes('action.startsWith("approval-") || action === "retainer-task"'),
    "retainer-task enters the shared branch instead of being nested unreachable inside approval-");
  assert.ok(route.indexOf('if (action === "retainer-task")') > -1, "retainer-task handler exists");
  const widgetsTs = read("src/lib/widgets.ts");
  assert.match(widgetsTs, /WidgetPermission \| readonly WidgetPermission\[\]/,
    "bridge authorization accepts any-of permissions");
});

// 7: unique stable task id per exception; Projects preserved.
test("7: each retainer exception creates its own stable follow-up task, Projects untouched", async () => {
  const db = fakeDb();
  const cols = [["Task"], ["Status", "chip"], ["Due", "date"], ["Priority", "chip"],
    ["Assigned to"], ["Entity", "chip"], ["Custom stage"], ["Custom owner note"]];
  db.tables.seed_dbs = [{ key: "projects:tasks", cols: JSON.stringify(cols) }];
  db.tables.seed_rows = [];
  // Live-shape fixture: 6 projects, 50 tasks with custom columns.
  for (let i = 1; i <= 6; i++) {
    db.tables.seed_rows.push({ db_key: "projects:projects", id: "live-project-" + i, position: i,
      cells: JSON.stringify(["live-project-" + i, "Project " + i, "In progress", "2027-01-15", "High", "Keep", "Entity 1"]) });
  }
  for (let i = 1; i <= 50; i++) {
    db.tables.seed_rows.push({ db_key: "projects:tasks", id: "live-task-" + i, position: i,
      cells: JSON.stringify(["live-task-" + i, "Task " + i, "To do", "2027-01-15", "High", "Alex", "Entity 1", "Stage " + i, "Note " + i]) });
  }
  const before = JSON.stringify(db.tables.seed_rows);
  const manifest = apps.retainerExceptionsManifest("Tester");
  const install = { id: "install-1", slug: manifest.slug, scope: "business", ownerEmail: "", enabled: true, releaseId: "rel-1" };
  const exceptions = apps.computeRetainerExceptions({
    currency: "USD",
    agreements: [
      { id: "A-15", client: "Fictional Client A", allocationCents: 80000, currency: "USD" },
      { id: "A-16", client: "Fictional Client B", allocationCents: 80000, currency: "USD" },
    ],
    time: [
      { id: "t1", client: "Fictional Client A", agreementId: "A-15", weekStart: "2027-01-11", hours: 12, approved: true, rateCentsPerHour: 7500, currency: "USD" },
      { id: "t2", client: "Fictional Client B", agreementId: "A-16", weekStart: "2027-01-11", hours: 12, approved: true, rateCentsPerHour: 7500, currency: "USD" },
    ],
  });
  assert.equal(exceptions.length, 2);
  const beforeDenied = JSON.stringify(db.tables);
  for (const role of ["Viewer", "Contractor", "", undefined]) {
    await assert.rejects(actions.createRetainerFollowUpTask(db, {
      entity: "Entity 1", install, manifest, actor: "Reader", role,
      confirmed: true, exception: exceptions[0], idempotencyKey: exceptions[0].taskKey,
    }), /read only|no role/);
  }
  assert.equal(JSON.stringify(db.tables), beforeDenied, "no tasks or receipts on denial");
  const receipts = [];
  for (const exception of exceptions) {
    receipts.push(await actions.createRetainerFollowUpTask(db, {
      entity: "Entity 1", install, manifest, actor: "Alex Staff", role: receipts.length ? "Admin" : "Manager",
      confirmed: true, exception, idempotencyKey: exception.taskKey,
    }));
  }
  const taskIds = receipts.map((r) => r.result.taskId);
  assert.notEqual(taskIds[0], taskIds[1], "different exceptions, different task ids");
  assert.ok(receipts.every((r) => r.result.created === true));
  // Replay of the first exception returns the same stable id.
  const replay = await actions.createRetainerFollowUpTask(db, {
    entity: "Entity 1", install, manifest, actor: "Alex Staff", role: "Staff",
    confirmed: true, exception: exceptions[0], idempotencyKey: exceptions[0].taskKey,
  });
  assert.equal(replay.result.taskId, taskIds[0]);
  const tasks = db.tables.seed_rows.filter((r) => r.db_key === "projects:tasks");
  assert.equal(tasks.length, 52, "two follow-ups appended, none overwritten");
  const after = JSON.stringify(db.tables.seed_rows.slice(0, 56));
  assert.equal(after, before, "6 projects and 50 tasks with custom columns byte-identical");
});

// 8: chat requests are recorded and count toward the daily budget.
test("8: chat requests are recorded in the budget ledger, no secrets stored", async () => {
  const db = fakeDb();
  db.tables.ai_step_proposals = [
    { id: "p1", entity: "Entity 1", created_at: "2026-12-16T08:00:00.000Z" },
    { id: "p2", entity: "Entity 2", created_at: "2026-12-16T08:00:00.000Z" },
  ];
  db.tables.ai_request_log = [];
  const at = new Date("2026-12-16T12:00:00.000Z");
  assert.equal(await ai.aiRequestsToday(db, "Entity 1", at), 1);
  assert.equal(typeof ai.recordAiRequest, "function");
  await ai.recordAiRequest(db, {
    entity: "Entity 1", kind: "chat", provider: "groq",
    providerKeyId: "key-1", model: "llama-test", actor: "Alex Staff", at,
  });
  await ai.recordAiRequest(db, {
    entity: "Entity 1", kind: "chat", provider: "groq",
    providerKeyId: "key-1", model: "llama-test", actor: "Alex Staff", at,
  });
  assert.equal(await ai.aiRequestsToday(db, "Entity 1", at), 3,
    "proposal plus two chats count toward the budget");
  assert.equal(await ai.aiRequestsToday(db, "Entity 2", at), 1, "other business unaffected");
  const stored = JSON.stringify(db.tables.ai_request_log);
  assert.ok(!/secret|prompt|message|api[-_]?key(?!_id)/i.test(stored.replace(/provider_key_id/g, "")),
    "ledger stores no secret, prompt, or message: " + stored);
  const migration = read("supabase/migrations/0042_ai_request_log.sql");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS ai_request_log/);
  const ddl = migration.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  assert.doesNotMatch(ddl, /secret|prompt|message|reply/i, "no such column in the ledger table");
  const route = read("src/app/api/ai/chat/route.ts");
  assert.match(route, /recordAiRequest/);
  assert.ok(route.indexOf("checkAiBudget({") < route.indexOf("await recordAiRequest"),
    "budget is checked before the chat request is recorded and sent");
  assert.ok(route.indexOf("await recordAiRequest") < route.indexOf("chatWithProvider(provider"),
    "chat is recorded before the provider call so failures still count");
  const backupTs = read("src/lib/backup.ts");
  assert.ok(backupTs.includes("ai_request_log"), "backup carries the ledger");
});
