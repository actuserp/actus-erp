// R01 business roles + R02 departure handoff (Dec 16, 2026).
// HANDOFF fixture: 6 projects and 50 tasks that must survive every
// handoff untouched, a departing/ill lead, a named backup, two
// competing managers, retries, an outside-business refusal, and a
// paused run. The in-memory DB implements the prepare shapes the
// libraries use, with snapshot rollback for withTransaction.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const br = await import("../src/lib/business-roles.ts");
const pe = await import("../src/lib/process-execution.ts");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

function fakeDb() {
  const tables = {};
  const rows = (t) => (tables[t] ??= []);
  const db = {
    tables,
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
          if (q.includes("json_array_elements_text")) {
            const table = q.match(/FROM (\w+)/)[1];
            const ids = new Set(JSON.parse(args[1]));
            return rows(table).filter(r => r.entity === args[0] &&
              ids.has(table === "process_step_events" ? r.run_id : r.id) &&
              (table !== "process_run_transfers" || ["pending-acceptance", "escalated"].includes(r.status)) &&
              (table !== "process_step_events" || ["queued", "reopened"].includes(r.event_type)));
          }
          let m;
          if ((m = q.match(/SELECT COALESCE\(MAX\((\w+)\),\s*(-?\d+)\) AS (\w+) FROM (\w+) WHERE (.+)$/))) {
            const conds = m[5].split(" AND ").map((c) => c.split("=")[0].trim());
            const rs = rows(m[4]).filter((r) => conds.every((c, i) => String(r[c]) === String(args[i])));
            const vals = rs.map((r) => Number(r[m[1]])).filter(Number.isFinite);
            return [{ [m[3]]: vals.length ? Math.max(...vals) : Number(m[2]) }];
          }
          if ((m = q.match(/SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY .+)?$/))) {
            const condText = (m[3] ?? "").replace(/ FOR UPDATE$/, "");
            const conds = condText ? condText.split(" AND ").map((c) => c.split("=")[0].trim()) : [];
            const rs = rows(m[2]).filter((r) => conds.every((c, i) => String(r[c]) === String(args[i])));
            if (m[1].trim() === "*") return rs.map((r) => ({ ...r }));
            const cols = m[1].split(",").map((c) => c.trim());
            return rs.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]])));
          }
          throw new Error("fakeDb all: " + q);
        },
        async run(...args) {
          let m;
          if ((m = q.match(/INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)(?: ON CONFLICT \(([^)]+)\) DO UPDATE SET (.+))?$/))) {
            const cols = m[2].split(",").map((c) => c.trim());
            const row = {};
            cols.forEach((c, i) => { row[c] = args[i]; });
            if (m[4]) {
              const keys = m[4].split(",").map((c) => c.trim());
              const ix = rows(m[1]).findIndex((r) => keys.every((k) => String(r[k]) === String(row[k])));
              if (ix >= 0) {
                for (const set of m[5].split(",").map((x) => x.trim())) {
                  const [col, val] = set.split("=").map((x) => x.trim());
                  rows(m[1])[ix][col] = val.startsWith("EXCLUDED.") ? row[val.slice(9)] : val;
                }
                return { changes: 1 };
              }
            }
            rows(m[1]).push(row);
            return { changes: 1 };
          }
          if ((m = q.match(/UPDATE (\w+) SET (.+?) WHERE (.+)$/))) {
            const sets = m[2].split(",").map((c) => c.trim());
            const conds = m[3].split(" AND ").map((c) => c.trim());
            let ai = 0;
            const setVals = sets.map((c) => {
              const v = c.split("=").slice(1).join("=").trim();
              return v === "?" ? args[ai++] : v.replace(/^'|'$/g, "");
            });
            const condVals = conds.map((c) => {
              const v = c.split("=").slice(1).join("=").trim();
              return v === "?" ? args[ai++] : v.replace(/^'|'$/g, "");
            });
            let changes = 0;
            for (const r of rows(m[1])) {
              if (conds.every((c, i) => String(r[c.split("=")[0].trim()]) === String(condVals[i]))) {
                sets.forEach((c, i) => { r[c.split("=")[0].trim()] = setVals[i]; });
                changes++;
              }
            }
            return { changes };
          }
          if ((m = q.match(/DELETE FROM (\w+) WHERE (.+)$/))) {
            const conds = m[2].split(" AND ").map((c) => c.split("=")[0].trim());
            tables[m[1]] = rows(m[1]).filter((r) => !conds.every((c, i) => String(r[c]) === String(args[i])));
            return { changes: 1 };
          }
          throw new Error("fakeDb run: " + q);
        },
      };
    },
  };
  return db;
}

