// Sweep seed fixes (Dec 12, 2026): the seed/data causes of the Dec 12
// bug sweep findings, pinned so they cannot regress. Covers relation
// integrity, entity scoping, line-to-document reconciliation, Demo
// completeness, date/status logic, the health seed check tolerance for
// lived-in installs, and the data-repair sweep planner (orphan demo
// retag, relation backfill, entity-access completion, research
// scoping) as a pure function.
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
const crm = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "crm.json"), "utf8"));
const custom = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "custom-columns.json"), "utf8"));

const { planSweepRepair } = await import("../src/lib/data-repair.ts");
const { checkSeed, expectedSeedCounts } = await import("../src/lib/health.ts");

const rows = (k) => seed[k].rows;
const byId = (k) => new Map(rows(k).map((r) => [r[0], r]));
const col = (k, name) => seed[k].cols.findIndex((c) => c[0] === name) + 1;
const lineTotal = (k, id) => custom.values[k].linetotal[id];

test("seed: every relation marker points at a record that exists", () => {
  const crmIds = {
    co: new Set(crm.companies.records.map((r) => r.id)),
    ct: new Set(crm.contacts.records.map((r) => r.id)),
    dl: new Set(crm.deals.records.map((r) => r.id)),
  };
  // Vertical demo records join the same CRM tables at seed time.
  for (const slug of ["agency", "restaurants"]) {
    const v = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "verticals", slug + ".json"), "utf8"));
    for (const r of v.crm.companies) crmIds.co.add(r.id);
    for (const r of v.crm.contacts) crmIds.ct.add(r.id);
    for (const r of v.crm.deals) crmIds.dl.add(r.id);
  }
  const breaks = [];
  for (const [dbKey, entry] of Object.entries(seed)) {
    for (const row of entry.rows) {
      for (const cell of row) {
        if (typeof cell !== "string" || !cell.startsWith("@")) continue;
        const crmMatch = /^@(co|ct|dl):(.+)$/.exec(cell);
        if (crmMatch) {
          if (!crmIds[crmMatch[1]].has(crmMatch[2])) breaks.push(`${dbKey} ${row[0]} -> ${cell}`);
          continue;
        }
        const sb = /^@sb:(.+):([^:]+)$/.exec(cell);
        if (sb) {
          const target = seed[sb[1]];
          if (!target || !target.rows.some((r) => r[0] === sb[2])) breaks.push(`${dbKey} ${row[0]} -> ${cell}`);
        }
      }
    }
  }
  assert.deepEqual(breaks, []);
});

test("seed: quote, order, and invoice lines reconcile to their documents", () => {
  const sumLines = (lineDb, markerCol, docId) =>
    rows(lineDb)
      .filter((r) => r[col(lineDb, markerCol)] === docId)
      .reduce((s, r) => s + lineTotal(lineDb, r[0]), 0);
  let quoteLines = 0;
  for (const q of rows("sales:quotes-and-proposals")) {
    const lines = sumLines("sales:quote-lines", "Quote", "@sb:sales:quotes-and-proposals:" + q[0]);
    quoteLines += lines;
    assert.equal(lines, q[col("sales:quotes-and-proposals", "Subtotal")], `${q[0]} lines = subtotal`);
    assert.equal(
      q[col("sales:quotes-and-proposals", "Subtotal")] + q[col("sales:quotes-and-proposals", "Tax")],
      q[col("sales:quotes-and-proposals", "Total")],
      `${q[0]} subtotal + tax = total`
    );
  }
  assert.equal(quoteLines, 78036, "quote lines total the nine quote subtotals");
  let orderLines = 0;
  for (const o of rows("sales:sales-orders")) {
    const lines = sumLines("sales:order-lines", "Order", "@sb:sales:sales-orders:" + o[0]);
    orderLines += lines;
    assert.equal(lines, o[col("sales:sales-orders", "Total")], `${o[0]} lines = total, sales tax line included`);
  }
  assert.equal(orderLines, 75606, "order lines match order totals, sales tax lines included");
  for (const inv of rows("accounting:invoices-and-payments")) {
    const lines = sumLines("accounting:invoice-lines", "Invoice", "@sb:accounting:invoices-and-payments:" + inv[0]);
    const order = byId("sales:sales-orders").get(inv[col("accounting:invoices-and-payments", "Sales order")].split(":").pop());
    assert.equal(lines, inv[col("accounting:invoices-and-payments", "Amount")], `${inv[0]} lines = invoice amount, sales tax line included`);
    assert.equal(inv[col("accounting:invoices-and-payments", "Amount")], order[col("sales:sales-orders", "Total")]);
  }
  for (const bill of rows("accounting:vendor-bills")) {
    const lines = sumLines("accounting:vendor-bill-lines", "Bill", "@sb:accounting:vendor-bills:" + bill[0]);
    assert.equal(lines, bill[col("accounting:vendor-bills", "Amount")], `${bill[0]} lines = amount`);
  }
  // Every line links a product (services included), except the sales
  // tax lines, which link nothing.
  for (const k of ["sales:quote-lines", "sales:order-lines", "accounting:invoice-lines", "accounting:vendor-bill-lines"]) {
    for (const r of rows(k)) {
      if (r[1] === "Sales tax") continue;
      assert.match(String(r[col(k, "Product")]), /^@sb:purchasing:products-and-stock:/, `${k} ${r[0]} product link`);
    }
  }
});

