// Codex PR #56 findings (Dec 17, 2026):
// 1. A location-restricted non-admin could see other locations'
//    invoice and journal rows through server-run reports.
// 2. The Doctor starter "Pipeline by stage" report stored empty
//    filters, so Won/Lost counted in a total labeled open deals only.
// 3. Ungrouped report rows carried raw relation markers (@co:...)
//    as their display values instead of company names.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const { applyDataRepair } = await import("../src/lib/data-repair.ts");
const { runSavedSearch, displayValue, toCsv } = await import("../src/lib/saved-search.ts");
const { locationGrantsByEntity } = await import("../src/lib/company-access.ts");

test("client maps server display values, not raw markers, into report cells", () => {
  const src = fs.readFileSync(new URL("../src/app/erp/crm-app.js", import.meta.url), "utf8");
  assert.ok(src.includes("vals: row.displayValues || row.values, raws: row.values"), "report cells use display values");
});

// Fake ActusDb over in-memory tables, so the report runner logic is
// tested even where no Postgres is reachable.
function fakeDb() {
  const cols = {
    "accounting:invoices-and-payments": [["Invoice"],["Company"],["Sales order"],["Amount","money"],["Amount paid","money"],["Amount owed","money"],["Due date","date"],["Status","chip"],["Location","chip"],["Department","chip"],["Project","chip"],["Journal entry"],["Job"],["Entity","chip"]],
    "accounting:journal-entries": [["Entry"],["Date","date"],["Memo"],["Entity","chip"],["Location","chip"]],
    "accounting:journal-lines": [["Line"],["Entry"],["Account"],["Debit","money"],["Credit","money"],["Memo"]],
  };
  const tag = "Entity 6";
  const seedRows = {
    "accounting:invoices-and-payments": [
      ["inv-fm","INV-1","@co:co-pr56","",200,0,200,"2026-12-20","Sent","Fort Mill","","","","",tag],
      ["inv-rm","INV-2","@co:co-pr56","",700,0,700,"2026-12-20","Sent","Remote","","","","",tag],
      ["inv-blank","INV-3","@co:co-pr56","",900,0,900,"2026-12-20","Sent","","","","","",tag],
    ],
    "accounting:journal-entries": [
      ["je-fm","JE-FM","2026-12-03","Fort Mill entry",tag,"Fort Mill"],
      ["je-rm","JE-RM","2026-12-03","Remote entry",tag,"Remote"],
    ],
    "accounting:journal-lines": [
      ["jl-fm","JE-FM line","je-fm","ac1",200,0,""],
      ["jl-rm","JE-RM line","je-rm","ac1",700,0,""],
    ],
  };
  const crm = {
    companies: [{ id: "co-pr56", name: "Pr56 Fixture Company", entity: tag }],
    deals: [
      { id: "dl-open", name: "Open deal", company: "@co:co-pr56", stage: "Proposal", value: 100, entity: tag },
      { id: "dl-won", name: "Won deal", company: "@co:co-pr56", stage: "Won", value: 1000, entity: tag },
      { id: "dl-lost", name: "Lost deal", company: "@co:co-pr56", stage: "Lost", value: 500, entity: tag },
    ],
  };
  return {
    prepare(sql) {
      return {
        async get(...args) {
          if (sql.includes("FROM seed_dbs")) return cols[args[0]] ? { key: args[0], cols: JSON.stringify(cols[args[0]]) } : undefined;
          if (sql.includes("FROM crm_records")) {
            const rec = (crm[args[0]] || []).find((r) => r.id === args[1]);
            return rec ? { data: JSON.stringify(rec) } : undefined;
          }
          if (sql.includes("FROM seed_rows")) {
            const row = (seedRows[args[0]] || []).find((r) => r[0] === args[1]);
            return row ? { cells: JSON.stringify(row) } : undefined;
          }
          return undefined;
        },
        async all(...args) {
          if (sql.includes("FROM custom_cols") || sql.includes("FROM custom_values")) return [];
          if (sql.includes("FROM crm_records")) return (crm[args[0]] || []).map((r) => ({ data: JSON.stringify(r) }));
          if (sql.includes("FROM seed_rows")) return (seedRows[args[0]] || []).map((r) => ({ id: r[0], cells: JSON.stringify(r) }));
          return [];
        },
        async run() { return { changes: 0 }; },
      };
    },
  };
}