const E = "Entity 1";
const T0 = "2026-12-16T09:00:00.000Z";
const mgr = { id: "u-mgr", name: "Mina Manager", role: "Manager" };
const mgr2 = { id: "u-mgr2", name: "Marco Manager", role: "Manager" };
const lead = { id: "u-lead", name: "Lena Lead", role: "Staff" };
const backup = { id: "u-backup", name: "Ben Backup", role: "Staff" };
const other = { id: "u-other", name: "Ola Other", role: "Staff" };
const viewer = { id: "u-viewer", name: "Vic Viewer", role: "Viewer" };

function seedFixture(db) {
  const users = [
    ["u-mgr", "Mina Manager", "Manager"], ["u-mgr2", "Marco Manager", "Manager"],
    ["u-lead", "Lena Lead", "Staff"], ["u-backup", "Ben Backup", "Staff"],
    ["u-other", "Ola Other", "Staff"], ["u-viewer", "Vic Viewer", "Viewer"],
    ["u-field", "Fred Field", "Field lead"], ["u-out", "Omar Outsider", "Staff"],
  ];
  db.tables.seed_rows = [];
  users.forEach(([id, name, role], i) => {
    db.tables.seed_rows.push({ db_key: "users:users", id, position: i,
      cells: JSON.stringify([id, name, role, "2026-12-16", "Active", 50, id + "@example.test"]) });
    db.tables.seed_rows.push({ db_key: "users:entity-access", id: "ea-" + id, position: i,
      cells: JSON.stringify(["ea-" + id, name, id === "u-out" ? "Entity 2" : E, id === "u-out" ? "Entity 2" : E]) });
  });
  ["Admin", "Manager", "Staff", "Viewer", "Field lead"].forEach((name, i) => {
    db.tables.seed_rows.push({ db_key: "users:roles-and-permissions", id: "ro" + i, position: i,
      cells: JSON.stringify(["ro" + i, name, "0", "", ""]) });
  });
  // HANDOFF fixture: 6 projects, 50 tasks. Handoffs must preserve them.
  for (let i = 1; i <= 6; i++) {
    db.tables.seed_rows.push({ db_key: "projects:projects", id: "pj" + i, position: i,
      cells: JSON.stringify(["pj" + i, "Project " + i, "", "In progress", "2027-01-01", "", "", 1000, E]) });
  }
  for (let i = 1; i <= 50; i++) {
    const assigned = i <= 3 ? "Lena Lead" : i % 2 ? "Ben Backup" : "Ola Other";
    db.tables.seed_rows.push({ db_key: "projects:tasks", id: "t" + i, position: i,
      cells: JSON.stringify(["t" + i, "Task " + i, i % 5 === 0 ? "Done" : "To do",
        i === 1 ? "2026-12-01" : "2026-12-20", "High", assigned, E]) });
  }
  db.tables.seed_rows.push({ db_key: "workflows:approval-workflows", id: "ap1", position: 1,
    cells: JSON.stringify(["ap1", "Quote discount", "Discount", "Lena Lead", "Pending", "2026-12-20", E]) });
  db.tables.seed_dbs = [
    { key: "projects:tasks", cols: JSON.stringify([["Task"], ["Status", "chip"], ["Due", "date"], ["Priority", "chip"], ["Assigned to"], ["Entity"]]) },
    { key: "workflows:approval-workflows", cols: JSON.stringify([["Request"], ["Type", "chip"], ["Approver"], ["Status", "chip"], ["Due", "date"], ["Entity", "chip"]]) },
  ];
}

