// Audit fix batch A (Dec 19, 2026 audit on live 21f1444), High 1-3.
//
// High 1: Doctor must never recreate a user-deleted record. The
// audit trail is the tombstone: a deleted workflow's leftover
// canvas must not spawn a fresh workflow in process-tree
// consolidation, seeded demo rows the user deleted are not
// restored, and retagging names every exact row it would move.
// High 2: audit/search results scope to the active entity by
// default; cross-entity reading is explicit (entity=all).
// High 3: Accounting Reports (and combined) default to the active
// entity only; other entities are opt-in. Anchors stay exact:
// trial balance $241,138.50, Dec P&L net $73,199, BS $133,489.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "seed.json"), "utf8"));

const audit = await import("../src/lib/audit.ts");
const tree = await import("../src/lib/process-tree.ts");
const { planSweepRepair } = await import("../src/lib/data-repair.ts");
const reports = await import("../src/lib/accounting-reports.ts");
const { trialBalance } = await import("../src/lib/accounting.ts");

const close = (a, b) => Math.abs(a - b) < 0.01;

/* ---------------- High 1: tombstones ---------------- */

const deletedWorkflowRow = [
  "au-del-1",
  'Deleted "AUDIT-DELETE Workflow Edited" from Workflows · Entity 8',
  "@sb:workflows:workflows:wf-user-1",
  "Brendan Steele",
  "2026-12-19",
  "",
];

test("High 1: audit trail remembers deletions until recreation", () => {
  const gone = audit.deletedAuditRecords([deletedWorkflowRow]);
  assert.ok(gone.keys.has("workflows:workflows|wf-user-1"));
  assert.deepEqual(gone.records, [{
    dbKey: "workflows:workflows",
    id: "wf-user-1",
    title: "AUDIT-DELETE Workflow Edited",
    entity: "Entity 8",
  }]);

  const recreated = audit.deletedAuditRecords([
    deletedWorkflowRow,
    ["au-new-1", 'Created "AUDIT-DELETE Workflow Edited" in Workflows · Entity 8',
      "@sb:workflows:workflows:wf-user-2", "Brendan Steele", "2026-12-19", ""],
  ]);
  assert.equal(recreated.records.length, 0, "recreating the title lifts the title tombstone");
  assert.ok(recreated.keys.has("workflows:workflows|wf-user-1"),
    "the deleted id itself stays tombstoned for seeded-restore checks");

  const crm = audit.deletedAuditRecords([
    ["au-del-2", 'Deleted "Acme" from Companies · Entity 8', "@co:co9", "Brendan Steele", "2026-12-19", ""],
  ]);
  assert.ok(crm.keys.has("crm:companies|co9"), "CRM markers resolve to crm:companies");
});

function orphanCanvasInput(extra = {}) {
  return {
    maps: [{
      id: "map-audit-1",
      title: "AUDIT-DELETE Workflow Edited",
      seedKey: null,
      entity: "Entity 8",
      current: { nodes: [], edges: [], steps: [] },
      legacyDesigns: [],
    }],
    treeRows: [{
      id: "map-audit-1", title: "AUDIT-DELETE Workflow Edited",
      steps: 0, owner: "", entity: "Entity 8",
    }],
    workflowRows: [],
    categories: {},
    workflowMapLinks: {},
    ...extra,
  };
}

test("High 1: consolidation never recreates a deleted workflow from its orphan canvas", () => {
  const control = tree.planProcessTreeConsolidation(orphanCanvasInput());
  assert.equal(control.workflowInserts.length, 1, "control: orphan canvas normally gets a workflow");

  const deletedWorkflows = audit.deletedAuditRecords([deletedWorkflowRow]).records;
  const plan = tree.planProcessTreeConsolidation(orphanCanvasInput({ deletedWorkflows }));
  assert.equal(plan.workflowInserts.length, 0, "deleted workflow is not recreated");
  assert.ok(!plan.items.some((i) => i.includes("AUDIT-DELETE")), "no preview item resurrects it");
  for (const spine of plan.spines) {
    assert.ok(
      !spine.graph.nodes.some((n) => n.kind === "branch"),
      "no branch is added for the deleted workflow");
  }
  assert.equal(plan.totals["Entity 8"]?.branches ?? 0, 0);

  // Same title in another business is a different record: the
  // tombstone is scoped to the business it was deleted in.
  const other = orphanCanvasInput({ deletedWorkflows });
  other.maps[0] = { ...other.maps[0], entity: "Entity 6" };
  other.treeRows[0] = { ...other.treeRows[0], entity: "Entity 6" };
  const otherPlan = tree.planProcessTreeConsolidation(other);
  assert.equal(otherPlan.workflowInserts.length, 1, "another business keeps its own workflow");
});