test("seed: operational tables are entity scoped to the Demo entity", () => {
  const scoped = [
    "sales:sales-orders", "accounting:invoices-and-payments", "accounting:vendor-bills",
    "crm:support-tickets", "hr:pay-stubs", "projects:time-tracking", "website:pages",
    "marketing:events", "sales:billing-runs", "reporting:job-costing-and-profitability",
  ];
  for (const k of scoped) {
    const idx = col(k, "Entity");
    assert.ok(idx > 0, `${k} has an Entity column`);
    for (const r of rows(k)) assert.equal(r[idx], "Entity 1", `${k} ${r[0]} tagged Entity 1`);
  }
  // Real research notes do not ship in the public Demo seed.
  assert.equal(rows("projects:research-notes").length, 0);
  // Website content is the demo site, plus the unpublished Actus ERP
  // starter draft (Dec 14, 2026) on its own draft site.
  for (const k of ["website:pages", "website:posts", "website:store-products"]) {
    for (const r of rows(k)) {
      if (r[0] === "wb-actus-home") {
        assert.equal(r[col(k, "Site")], "Actus ERP");
        assert.equal(r[col(k, "Status")], "Draft");
        continue;
      }
      assert.equal(r[col(k, "Site")], "Main site", `${k} ${r[0]} on the demo site`);
    }
  }
});

test("seed: Demo completeness for the pages that read 0 in the sweep", () => {
  assert.ok(rows("sales:billing-runs").length >= 4, "billing runs seeded");
  assert.ok(rows("reporting:job-costing-and-profitability").length >= 6, "job costing seeded");
  assert.ok(rows("reporting:client-profitability").length >= 6, "client profitability seeded");
  assert.ok(rows("accounting:bank-accounts").some((r) => r[col("accounting:bank-accounts", "Status")] === "Active"));
  const bankTotal = rows("accounting:bank-accounts").reduce((s, r) => s + r[col("accounting:bank-accounts", "Balance")], 0);
  assert.equal(bankTotal, 72256, "bank balances tie to book cash at Dec 31, 2026");
  const cf = byId("accounting:cash-flow").get("cf2");
  assert.equal(cf[col("accounting:cash-flow", "Closing cash")], 72256);
  // Entity access covers every user, admin included.
  const accessUsers = new Set(rows("users:entity-access").map((r) => r[1]));
  for (const u of rows("users:users")) assert.ok(accessUsers.has(u[1]), `entity access for ${u[1]}`);
  // Roles members sum to the user count.
  const members = rows("users:roles-and-permissions").reduce((s, r) => s + Number(r[2]), 0);
  assert.equal(members, rows("users:users").length);
});