test("migration 0037, route refusal, backup, and Roles view wiring", () => {
  const migration = read("supabase", "migrations", "0037_business_roles_handoff.sql");
  for (const marker of ["business_roles", "role_assignments", "process_run_transfers",
    "notification_outbox", "UNIQUE (entity, request_id)", "holder_user_id", "revision"]) {
    assert.ok(migration.includes(marker), "migration carries " + marker);
  }
  const route = read("src", "app", "api", "business-roles", "route.ts");
  assert.match(route, /session\.entities\.includes\(entity\)/);
  assert.match(route, /You do not have access to that business/);
  const backupTs = read("src", "lib", "backup.ts");
  for (const table of ["business_roles", "role_assignments", "process_run_transfers", "notification_outbox"]) {
    assert.ok(backupTs.includes(table), "backup carries " + table);
  }
  const subpages = JSON.parse(read("seed-data", "subpages.json"));
  assert.ok(subpages.hr.some((s) => s.key === "business-roles"), "HR carries Business roles");
  const clientJs = read("src", "app", "erp", "crm-app.js");
  assert.match(clientJs, /dbKey === "hr:business-roles"\) \{ renderBusinessRoles\(\); return; \}/);
  assert.ok(clientJs.includes('data-step-field="businessRoleId"'), "step editor names the job by id");
  // Seed projects/tasks are untouched by this build.
  const seed = JSON.parse(read("seed-data", "seed.json"));
  assert.equal(seed["projects:projects"].rows.length, 8);
  assert.equal(seed["projects:tasks"].rows.length, 12);
});

test("pure interval, allocation, and legacy mapping rules", () => {
  assert.equal(br.intervalsOverlap("2026-01-01", "2026-02-01", "2026-02-01", ""), false, "touching endpoints hand over cleanly");
  assert.equal(br.intervalsOverlap("2026-01-01", "", "2026-02-01", ""), true);
  const report = br.allocationReport([
    { userId: "a", allocationPercent: 80, effectiveFrom: "2026-01-01", effectiveTo: "" },
    { userId: "a", allocationPercent: 40, effectiveFrom: "2026-01-01", effectiveTo: "" },
    { userId: "b", allocationPercent: 50, effectiveFrom: "2026-01-01", effectiveTo: "2026-01-15" },
  ], "2026-02-01");
  assert.equal(report[0].totalPercent, 120);
  assert.equal(report[0].overCapacity, true);
  assert.equal(report.length, 1, "ended assignment no longer counts");
  const roles = [
    { id: "r1", name: "Office lead", status: "active" },
    { id: "r2", name: "Field lead", status: "active" },
  ];
  assert.equal(br.mapLegacyStepRole({ role: "Office lead" }, roles, ["Staff"]).status, "mapped");
  assert.equal(br.mapLegacyStepRole({ role: "Field lead" }, roles, ["Field lead"]).status, "ambiguous");
  assert.equal(br.mapLegacyStepRole({ role: "Wizard" }, roles, []).status, "unmapped");
  assert.equal(br.mapLegacyStepRole({ role: "Wizard", businessRoleId: "r1" }, roles, []).status, "by-id");
});