test("report runner: location grants narrow rows, display values resolve, pipeline excludes closed", async () => {
  const db = fakeDb();
  const tag = "Entity 6";
  const grants = locationGrantsByEntity("Manager", [{ entity: tag, locationName: "Fort Mill" }]);
  const inv = await runSavedSearch(db, { dbKey: "accounting:invoices-and-payments", filters: [] }, undefined, [], tag, grants);
  assert.deepEqual(inv.rows.map((r) => r.id), ["inv-fm"]);
  assert.equal(inv.moneyTotals.c3, 200);
  const entries = await runSavedSearch(db, { dbKey: "accounting:journal-entries", filters: [] }, undefined, [], tag, grants);
  assert.deepEqual(entries.rows.map((r) => r.id), ["je-fm"]);
  const lines = await runSavedSearch(db, { dbKey: "accounting:journal-lines", filters: [] }, undefined, [], tag, grants);
  assert.deepEqual(lines.rows.map((r) => r.id), ["jl-fm"]);
  const open = await runSavedSearch(db, { dbKey: "accounting:invoices-and-payments", filters: [] }, undefined, [], tag, null);
  assert.equal(open.rows.length, 3);
  const companyCol = inv.cols.find((c) => c.label === "Company");
  assert.equal(inv.rows[0].values[companyCol.id], "@co:co-pr56");
  assert.equal(inv.rows[0].displayValues[companyCol.id], "Pr56 Fixture Company");
  const pipe = await runSavedSearch(db, {
    dbKey: "crm:deals", groupBy: "stage", metric: "sum:value",
    filters: [{ colId: "stage", op: "is_not", value: "Won" }, { colId: "stage", op: "is_not", value: "Lost" }],
  }, undefined, [], tag);
  assert.equal(pipe.total, 100);
  assert.deepEqual(pipe.rows.map((r) => r.id), ["dl-open"]);
});