test("High 1: seeded demo rows the user deleted are not restored; retags are named", () => {
  const tables = new Map([
    ["users:entities", {
      cols: [["Entity"], ["Legal name"], ["Status"]],
      rows: new Map([
        ["ent8", ["ent8", "Entity 8", "Demo Company", "Demo"]],
        ["ent6", ["ent6", "Entity 6", "Actus ERP", "Active"]],
      ]),
    }],
    ["users:audit-trail", {
      cols: [["Change"], ["Record"], ["By"], ["When", "date"], ["Details"]],
      rows: new Map([
        ["au1", ["au1", 'Deleted "Seeded task two" from Tasks · Entity 8',
          "@sb:projects:tasks:t2", "Brendan Steele", "2026-12-19", ""]],
        ["au2", ["au2", 'Deleted "Deleted Co" from Companies · Entity 8',
          "@co:co-del", "Brendan Steele", "2026-12-19", ""]],
      ]),
    }],
    ["projects:tasks", {
      cols: [["Task"], ["Entity"]],
      rows: new Map([["t1", ["t1", "Orphan demo task", "Entity 1"]]]),
    }],
  ]);
  const bundle = {
    seed: {
      "projects:tasks": {
        cols: [["Task"], ["Entity"]],
        rows: [
          ["t1", "Orphan demo task", "Entity 1"],
          ["t2", "Seeded task two", "Entity 1"],
          ["t3", "Seeded task three", "Entity 1"],
        ],
      },
    },
    crm: {
      companies: {
        records: [
          { id: "co-del", name: "Deleted Co", entity: "Entity 1" },
          { id: "co-keep", name: "Kept Co", entity: "Entity 1" },
        ],
      },
    },
    verticals: [],
    customColumns: { columns: {}, values: {} },
  };
  const plan = planSweepRepair(tables, new Map(), bundle);
  const inserted = plan.inserts.map((i) => i.dbKey + "/" + i.id);
  assert.ok(!inserted.includes("projects:tasks/t2"), "user-deleted seeded row stays deleted");
  assert.ok(inserted.includes("projects:tasks/t3"), "cleanup-deleted seeded row still restores");
  assert.ok(!plan.crmInserts.some((c) => c.id === "co-del"), "user-deleted CRM record stays deleted");
  assert.ok(plan.crmInserts.some((c) => c.id === "co-keep"), "missing CRM record still restores");

  assert.deepEqual(plan.retaggedRows, [{
    dbKey: "projects:tasks",
    id: "t1",
    title: "Orphan demo task",
    from: "Entity 1",
    to: "Entity 8",
  }], "retag preview names the exact row, from and to");
});

/* ---------------- High 2: search / audit scoping ---------------- */

test("High 2: audit rows scope to the active entity", () => {
  const demoEntry = ["au1", 'Created "AUDIT-DELETE Job Postings" in Job postings · Entity 8',
    "@sb:hr:job-postings:jp1", "Brendan Steele", "2026-12-19", ""];
  const actusEntry = ["au2", 'Created "Job Postings" in Job postings · Entity 6',
    "@sb:hr:job-postings:jp2", "Brendan Steele", "2026-12-19", ""];
  assert.equal(audit.auditRowInEntity(demoEntry, "Entity 6"), false, "Demo entry out of Actus search");
  assert.equal(audit.auditRowInEntity(demoEntry, "Entity 8"), true);
  assert.equal(audit.auditRowInEntity(actusEntry, "Entity 6"), true);
  const trickyTitle = ["au3", 'Created "Entity 2 migration" in Tasks · Entity 6',
    "@sb:projects:tasks:t9", "Brendan Steele", "2026-12-19", ""];
  assert.equal(audit.auditRowInEntity(trickyTitle, "Entity 6"), true, "entity-like title text is not scope");
  assert.equal(audit.auditRowInEntity(trickyTitle, "Entity 2"), false);

  const route = fs.readFileSync(path.join(root, "src/app/api/audit/route.ts"), "utf8");
  assert.ok(route.includes("activeEntityFor"), "audit API defaults to the active entity");
  assert.ok(route.includes('entityParam === "all"'), "cross-entity audit reading is explicit entity=all");
});

/* ---------------- High 3: accounting defaults ---------------- */