test("HANDOFF: departure, illness return, competing managers, retry, paused", async () => {
  const db = fakeDb();
  seedFixture(db);

  // R01: roles separate from permission roles.
  await assert.rejects(br.createBusinessRole(db, E, { name: "Nope" }, viewer, T0), /Admin or Manager/);
  const office = (await br.createBusinessRole(db, E, { name: "Office lead", description: "Owns intake." }, mgr, T0)).role;
  const estimator = (await br.createBusinessRole(db, E, { name: "Estimator" }, mgr, T0)).role;
  const field = await br.createBusinessRole(db, E, { name: "Field lead" }, mgr, T0);
  assert.equal(field.nameMatchesPermissionRole, true, "same name as a permission role is flagged");
  const dispatch = (await br.createBusinessRole(db, E, { name: "Dispatch" }, mgr, T0)).role;
  await assert.rejects(br.createBusinessRole(db, E, { name: "office LEAD" }, mgr, T0), /already exists/);

  const leadOffice = await br.assignRole(db, E, {
    businessRoleId: office.id, userId: lead.id, kind: "primary",
    effectiveFrom: T0, allocationPercent: 80, reason: "Hired into the job",
  }, mgr, T0);
  assert.equal(leadOffice.user.permissionRole, "Staff");
  await br.assignRole(db, E, {
    businessRoleId: office.id, userId: backup.id, kind: "backup",
    effectiveFrom: T0, allocationPercent: 20,
  }, mgr, T0);
  const leadEst = await br.assignRole(db, E, {
    businessRoleId: estimator.id, userId: lead.id, kind: "primary",
    effectiveFrom: T0, allocationPercent: 40,
  }, mgr, T0);
  assert.equal(leadEst.allocationTotalPercent, 120);
  assert.equal(leadEst.overCapacity, true, "over-capacity is reported, not refused");
  await assert.rejects(br.assignRole(db, E, {
    businessRoleId: office.id, userId: lead.id, kind: "backup", effectiveFrom: T0,
  }, mgr, T0), /already holds/);
  await assert.rejects(br.assignRole(db, E, {
    businessRoleId: estimator.id, userId: other.id, kind: "primary", effectiveFrom: T0,
  }, mgr, T0), /already has a primary occupant/);
  await assert.rejects(br.assignRole(db, E, {
    businessRoleId: dispatch.id, userId: "u-out", kind: "primary", effectiveFrom: T0,
  }, mgr, T0), /not an active user in this business/, "outside-business assignment refused");
  // A Viewer holding a job gains no permission.
  await br.assignRole(db, E, {
    businessRoleId: estimator.id, userId: viewer.id, kind: "backup",
    effectiveFrom: T0, allocationPercent: 10,
  }, mgr, T0);
  const usersAfter = await pe.listProcessUsers(db, E);
  assert.equal(usersAfter.find((u) => u.id === viewer.id).role, "Viewer");
  // Touching endpoint: estimator primary hands over on Jan 1.
  await br.endAssignment(db, E, leadEst.assignment.id,
    { effectiveTo: "2027-01-01T00:00:00.000Z", reason: "Departure" }, mgr, T0);
  await br.assignRole(db, E, {
    businessRoleId: estimator.id, userId: other.id, kind: "primary",
    effectiveFrom: "2027-01-01T00:00:00.000Z", allocationPercent: 60,
  }, mgr, T0);
  await assert.rejects(br.updateBusinessRole(db, E, office.id, { status: "archived" }, mgr, T0),
    /End the current and future assignments first/);

  // Publish a graph whose steps name jobs by id.
  const graph = {
    nodes: [
      { id: "n-start", kind: "start", title: "Start" },
      { id: "n-intake", kind: "task", title: "Intake", stepId: "s-intake" },
      { id: "n-approve", kind: "task", title: "Approve quote", stepId: "s-approve" },
      { id: "n-end", kind: "end", title: "End" },
    ],
    edges: [
      { id: "e1", from: "n-start", to: "n-intake" },
      { id: "e2", from: "n-intake", to: "n-approve" },
      { id: "e3", from: "n-approve", to: "n-end" },
    ],
    steps: [
      { id: "s-intake", title: "Intake", businessRoleId: office.id, backupBusinessRoleId: estimator.id,
        responseMinutes: 60, minutesPerRun: 30, timesPerMonth: 20, sopId: "sop-intake", sopVersion: "v2", verified: true },
      { id: "s-approve", title: "Approve quote", businessRoleId: estimator.id,
        minutesPerRun: 15, timesPerMonth: 20, verified: true },
    ],
  };
  const version = await pe.publishVersion(db, E, "map-handoff", "current", graph, mgr.name);
  const start = async (key, at) => (await pe.startRun(db, E,
    { versionId: version.id, linkedTitle: "Job " + key, idempotencyKey: key }, mgr, at)).run;

  // Roles view: occupant, backup, vacancy coverage task once, draft.
  const view1 = await br.rolesView(db, E, T0, { ensureCoverageTasks: true, actor: mgr });
  const officeView = view1.roles.find((r) => r.role.id === office.id);
  assert.equal(officeView.occupant.name, "Lena Lead");
  assert.deepEqual(officeView.backups.map((b) => b.name), ["Ben Backup"]);
  assert.equal(officeView.steps.length, 1);
  const dispatchView = view1.roles.find((r) => r.role.id === dispatch.id);
  assert.equal(dispatchView.vacant, true);
  assert.ok(dispatchView.coverageTask, "vacancy coverage task created");
  const view2 = await br.rolesView(db, E, T0, { ensureCoverageTasks: true, actor: mgr });
  assert.equal(view2.roles.find((r) => r.role.id === dispatch.id).coverageTask.id,
    dispatchView.coverageTask.id, "coverage task is not duplicated");
  assert.ok(view1.overCapacity.some((r) => r.userName === "Lena Lead" && r.totalPercent === 120));
  const draft = await br.jobDescriptionDraft(db, E, office.id, T0);
  assert.equal(draft.status, "draft");
  assert.equal(draft.responsibilities[0].title, "Intake");
  assert.deepEqual(draft.sopChecklist.map((x) => x.sopId), ["sop-intake"]);

  // Legacy ownership: mapped, ambiguous, vacant job.
  const mapped = await pe.resolveStepOwnership(db, E, { id: "x", title: "X", role: "Office lead" });
  assert.equal(mapped.legacyMapping, "mapped");
  assert.deepEqual(mapped.queueMemberIds, [lead.id]);
  const ambiguous = await pe.resolveStepOwnership(db, E, { id: "x", title: "X", role: "Field lead" });
  assert.equal(ambiguous.legacyMapping, "ambiguous");
  const vacantOwn = await pe.resolveStepOwnership(db, E, { id: "x", title: "X", businessRoleId: dispatch.id });
  assert.equal(pe.actorMayTakeStep(mgr, vacantOwn, false), false, "vacant job queue belongs to nobody");

  // Run 1: departure preview, transfer, retry, competing manager.
  const run1 = await start("run-1", T0);
  const preview = await br.departurePreview(db, E, lead.id, T0);
  assert.equal(preview.queued.length, 1);
  assert.equal(preview.queued[0].runId, run1.id);
  assert.equal(preview.queued[0].eligible[0].userId, backup.id, "backup ranks first");
  assert.equal(preview.tasks.length, 3);
  assert.equal(preview.approvals.length, 1);
  assert.ok(preview.gaps.some((g) => g.kind === "no-backup" && /Estimator/.test(g.detail)) === false,
    "estimator has a backup occupant");
  assert.equal(preview.capacity.allocationPercent, 120);
  await assert.rejects(br.departurePreview(db, E, "u-out", T0), /not a user in this business/);

  const item = preview.queued[0];
  const transferInput = {
    runId: run1.id, visitKey: item.visitKey, expectedRevision: item.revision,
    destinationUserId: backup.id, fromUserId: lead.id,
    reason: "Illness: Lena is out this week.", requestId: "req-illness-1",
  };
  const moved = await br.transferRunVisit(db, E, transferInput, mgr, "2026-12-16T10:00:00.000Z");
  assert.equal(moved.transfer.status, "pending-acceptance");
  const pending = () => br.pendingHandoffs(db, E, backup.id);
  const expected = await pending();
  assert.deepEqual(expected.map(t => t.id), [moved.transfer.id]);
  const outbox = db.tables.notification_outbox;
  const original = outbox.find(n => n.recipient_user_id === backup.id && n.kind === "handoff-acceptance");
  const payload = JSON.parse(original.payload_json);
  const invalid = ["{", "", "null", "42", "[]", "{}", '"legacy"',
    ...[{ transferId: payload.transferId }, { ...payload, transferId: 42 },
      { ...payload, transferId: "bad\u0000id" }, { ...payload, gap: "no-backup" },
      { ...payload, runId: "wrong" }, { ...payload, visitKey: "stale" }].map(p => JSON.stringify(p))];
  const extra = invalid.map(payload_json => ({ ...original, subject: "invalid", payload_json }));
  outbox.unshift(...extra);
  outbox.push({ ...original, subject: "duplicate" });
  assert.deepEqual(await pending(), expected, "bad and duplicate notices cannot mask the valid handoff");
  outbox.splice(0, extra.length);
  outbox.pop();
  assert.deepEqual(await br.pendingHandoffs(db, "Entity 2", backup.id), []);
  const retry = await br.transferRunVisit(db, E, transferInput, mgr, "2026-12-16T10:01:00.000Z");
  assert.equal(retry.duplicate, true);
  assert.equal(retry.transfer.id, moved.transfer.id);
  assert.equal(db.tables.process_run_transfers.length, 1, "retry created no second transfer");
  assert.equal(db.tables.notification_outbox.filter((o) => o.kind === "handoff-acceptance").length, 1);
  await assert.rejects(br.transferRunVisit(db, E,
    { ...transferInput, destinationUserId: other.id }, mgr, T0), /different transfer/);
  await assert.rejects(br.transferRunVisit(db, E, {
    ...transferInput, requestId: "req-competing", destinationUserId: other.id,
  }, mgr2, T0), /changed since the preview|already has a handoff/,
  "competing manager loses on revision or pending handoff");
  await assert.rejects(br.transferRunVisit(db, "Entity 2", {
    ...transferInput, requestId: "req-outside",
  }, mgr, T0), /not found for this business/, "outside-business transfer refused");

  // Pending acceptance blocks both sides; SOP ack gates acceptance.
  await assert.rejects(pe.transitionRun(db, E, run1.id,
    { action: "start-step", idempotencyKey: "k-early" }, backup, "2026-12-16T10:05:00.000Z"),
  /waiting for its new holder to accept/);
  await assert.rejects(br.acceptTransfer(db, E,
    { transferId: moved.transfer.id }, backup, "2026-12-16T10:06:00.000Z"),
  /Acknowledge SOP sop-intake version v2/);
  const accepted = await br.acceptTransfer(db, E,
    { transferId: moved.transfer.id, sopAcknowledged: true }, backup, "2026-12-16T10:07:00.000Z");
  assert.equal(accepted.transfer.status, "accepted");
  assert.ok(!(await pending()).some(t=>t.id === moved.transfer.id));
  const acceptRetry = await br.acceptTransfer(db, E,
    { transferId: moved.transfer.id, sopAcknowledged: true }, backup, "2026-12-16T10:08:00.000Z");
  assert.equal(acceptRetry.duplicate, true);
  await pe.transitionRun(db, E, run1.id,
    { action: "start-step", idempotencyKey: "k-start-1" }, backup, "2026-12-16T10:10:00.000Z");
  const atApprove = await pe.transitionRun(db, E, run1.id,
    { action: "complete-step", idempotencyKey: "k-complete-1" }, backup, "2026-12-16T10:40:00.000Z");
  assert.equal(atApprove.currentStep.id, "s-approve");
  const eventTypes = atApprove.events.map((e) => e.event_type);
  assert.ok(eventTypes.includes("transferred") && eventTypes.includes("transfer-accepted"));
  assert.equal(eventTypes.filter((t) => t === "queued").length, 2, "acceptance wrote no new queued event");

  // Separation of duties on the approval visit, then a clean handoff.
  await assert.rejects(br.transferRunVisit(db, E, {
    runId: run1.id, visitKey: atApprove.visitKey, expectedRevision: atApprove.revision,
    destinationUserId: mgr.id, fromUserId: lead.id,
    reason: "Departure.", requestId: "req-sod",
  }, mgr2, "2026-12-16T11:00:00.000Z"), /Separation of duties/);
  const approveMove = await br.transferRunVisit(db, E, {
    runId: run1.id, visitKey: atApprove.visitKey, expectedRevision: atApprove.revision,
    destinationUserId: other.id, fromUserId: lead.id,
    reason: "Departure: Lena leaves Friday.", requestId: "req-approve-1",
  }, mgr, "2026-12-16T11:01:00.000Z");
  await br.acceptTransfer(db, E, { transferId: approveMove.transfer.id }, other, "2026-12-16T11:02:00.000Z");
  await pe.transitionRun(db, E, run1.id,
    { action: "start-step", idempotencyKey: "k-start-2" }, other, "2026-12-16T11:03:00.000Z");
  const done1 = await pe.transitionRun(db, E, run1.id,
    { action: "complete-step", idempotencyKey: "k-complete-2" }, other, "2026-12-16T11:20:00.000Z");
  assert.equal(done1.run.status, "completed");

  // Run 2: paused visit transfers and stays paused; original
  // started event and elapsed handling survive the replacement.
  const run2 = await start("run-2", "2026-12-16T09:00:00.000Z");
  await pe.ackSop(db, E, "sop-intake", "v2", lead);
  await pe.transitionRun(db, E, run2.id,
    { action: "start-step", idempotencyKey: "k2-start" }, lead, "2026-12-16T09:10:00.000Z");
  await pe.transitionRun(db, E, run2.id,
    { action: "pause", idempotencyKey: "k2-pause" }, lead, "2026-12-16T09:20:00.000Z");
  const pausedPreview = await br.departurePreview(db, E, lead.id, "2026-12-16T09:30:00.000Z");
  assert.equal(pausedPreview.paused.length, 1);
  const pausedItem = pausedPreview.paused[0];
  const pausedMove = await br.transferRunVisit(db, E, {
    runId: run2.id, visitKey: pausedItem.visitKey, expectedRevision: pausedItem.revision,
    destinationUserId: backup.id, fromUserId: lead.id,
    reason: "Illness while paused.", requestId: "req-paused-1",
  }, mgr, "2026-12-16T09:31:00.000Z");
  await br.acceptTransfer(db, E,
    { transferId: pausedMove.transfer.id, sopAcknowledged: true }, backup, "2026-12-16T09:32:00.000Z");
  const stillPaused = await pe.getRun(db, E, run2.id);
  assert.equal(stillPaused.run.status, "paused", "acceptance does not resume a paused run");
  await pe.transitionRun(db, E, run2.id,
    { action: "resume", idempotencyKey: "k2-resume" }, backup, "2026-12-16T10:10:00.000Z");
  const done2 = await pe.transitionRun(db, E, run2.id,
    { action: "complete-step", idempotencyKey: "k2-complete" }, backup, "2026-12-16T10:40:00.000Z");
  const intakeTiming = done2.timing.find((t) => t.nodeId === "n-intake");
  assert.equal(intakeTiming.handlingMinutes, 90,
    "elapsed handling counts from Lena's original start, through the handoff");
  assert.ok(done2.events.some((e) => e.event_type === "started" && e.actor_id === lead.id),
    "original history preserved");

  // Run 3: illness cover, then return transfers it back.
  const run3 = await start("run-3", "2026-12-17T09:00:00.000Z");
  const detail3 = await pe.getRun(db, E, run3.id);
  const cover = await br.transferRunVisit(db, E, {
    runId: run3.id, visitKey: detail3.visitKey, expectedRevision: detail3.revision,
    destinationUserId: backup.id, fromUserId: lead.id,
    reason: "Illness cover.", requestId: "req-cover-3",
  }, mgr, "2026-12-17T09:05:00.000Z");
  await br.acceptTransfer(db, E,
    { transferId: cover.transfer.id, sopAcknowledged: true }, backup, "2026-12-17T09:06:00.000Z");
  const detail3b = await pe.getRun(db, E, run3.id);
  const back = await br.transferRunVisit(db, E, {
    runId: run3.id, visitKey: detail3b.visitKey, expectedRevision: detail3b.revision,
    destinationUserId: lead.id, fromUserId: backup.id,
    reason: "Return from illness.", requestId: "req-return-3",
  }, mgr, "2026-12-18T09:00:00.000Z");
  await br.acceptTransfer(db, E,
    { transferId: back.transfer.id, sopAcknowledged: true }, lead, "2026-12-18T09:01:00.000Z");
  await pe.transitionRun(db, E, run3.id,
    { action: "start-step", idempotencyKey: "k3-start" }, lead, "2026-12-18T09:05:00.000Z");

  // Run 4: unclaimed handoff escalates to the backup.
  const run4 = await start("run-4", "2026-12-17T09:00:00.000Z");
  const detail4 = await pe.getRun(db, E, run4.id);
  const unclaimed = await br.transferRunVisit(db, E, {
    runId: run4.id, visitKey: detail4.visitKey, expectedRevision: detail4.revision,
    destinationUserId: other.id, fromUserId: lead.id,
    reason: "Departure.", requestId: "req-unclaimed-4", acceptByMinutes: 30,
  }, mgr, "2026-12-17T09:05:00.000Z");
  const esc = await br.escalateUnclaimedTransfers(db, E, "2026-12-17T09:40:00.000Z");
  assert.equal(esc.escalated.length, 1);
  assert.ok(esc.escalated[0].recipients.includes(backup.id), "backup is escalated to");
  assert.ok(db.tables.notification_outbox.some((o) =>
    o.kind === "handoff-escalated" && o.recipient_user_id === backup.id));
  const escAccept = await br.acceptTransfer(db, E,
    { transferId: unclaimed.transfer.id, sopAcknowledged: true }, backup, "2026-12-17T09:45:00.000Z");
  assert.equal(escAccept.transfer.status, "accepted");

  // Run 5: direct handoff by the holder, no manager needed.
  const run5 = await start("run-5", "2026-12-17T10:00:00.000Z");
  const detail5 = await pe.getRun(db, E, run5.id);
  const direct = await br.transferRunVisit(db, E, {
    runId: run5.id, visitKey: detail5.visitKey, expectedRevision: detail5.revision,
    destinationBusinessRoleId: estimator.id, fromUserId: lead.id,
    reason: "Direct handoff to the estimator queue.", requestId: "req-direct-5",
  }, lead, "2026-12-17T10:05:00.000Z");
  assert.equal(direct.transfer.destinationBusinessRoleId, estimator.id);
  await assert.rejects(br.transferRunVisit(db, E, {
    runId: run5.id, visitKey: detail5.visitKey, expectedRevision: detail5.revision + 1,
    destinationUserId: other.id, fromUserId: lead.id,
    reason: "Pull it to myself.", requestId: "req-pull-5",
  }, other, "2026-12-17T10:06:00.000Z"), /Only an Admin or Manager|already has a handoff/);

  // Approvals and tasks hand over directly, idempotently.
  const apMove = await br.reassignApproval(db, E, {
    approvalId: "ap1", toUserId: backup.id, reason: "Departure.", requestId: "req-ap-1",
  }, mgr, T0);
  assert.equal(apMove.toName, "Ben Backup");
  const apRetry = await br.reassignApproval(db, E, {
    approvalId: "ap1", toUserId: backup.id, reason: "Departure.", requestId: "req-ap-1",
  }, mgr, T0).catch((err) => err);
  assert.ok(apRetry instanceof Error || apRetry.duplicate,
    "approval retry is duplicate or already-moved, never a second move");
  const taskMove = await br.reassignTask(db, E, {
    taskId: "t1", toUserId: other.id, reason: "Illness.", requestId: "req-task-1",
  }, lead, T0);
  assert.equal(taskMove.from, "Lena Lead");

  // Archive a vacant role; fixture projects/tasks all preserved.
  await br.updateBusinessRole(db, E, dispatch.id, { status: "archived" }, mgr, T0);
  const projectIds = db.tables.seed_rows.filter((r) => r.db_key === "projects:projects").map((r) => r.id);
  assert.deepEqual(projectIds, ["pj1", "pj2", "pj3", "pj4", "pj5", "pj6"]);
  const taskIds = db.tables.seed_rows.filter((r) => r.db_key === "projects:tasks").map((r) => r.id);
  for (let i = 1; i <= 50; i++) assert.ok(taskIds.includes("t" + i), "task t" + i + " preserved");
  assert.equal(taskIds.length, 52, "only vacancy coverage tasks were added (Dispatch and Field lead)");
});