test("location grants, starter pipeline exclusions, and relation display in server reports", async (t) => {
  const found = await findLivePostgres();
  if (!found) return t.skip("needs PostgreSQL");
  const { admin, url } = found;
  const scratch = await setupMigratedScratchDb(admin, url, "actus_pr56", () => {});
  t.after(async () => {
    await admin.query('DROP DATABASE IF EXISTS "' + scratch.dbName + '" WITH (FORCE)');
    await admin.end();
  });
  process.env.DATABASE_URL = scratch.url;
  const { getDb } = await import("../src/lib/db.ts");
  const db = getDb();
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(db);
  const put = (key, row) =>
    db.prepare("INSERT INTO seed_rows (db_key,id,cells,position) VALUES (?,?,?,900) ON CONFLICT (db_key,id) DO UPDATE SET cells=excluded.cells")
      .run(key, row[0], JSON.stringify(row));
  const tag = "Entity 6";
  await db.prepare("DELETE FROM seed_rows WHERE db_key='users:entities'").run();
  await put("users:entities", ["ent6", tag, "Actus ERP", "", "USD", "", "", "Active"]);
  await put("users:entities", ["ent8", "Entity 8", "Demo Company", "", "USD", "", "", "Demo"]);

  // Brendan's shape: 6 projects, 50 tasks, custom task columns.
  for (let i = 0; i < 6; i++) await put("projects:projects", ["launch" + i, "Phase " + i, "", "Planning", "2027-01-31", "", "", 500, tag]);
  for (const label of ["Project", "Instructions"]) {
    await db.prepare("INSERT INTO custom_cols (db_key,col_id,label,type,multi,position) VALUES ('projects:tasks',?,?, 'text',0,20) ON CONFLICT DO NOTHING").run("launch" + label, label);
  }
  for (let i = 0; i < 50; i++) {
    await put("projects:tasks", ["todo" + i, "Next step " + i, "Planning", "2027-01-15", "High", "Owner", tag]);
    for (const label of ["Project", "Instructions"]) {
      await db.prepare("INSERT INTO custom_values (db_key,col_id,row_id,value) VALUES ('projects:tasks',?,?,?) ON CONFLICT DO NOTHING")
        .run("launch" + label, "todo" + i, JSON.stringify(label + i));
    }
  }
  const snapshot = async () => JSON.stringify(await Promise.all([
    db.prepare("SELECT * FROM seed_rows WHERE db_key IN ('projects:projects','projects:tasks') AND cells LIKE '%Entity 6%' ORDER BY id").all(),
    db.prepare("SELECT * FROM custom_cols WHERE db_key='projects:tasks' AND col_id LIKE 'launch%' ORDER BY col_id").all(),
    db.prepare("SELECT * FROM custom_values WHERE db_key='projects:tasks' AND row_id LIKE 'todo%' ORDER BY col_id,row_id").all(),
  ]));
  const before = await snapshot();
  assert.deepEqual(JSON.parse(before).map((a) => a.length), [56, 2, 100]);

  // Finding 2 setup: Doctor creates the starter reports for Entity 6.
  const preview = await applyDataRepair(db, { dryRun: true });
  assert.ok(preview.changed);
  const repaired = await applyDataRepair(db, { previewToken: preview.previewToken });
  assert.deepEqual(repaired.remaining, []);
  assert.equal(await snapshot(), before, "6 projects / 50 tasks / custom columns preserved");
  const reports = await db.prepare("SELECT id,name,definition FROM saved_searches WHERE kind='report' AND entity=?").all(tag);
  const pipeline = reports.find((r) => r.name === "Pipeline by stage");
  assert.ok(pipeline, "starter pipeline report exists");
  const pipelineDef = JSON.parse(pipeline.definition);
  assert.deepEqual(pipelineDef.filters, [
    { colId: "stage", op: "is_not", value: "Won" },
    { colId: "stage", op: "is_not", value: "Lost" },
  ]);

  const legacy = { ...pipelineDef, filters: [] };
  for (const [name, def] of [["All deals", legacy], [pipeline.name, {...legacy, metric:"count"}], [pipeline.name, {...legacy, columns:["stage"]}]]) {
    const definition = JSON.stringify(def);
    await db.prepare("UPDATE saved_searches SET name=?,definition=? WHERE id=?").run(name, definition, pipeline.id);
    const check = await applyDataRepair(db, {dryRun:true});
    assert.equal(check.changed, false, "owner-edited report is outside the plan");
    assert.equal((await db.prepare("SELECT definition FROM saved_searches WHERE id=?").get(pipeline.id)).definition, definition);
  }
  await db.prepare("UPDATE saved_searches SET name=?,definition=? WHERE id=?").run(pipeline.name, JSON.stringify(legacy), pipeline.id);
  const upgrade = await applyDataRepair(db, {dryRun:true});
  assert.equal(upgrade.changed, true);
  assert.deepEqual((await applyDataRepair(db, {previewToken:upgrade.previewToken})).remaining, []);
  assert.deepEqual(JSON.parse((await db.prepare("SELECT definition FROM saved_searches WHERE id=?").get(pipeline.id)).definition), pipelineDef);

  // Deals for Entity 6: one open, one Won, one Lost.
  const deal = (id, stage, value) =>
    db.prepare("INSERT INTO crm_records (db,id,data,position) VALUES ('deals',?,?,900) ON CONFLICT (db,id) DO UPDATE SET data=excluded.data")
      .run(id, JSON.stringify({ id, name: "Deal " + id, company: "@co:co-pr56", stage, value, entity: tag, location: "Fort Mill" }));
  await db.prepare("INSERT INTO crm_records (db,id,data,position) VALUES ('companies','co-pr56',?,900) ON CONFLICT (db,id) DO UPDATE SET data=excluded.data")
    .run(JSON.stringify({ id: "co-pr56", name: "Pr56 Fixture Company", entity: tag }));
  await deal("dl-open", "Proposal", 100);
  await deal("dl-won", "Won", 1000);
  await deal("dl-lost", "Lost", 500);
  const pipe = await runSavedSearch(db, pipelineDef, undefined, [], tag);
  assert.equal(pipe.total, 100, "open deals only in the pipeline total");
  assert.deepEqual(pipe.groups.map((g) => g.label), ["Proposal"]);
  assert.deepEqual(pipe.rows.map((r) => r.id), ["dl-open"]);
  // CSV path reads the same result rows, so closed deals stay out.
  const csvRows = [];
  for (const r of pipe.rows) {
    const row = [];
    for (const c of pipe.cols) row.push(await displayValue(db, r.values[c.id], tag));
    csvRows.push(row);
  }
  const csv = toCsv(pipe.cols.map((c) => c.label), csvRows);
  assert.match(csv, /Deal dl-open/);
  assert.doesNotMatch(csv, /dl-won|dl-lost/);

  // Finding 1 + 3 setup: invoices and journal rows in two locations
  // plus a blank-location invoice, all in Entity 6.
  const invoice = (id, location, amount) =>
    put("accounting:invoices-and-payments",
      [id, "INV-" + id, "@co:co-pr56", "", amount, 0, amount, "2026-12-20", "Sent", location, "", "", "", "", tag]);
  await invoice("inv-fm", "Fort Mill", 200);
  await invoice("inv-rm", "Remote", 700);
  await invoice("inv-blank", "", 900);
  await put("accounting:journal-entries", ["je-fm", "JE-FM", "2026-12-03", "Fort Mill entry", tag, "Fort Mill"]);
  await put("accounting:journal-entries", ["je-rm", "JE-RM", "2026-12-03", "Remote entry", tag, "Remote"]);
  await put("accounting:journal-lines", ["jl-fm", "JE-FM line", "je-fm", "ac1", 200, 0, ""]);
  await put("accounting:journal-lines", ["jl-rm", "JE-RM line", "je-rm", "ac1", 700, 0, ""]);

  const grants = locationGrantsByEntity("Manager", [{ entity: tag, locationName: "Fort Mill" }]);
  assert.ok(grants);
  const invDef = { dbKey: "accounting:invoices-and-payments", filters: [] };
  const restricted = await runSavedSearch(db, invDef, undefined, [], tag, grants);
  assert.deepEqual(restricted.rows.map((r) => r.id), ["inv-fm"], "other locations' invoices hidden");
  assert.equal(restricted.moneyTotals.c3, 200);
  const entries = await runSavedSearch(db, { dbKey: "accounting:journal-entries", filters: [] }, undefined, [], tag, grants);
  assert.deepEqual(entries.rows.map((r) => r.id), ["je-fm"], "other locations' journal entries hidden");
  const lines = await runSavedSearch(db, { dbKey: "accounting:journal-lines", filters: [] }, undefined, [], tag, grants);
  assert.deepEqual(lines.rows.map((r) => r.id), ["jl-fm"], "journal lines follow their entry's location");
  // Unrestricted (Admin / no grants) still sees everything in the business.
  const open = await runSavedSearch(db, invDef, undefined, [], tag, null);
  assert.deepEqual(open.rows.map((r) => r.id).sort(), ["inv-blank", "inv-fm", "inv-rm"]);

  // Finding 3: ungrouped rows carry resolved display values while the
  // raw values stay raw for money math and CSV resolution.
  const companyCol = restricted.cols.find((c) => c.label === "Company");
  assert.equal(restricted.rows[0].values[companyCol.id], "@co:co-pr56");
  assert.equal(restricted.rows[0].displayValues[companyCol.id], "Pr56 Fixture Company");
  assert.ok(!JSON.stringify(restricted.rows.map((r) => r.displayValues)).includes("@co:"));
});