test("seed: date and status logic is sane", () => {
  // No future Paid pay run or stub: the February 2027 run is Scheduled.
  const pay6 = byId("hr:payroll").get("pay6");
  assert.equal(pay6[col("hr:payroll", "Status")], "Scheduled");
  for (const s of rows("hr:pay-stubs")) {
    if (s[col("hr:pay-stubs", "Pay run")] === "@sb:hr:payroll:pay6") {
      assert.equal(s[col("hr:pay-stubs", "Status")], "Scheduled");
    }
  }
  // Tax: nothing Filed before its period ends, no 2027 return Filed.
  const tax = byId("accounting:tax");
  assert.equal(tax.get("tx5")[col("accounting:tax", "Status")], "In progress");
  assert.ok(tax.get("tx6")[col("accounting:tax", "Due")] > "2027-01-31");
  assert.equal(tax.get("tx8")[col("accounting:tax", "Status")], "Not started");
  // Invoice issue dates precede due dates.
  for (const inv of rows("accounting:invoices-and-payments")) {
    const issued = custom.values["accounting:invoices-and-payments"].issuedate[inv[0]];
    assert.ok(issued < inv[col("accounting:invoices-and-payments", "Due date")], `${inv[0]} issued before due`);
  }
  // No Complete review due in the future, no done onboarding task due later.
  for (const r of rows("hr:performance-reviews")) {
    if (r[col("hr:performance-reviews", "Status")] === "Complete") {
      assert.ok(r[col("hr:performance-reviews", "Due")] <= "2026-12-12", `${r[0]} complete review not future due`);
    }
  }
  for (const t of rows("hr:onboarding-tasks")) {
    if (t[col("hr:onboarding-tasks", "Done")] === "true") {
      assert.ok(t[col("hr:onboarding-tasks", "Due")] <= "2026-12-12", `${t[0]} done task not future due`);
    }
  }
  // Loyalty member-since values are real dates.
  for (const r of rows("crm:loyalty-and-rewards")) {
    assert.match(String(r[col("crm:loyalty-and-rewards", "Member since")]), /^\d{4}-\d{2}-\d{2}$/);
  }
  // E-signature statuses are single valued categories.
  const statuses = new Set(rows("sales:e-signatures-and-contracts").map((r) => r[col("sales:e-signatures-and-contracts", "Status")]));
  assert.deepEqual([...statuses].sort(), ["Awaiting signature", "Signed"]);
  // Phone Number column holds numbers.
  for (const r of rows("integrations:phone-and-sms")) assert.match(String(r[1]), /\(\d{3}\)/);
  // Multi-currency rates are real and USD values convert.
  for (const r of rows("accounting:multi-currency")) {
    const code = String(r[1]).slice(0, 3);
    if (code !== "USD") assert.notEqual(Number(r[col("accounting:multi-currency", "Rate to USD")]), 1, `${code} rate`);
    assert.ok(Number(r[col("accounting:multi-currency", "USD value")]) > 0, `${code} USD value`);
  }
  // Capacity load matches booked over capacity.
  for (const r of rows("reporting:capacity-planning")) {
    const booked = parseFloat(r[col("reporting:capacity-planning", "Booked")]);
    const capacity = parseFloat(r[col("reporting:capacity-planning", "Capacity")]);
    assert.equal(r[col("reporting:capacity-planning", "Load")], Math.round((booked / capacity) * 100) + "%");
  }
  // AI assistant rows carry answers.
  for (const r of rows("reporting:ai-assistant")) assert.ok(String(r[col("reporting:ai-assistant", "Answer")]).length > 10);
  // Global search scopes name the right module.
  const gs = byId("databases:global-search");
  assert.equal(gs.get("gs5")[col("databases:global-search", "Scope")], "Projects");
  assert.equal(gs.get("gs6")[col("databases:global-search", "Scope")], "Accounting");
  // Backup names are unique.
  const names = rows("databases:backup-and-retention").map((r) => r[1]);
  assert.equal(new Set(names).size, names.length);
  // One workspace is named This workspace.
  const workspaces = rows("users:multi-company").filter((r) => r[col("users:multi-company", "Role")] === "This workspace");
  assert.equal(workspaces.length, 1);
  assert.equal(workspaces[0][1], "Demo Company");
});

test("health: seed check tolerates a lived-in install, fails on missing seed", async () => {
  const expected = expectedSeedCounts(undefined, path.join(root, "no-such-private-dir"));
  const fake = (counts) => ({
    prepare(sql) {
      return {
        get: async () => {
          if (sql.includes("FROM seed_dbs")) return { c: counts.databases };
          if (sql.includes("FROM seed_rows")) return { c: counts.seedRows };
          if (sql.includes("FROM crm_records")) return { c: counts.crm };
          return undefined;
        },
        all: async () => [],
        run: async () => {},
      };
    },
  });
  const noPrivate = path.join(root, "no-such-private-dir");
  const livedIn = await checkSeed(
    fake({ databases: expected.databases + 3, seedRows: expected.seedRows + 240, crm: expected.crm + 18 }),
    undefined,
    noPrivate
  );
  assert.equal(livedIn.status, "warn", livedIn.detail); // Dec 19, 2026 audit: overrun warns, never passes
  const trimmed = await checkSeed(
    fake({ databases: expected.databases, seedRows: expected.seedRows - 40, crm: expected.crm - 5 }),
    undefined,
    noPrivate
  );
  assert.equal(trimmed.status, "warn", trimmed.detail); // small drift warns; verdict and expectation agree
  const missing = await checkSeed(fake({ databases: 199, seedRows: 2692, crm: 103 }), undefined, noPrivate);
  assert.equal(missing.status, "fail", missing.detail);
});