function reportsInput(scope) {
  const money = (v) => (typeof v === "number" ? v : 0);
  return {
    coa: [
      ...seed["accounting:chart-of-accounts"].rows.map((r) => ({
        id: r[0], name: r[1], code: r[2], type: r[3], balance: money(r[4]), entity: r[5] || "Entity 1",
      })),
      { id: "b-cash", name: "Business checking", code: "1000", type: "Asset", balance: 0, entity: "Entity 2" },
      { id: "b-inc", name: "Sales", code: "4000", type: "Income", balance: 0, entity: "Entity 2" },
      { id: "b-exp", name: "Rent expense", code: "5200", type: "Expense", balance: 0, entity: "Entity 2" },
      { id: "b-eq", name: "Owner equity", code: "3000", type: "Equity", balance: 0, entity: "Entity 2" },
    ],
    entries: [
      ...seed["accounting:journal-entries"].rows.map((r) => ({
        id: r[0], date: r[2], entity: r[4] || "Entity 1", location: r[5] || "",
      })),
      { id: "b-je1", date: "2026-12-10", entity: "Entity 2", location: "North" },
      { id: "b-je2", date: "2026-12-11", entity: "Entity 2", location: "North" },
    ],
    lines: [
      ...seed["accounting:journal-lines"].rows.map((r) => ({
        id: r[0], entry: r[2], account: r[3], debit: money(r[4]), credit: money(r[5]),
      })),
      { id: "b-jl1", entry: "b-je1", account: "b-cash", debit: 10000, credit: 0 },
      { id: "b-jl2", entry: "b-je1", account: "b-inc", debit: 0, credit: 10000 },
      { id: "b-jl3", entry: "b-je2", account: "b-exp", debit: 4000, credit: 0 },
      { id: "b-jl4", entry: "b-je2", account: "b-cash", debit: 0, credit: 4000 },
    ],
    invoices: [], bills: [], billPayments: [], expenses: [], payments: [],
    entities: [
      { tag: "Entity 1", legalName: "Demo Company" },
      { tag: "Entity 2", legalName: "Second Company" },
    ],
    locations: [
      { id: "l1", entity: "Entity 1", name: "Fort Mill", status: "Active" },
      { id: "l2", entity: "Entity 2", name: "North", status: "Active" },
    ],
    scope,
    from: "2026-12-01",
    to: "2026-12-31",
  };
}

test("High 3: reports default to the active entity only, others opt-in, anchors exact", () => {
  const base = {
    role: "Admin",
    callerEntities: ["Entity 1"],
    allEntities: ["Entity 1", "Entity 2"],
    grants: [],
    knownLocations: [
      { id: "l1", entity: "Entity 1", name: "Fort Mill", status: "Active" },
      { id: "l2", entity: "Entity 2", name: "North", status: "Active" },
    ],
  };
  const defaultScope = reports.resolveReportScope({ ...base, activeEntity: "Entity 1" });
  assert.deepEqual(defaultScope.entities, ["Entity 1"], "no pick means active entity only, even for admin");

  const optIn = reports.resolveReportScope({
    ...base, activeEntity: "Entity 1", requestedEntities: ["Entity 1", "Entity 2"],
  });
  assert.deepEqual(optIn.entities, ["Entity 1", "Entity 2"], "explicit pick opts other entities in");

  const filterList = reports.resolveReportScope(base);
  assert.deepEqual(filterList.entities, ["Entity 1", "Entity 2"],
    "no active entity named keeps the full permitted list for filter checkboxes");

  const dec = reports.computeAccountingReports(reportsInput(defaultScope));
  assert.ok(close(dec.profitLoss.net, 73199), `Dec net anchor ${dec.profitLoss.net}`);
  assert.ok(close(dec.balanceSheet.assets, 133489), `BS anchor ${dec.balanceSheet.assets}`);
  assert.ok(!dec.columns.some((c) => c.entity === "Entity 2"), "no other-entity column by default");
  assert.ok(!dec.columns.some((c) => c.locationName === "North"), "no other-entity location by default");

  const combined = reports.computeAccountingReports(reportsInput(optIn));
  const total = combined.columns.find((c) => c.kind === "total");
  assert.ok(close(total.net, 79199), `opt-in combined net ${total.net}`);

  const coa = seed["accounting:chart-of-accounts"].rows;
  const entries = seed["accounting:journal-entries"].rows;
  const lines = seed["accounting:journal-lines"].rows;
  const byId = new Map(entries.map((e) => [e[0], e]));
  const tb = trialBalance(coa, lines, byId, "Entity 1");
  assert.ok(close(tb.debits, 241138.5) && close(tb.credits, 241138.5), "trial balance anchor");

  const route = fs.readFileSync(
    path.join(root, "src/app/api/accounting/reports/route.ts"), "utf8");
  assert.ok(route.includes("activeEntity: layoutEntity"),
    "reports route passes the active entity as the default scope");
});