function tablesFromSeed() {
  const tables = new Map();
  for (const [k, entry] of Object.entries(seed)) {
    tables.set(k, { cols: entry.cols, rows: new Map(entry.rows.map((r) => [r[0], r.slice()])) });
  }
  const crmMap = new Map();
  for (const db of ["deals", "contacts", "companies"]) {
    crmMap.set(db, new Map(crm[db].records.map((r) => [r.id, { ...r }])));
  }
  return { tables, crmMap };
}

test("repair planner: no-op on the healthy fresh seed", () => {
  const { tables, crmMap } = tablesFromSeed();
  const plan = planSweepRepair(tables, crmMap);
  assert.equal(plan.updates.length, 0, JSON.stringify(plan.updates.slice(0, 3)));
  assert.equal(plan.inserts.length, 0);
  assert.equal(plan.crmUpdates.length, 0);
  assert.equal(plan.colUpdates.length, 0);
});

test("repair planner: orphan demo rows retag to the Demo entity", () => {
  const { tables, crmMap } = tablesFromSeed();
  // Live shape: Entity 1 deleted, Demo Company is Entity 8, BPIC Entity 2.
  const entities = tables.get("users:entities");
  entities.rows.clear();
  entities.rows.set("ent2", ["ent2", "Entity 2", "Business Process Improvement Consultant", "", "USD", "December 31", "BPIC-", "", "Active"]);
  entities.rows.set("ent8", ["ent8", "Entity 8", "Demo Company", "", "USD", "December 31", "DEMO-", "Demo checking", "Demo"]);
  // A blank relation by name and a missing entity-access row.
  const invoices = tables.get("accounting:invoices-and-payments");
  invoices.rows.get("in1")[col("accounting:invoices-and-payments", "Company")] = "Initech";
  tables.get("users:entity-access").rows.delete("ea6");
  // Real research notes present and unscoped.
  const notes = tables.get("projects:research-notes");
  notes.rows.set("note1", ["note1", "Night 1 research", "1", "Body", "2026-12-04"]);

  const plan = planSweepRepair(tables, crmMap);
  assert.ok(plan.orphanRetagged > 500, `retagged ${plan.orphanRetagged}`);
  assert.ok(plan.crmUpdates.length > 100, "CRM records retagged");
  assert.ok(plan.crmUpdates.every((u) => u.data.entity === "Entity 8"));
  const quote = plan.updates.find((u) => u.dbKey === "sales:quotes-and-proposals" && u.id === "q1");
  assert.equal(quote.cells[col("sales:quotes-and-proposals", "Entity")], "Entity 8");
  const invoice = plan.updates.find((u) => u.dbKey === "accounting:invoices-and-payments" && u.id === "in1");
  assert.equal(invoice.cells[col("accounting:invoices-and-payments", "Company")], "@co:co1");
  assert.deepEqual(plan.entityAccessAdded, ["Ed Harken"]);
  assert.equal(plan.researchScoped, 1);
  assert.equal(plan.colUpdates.length, 1);
  // Idempotent: applying the plan makes the next plan empty.
  for (const c of plan.colUpdates) tables.get(c.dbKey).cols = c.cols;
  for (const u of plan.updates) tables.get(u.dbKey).rows.set(u.id, u.cells);
  for (const i of plan.inserts) tables.get(i.dbKey).rows.set(i.id, i.cells);
  for (const u of plan.crmUpdates) crmMap.get(u.db).set(u.id, u.data);
  const again = planSweepRepair(tables, crmMap);
  assert.equal(again.updates.length, 0, JSON.stringify(again.updates.slice(0, 3)));
  assert.equal(again.inserts.length, 0);
  assert.equal(again.crmUpdates.length, 0);
});
