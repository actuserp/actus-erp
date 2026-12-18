// W01 widget contract, W02 three requests three applications,
// W03 private install and team adoption (Dec 16, 2026).
// Fictional fixture data only, from the WIDGETS acceptance shape:
// supplier invoices 99999 / 100000 / 100001 cents, retainer
// agreement A-15, week 2027-01-11, 12 approved + 3 pending hours
// at 7500 cents/hour, allocation 80000, cost 90000, margin -10000.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

process.env.ACTUS_WIDGET_SIGNING_SECRET =
  process.env.ACTUS_WIDGET_SIGNING_SECRET || "test-only-widget-signing-key-0123456789abcdef";

const widgets = await import("../src/lib/widgets.ts");
const contract = await import("../src/lib/widget-contract.ts");
const apps = await import("../src/lib/widget-apps.ts");
const actions = await import("../src/lib/widget-actions.ts");
const runtime = await import("../src/lib/widget-runtime.ts");

/* ---------------- W01 contract ---------------- */

test("W01: v1 packages still validate, sign, and pin unchanged", () => {
  for (const manifest of widgets.BUILTIN_WIDGETS) {
    assert.equal(manifest.manifestVersion, undefined);
    const checked = widgets.validateManifest(manifest);
    assert.equal(checked.ok, true, manifest.slug);
    assert.equal(widgets.verifyManifestSignature(checked.manifest, widgets.signManifest(checked.manifest)), true);
    assert.match(widgets.widgetReleaseId(checked.manifest, ""), new RegExp(`^${manifest.slug}@${manifest.version}#library:`));
  }
});

test("W01: schema, catalog, and validator come from one allowlist", () => {
  const schema = contract.widgetManifestJsonSchema();
  assert.deepEqual(schema.properties.dataSources.items.properties.kind.enum, [...contract.WIDGET_SOURCE_KINDS]);
  assert.deepEqual(schema.properties.actions.items.properties.kind.enum, [...contract.WIDGET_ACTION_KINDS]);
  const catalog = contract.widgetCapabilityCatalog();
  assert.deepEqual(catalog.actionKinds, contract.WIDGET_ACTION_KINDS);
  assert.equal(catalog.customCode.status, "disabled-pending-review");
  assert.match(catalog.customCode.uiNote, /not available yet/);
});

test("W01: detailed errors carry field paths; unknown actions explain", () => {
  const bad = {
    manifestVersion: 2, slug: "bad-app", name: "Bad", version: "1.0.0",
    category: "Finance", permissions: ["network:none"], parentKey: "",
    blocks: [{ type: "heading", title: "Bad" }],
    dataSources: [{
      id: "invoices", kind: "supplier-invoices", binding: "supplierInvoices",
      fields: ["id", "total"], operations: ["list", "delete"],
      filter: { all: [{ field: "amountCents", op: "gt", value: 100000 }, { field: "nope", op: "eq", value: 1 }] },
    }],
    actions: [{ id: "pay", kind: "payment:send" }],
    apiKey: "should-not-be-here",
  };
  const errors = contract.validateWidgetContract(bad);
  const paths = errors.map((e) => e.path);
  assert.ok(paths.includes("dataSources[0].fields[1]"), paths.join(","));
  assert.ok(paths.includes("dataSources[0].operations[1]"));
  assert.ok(paths.includes("dataSources[0].filter.all[1].field"));
  assert.ok(paths.includes("actions[0].kind"));
  assert.ok(paths.includes("apiKey"));
  assert.match(errors.find((e) => e.path === "actions[0].kind").message, /not supported.*task:create/);
  assert.equal(widgets.validateManifest(bad).ok, false);
});

test("W01: example package validates and previews offline via CLI", () => {
  const out = execFileSync(process.execPath, [
    "scripts/widget-cli.mjs", "preview",
    "examples/widget-package/widget.json",
    "examples/widget-package/sample-records.json",
  ], { cwd: root, encoding: "utf8" });
  assert.match(out, /Valid: invoice-review-example 1\.0\.0/);
  assert.match(out, /1 matching record/);
  assert.match(out, /100001/);
  assert.doesNotMatch(out, /99999|100000,/);
  const manifest = JSON.parse(read("examples/widget-package/widget.json"));
  assert.equal(widgets.validateManifest(manifest).ok, true);
  assert.match(read("examples/widget-package/README.md"), /coding agent/);
});

test("W01: conditions, pagination, sort, aggregate preview", () => {
  const source = apps.invoiceReviewManifest("Tester").dataSources[0];
  const sample = [99999, 100000, 100001].map((amountCents, i) => ({
    id: "inv-" + i, title: "INV-" + i, supplier: "Fictional", status: "Open",
    due: "2027-01-20", amountCents, currency: "USD",
  }));
  const preview = contract.previewWidgetSource(source, sample);
  assert.equal(preview.total, 1);
  assert.equal(preview.rows[0].amountCents, 100001);
  assert.equal(contract.evaluateWidgetCondition(
    { any: [{ field: "status", op: "eq", value: "Paid" }, { field: "amountCents", op: "gte", value: 100000 }] },
    sample[1]), true);
});

/* ---------------- W02 three applications ---------------- */

test("W02: three requests produce three different manifests", () => {
  const dispatch = widgets.draftWidgetFromPrompt(
    "Dispatch approval: staff request, a Dispatcher reviews eligible orders", "Tester");
  const invoice = widgets.draftWidgetFromPrompt(
    "Invoice review for supplier invoices over $1,000 to an Accounting Reviewer", "Tester");
  const retainer = widgets.draftWidgetFromPrompt(
    "Retainer exceptions: weekly margin from approved hours by client agreement", "Tester");
  assert.equal(dispatch.slug, "dispatch-approval");
  assert.equal(invoice.slug, "invoice-review");
  assert.equal(retainer.slug, "retainer-exceptions");
  for (const m of [dispatch, invoice, retainer]) {
    assert.equal(m.manifestVersion, 2);
    assert.equal(widgets.validateManifest(m).ok, true, m.slug + JSON.stringify(widgets.validateManifest(m).errors || []));
  }
  assert.equal(dispatch.dataSources[0].kind, "sales-orders");
  assert.equal(invoice.dataSources[0].kind, "supplier-invoices");
  assert.deepEqual(retainer.dataSources.map((s) => s.kind), ["retainer-time", "retainer-agreements"]);
  assert.equal(invoice.blocks.find((b) => b.type === "record-queue").thresholdCents, 100000);
  assert.ok(!invoice.blocks.some((b) => b.sourceDb === "sales:sales-orders"), "never substitutes sales orders");
  assert.ok(retainer.actions.some((a) => a.kind === "task:create"));
  assert.ok(!invoice.actions.some((a) => a.kind === "workflow:start"), "invoice review starts no workflow, pays nothing");
});

test("W02: proposal shows data, roles, actions, costs, unsupported", () => {
  const proposal = apps.proposeWidgetFromPrompt(
    "Invoice review over $1,000 and pay it by email", "Tester");
  assert.equal(proposal.mode, "deterministic-template");
  assert.equal(proposal.requiresHumanInstallApproval, true);
  assert.ok(proposal.data[0].includes("supplierInvoices"));
  assert.deepEqual(proposal.roles, ["Accounting Reviewer"]);
  assert.match(proposal.costs, /offline/);
  assert.ok(proposal.unsupported.some((u) => /payment/i.test(u)));
  assert.ok(!JSON.stringify(proposal.manifest).match(/api[-_]?key/i));
});

test("W02: invoice threshold is strict greater-than in minor units", () => {
  const invoices = [99999, 100000, 100001].map((amountCents, i) => ({
    id: "inv-" + i, title: "INV-" + i, supplier: "Fictional Supplier",
    status: "Open", due: "2027-01-20", amountCents, currency: "USD", entity: "Entity 1",
  }));
  const over = apps.invoicesOverThreshold(invoices, {
    thresholdCents: 100000, currency: "USD", entity: "Entity 1",
  });
  assert.deepEqual(over.map((i) => i.amountCents), [100001]);
  assert.equal(apps.invoicesOverThreshold(
    [{ ...invoices[2], currency: "EUR" }], { thresholdCents: 100000, currency: "USD", entity: "Entity 1" }
  ).length, 0, "business currency only");
});

test("W02: retainer fixture math, unapproved excluded, flags raised", () => {
  const exceptions = apps.computeRetainerExceptions({
    currency: "USD",
    agreements: [{ id: "A-15", client: "Fictional Client", allocationCents: 80000, currency: "USD" }],
    time: [
      { id: "t1", client: "Fictional Client", agreementId: "A-15", weekStart: "2027-01-11", hours: 12, approved: true, rateCentsPerHour: 7500, currency: "USD" },
      { id: "t2", client: "Fictional Client", agreementId: "A-15", weekStart: "2027-01-11", hours: 3, approved: false, rateCentsPerHour: 7500, currency: "USD" },
      { id: "t3", client: "Fictional Client", agreementId: "A-99", weekStart: "2027-01-11", hours: 1, approved: true, rateCentsPerHour: null, currency: "" },
    ],
  });
  const main = exceptions.find((e) => e.agreementId === "A-15");
  assert.equal(main.approvedHours, 12);
  assert.equal(main.allocationCents, 80000);
  assert.equal(main.laborCostCents, 90000);
  assert.equal(main.marginCents, -10000);
  assert.match(main.sourceLink, /A-15/);
  const flagged = exceptions.find((e) => e.agreementId === "A-99");
  assert.ok(flagged.flags.some((f) => /Missing labor rate/.test(f)));
  assert.ok(flagged.flags.some((f) => /currency missing/.test(f)));
  assert.ok(flagged.flags.some((f) => /No matching/.test(f)));
});

/* ---------------- W03 adoption rules ---------------- */

test("W03: placement rules, library grouping, adoption, removal, dry run", () => {
  const nodes = [
    { id: "tab-a", entity: "Entity 1", parentId: "tab-b", kind: "custom", visible: true },
    { id: "tab-b", entity: "Entity 1", parentId: "", kind: "custom", visible: false },
    { id: "tab-other", entity: "Entity 2", parentId: "", kind: "custom", visible: true },
    { id: "post-type", entity: "Entity 1", parentId: "website", kind: "website-post-type", visible: true },
  ];
  const parents = ["crm", "website", "workflows"];
  assert.equal(contract.validateWidgetPlacement({ entity: "Entity 1", tabId: "w1", parentId: "", nodes, builtinParents: parents }).ok, true);
  assert.deepEqual(
    contract.validateWidgetPlacement({ entity: "Entity 1", tabId: "w1", parentId: "tab-b", nodes, builtinParents: parents }),
    { ok: true, hiddenParent: true }, "hidden parent keeps children");
  assert.equal(contract.validateWidgetPlacement({ entity: "Entity 1", tabId: "tab-b", parentId: "tab-a", nodes, builtinParents: parents }).ok, false, "cycle refused");
  assert.equal(contract.validateWidgetPlacement({ entity: "Entity 1", tabId: "w1", parentId: "tab-other", nodes, builtinParents: parents }).ok, false, "cross-business refused");
  assert.equal(contract.validateWidgetPlacement({ entity: "Entity 1", tabId: "w1", parentId: "post-type", nodes, builtinParents: parents }).ok, false, "post types stay in Website");

  const grouped = contract.groupMyLibrary({
    entity: "Entity 1", userKey: "alex@example.com", hasDraft: true,
    packages: [
      { slug: "core-app", status: "approved", tier: "core", ownerEntity: "", createdBy: "Actus" },
      { slug: "mine", status: "private", tier: "private", ownerEntity: "Entity 1", createdBy: "Alex" },
      { slug: "theirs", status: "private", tier: "private", ownerEntity: "Entity 2", createdBy: "Blake" },
      { slug: "pending-app", status: "pending-review", tier: "community", ownerEntity: "", createdBy: "Alex" },
    ],
    installs: [
      { slug: "mine", scope: "user", ownerEmail: "alex@example.com" },
      { slug: "mine", scope: "user", ownerEmail: "blake@example.com" },
      { slug: "core-app", scope: "business", ownerEmail: "" },
    ],
  });
  assert.deepEqual(grouped.drafts, ["private-draft"]);
  assert.deepEqual(grouped.personal, ["mine"]);
  assert.deepEqual(grouped.business, ["core-app"]);
  assert.ok(grouped.discoverable.includes("core-app") && grouped.discoverable.includes("mine"));
  assert.ok(!grouped.discoverable.includes("theirs") && !grouped.discoverable.includes("pending-app"));

  assert.equal(contract.planTeamAdoption({ actorRole: "Staff", managerAuthorized: true }).ok, false);
  assert.equal(contract.planTeamAdoption({ actorRole: "Manager", managerAuthorized: false }).ok, false);
  assert.deepEqual(
    contract.planTeamAdoption({ actorRole: "Manager", managerAuthorized: true }),
    { ok: true, freshStore: true, migratePersonal: false });
  assert.equal(contract.planTeamAdoption({
    actorRole: "Manager", managerAuthorized: true, migratePersonalData: true,
  }).ok, false, "personal migration needs review");
  assert.equal(contract.isTeamQueue({ scope: "user" }, {}), false);
  assert.equal(contract.isTeamQueue({ scope: "business" }, {}), true);
  assert.equal(contract.isTeamQueue({ scope: "user" }, { teamQueue: true }), true);

  assert.deepEqual(contract.planWidgetRemoval("cancel", false), { ok: true, remove: false, deleteData: false });
  assert.deepEqual(contract.planWidgetRemoval("remove-keep-data", false), { ok: true, remove: true, deleteData: false });
  assert.equal(contract.planWidgetRemoval("remove-delete-data", false).ok, false);
  assert.deepEqual(contract.planWidgetRemoval("remove-delete-data", true), { ok: true, remove: true, deleteData: true });

  const v1 = apps.invoiceReviewManifest("Tester");
  const drySame = contract.widgetMigrationDryRun(v1, v1);
  assert.equal(drySame.compatible, true, "rollback preserves data");
  const dryRemoved = contract.widgetMigrationDryRun(v1, { ...v1, dataSources: [] });
  assert.equal(dryRemoved.compatible, false);

  const sanitized = contract.sanitizeWidgetForCommunity({
    ...v1, aiPrompt: "private prompt", customerId: "c1", nested: { apiKey: "k", keep: 1 },
  });
  assert.equal(sanitized.aiPrompt, undefined);
  assert.equal(sanitized.customerId, undefined);
  assert.deepEqual(sanitized.nested, { keep: 1 });
  assert.equal(sanitized.dataSources[0].binding, "supplierInvoices", "binding slot survives, IDs do not");
});

test("W03: page and API expose My Library, adoption, bindings, modes", () => {
  const page = read("src/app/widgets/page.tsx");
  for (const label of ["My Library", "Remove and keep data", "Remove and delete data",
    "Custom code beyond the declarative manifest is not available yet",
    "fresh team store", "never substitute another record type"]) {
    assert.ok(page.includes(label), label);
  }
  const route = read("src/app/api/widgets/route.ts");
  for (const label of ['case "contract"', 'case "proposal"', 'case "binding-save"',
    'case "adopt-team"', 'case "community-package"', "sanitizeWidgetForCommunity",
    "planTeamAdoption", "groupMyLibrary", "actorBusinessRoles"]) {
    assert.ok(route.includes(label), label);
  }
  const migration = read("supabase/migrations/0039_widget_contract.sql");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS widget_install_bindings/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS widget_action_receipts/);
  const doc = runtime.widgetDocument(apps.retainerExceptionsManifest("Tester"));
  assert.match(doc, /Retainer margin by client and week/);
  assert.match(doc, /data-retainer-task|drawExceptions/);
});

/* ---------------- live Postgres ---------------- */

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("w01-w03-widgets: no live Postgres reachable; live tests skipped.");

let db = null;
let scratchDbName = null;
if (live) {
  const scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_w01w03", (m) =>
    console.log("w01w03: " + m));
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  const dbMod = await import("../src/lib/db.ts");
  db = dbMod.getDb();
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(db);
}

test.after(async () => {
  if (found && scratchDbName) {
    await found.admin.query(`DROP DATABASE IF EXISTS "${scratchDbName}" WITH (FORCE)`).catch(() => {});
    await found.admin.end().catch(() => {});
  }
});

async function makeSourceDb(key, cols, rows) {
  await db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, 'custom', ?, ?)")
    .run(key, key.split(":")[1], JSON.stringify(cols.map((c) => [c])));
  for (const [i, row] of rows.entries()) {
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
      .run(key, row[0], JSON.stringify(row), i + 1);
  }
}

async function installApp(manifest, scope, ownerEmail, actor) {
  const pkg = await widgets.submitWidgetPackage(db, manifest, actor, {
    tier: "private", ownerEntity: "Entity 1", status: "private",
  });
  const { install } = await widgets.installWidget(db, {
    entity: "Entity 1", slug: pkg.manifest.slug, scope, ownerEmail, actor,
    releaseId: pkg.releaseId,
  });
  return { pkg, install };
}

test("W02 live: invoice binding step, threshold queue, reviewer decides once, no payment", { skip: !live }, async () => {
  const projectsBefore = await db.prepare(
    "SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = 'projects:projects'").get();
  const { pkg, install } = await installApp(
    { ...apps.invoiceReviewManifest("Tester"), slug: "invoice-review-live" },
    "business", "", "Mia Manager");

  // No binding: binding step, never sales orders.
  const unbound = await actions.listInvoiceReview(db, { entity: "Entity 1", install, manifest: pkg.manifest });
  assert.match(unbound.bindingRequired, /Bind a supplier invoice source/);
  assert.match(unbound.bindingRequired, /never substituted/);
  assert.equal(unbound.invoices.length, 0);

  await makeSourceDb("custom:supplier-invoices",
    ["Invoice", "Supplier", "Status", "Due date", "Amount cents", "Currency", "Entity"],
    [
      ["sinv-1", "SINV-1", "Fictional Supplier A", "Open", "2027-01-20", 99999, "USD", "Entity 1"],
      ["sinv-2", "SINV-2", "Fictional Supplier B", "Open", "2027-01-21", 100000, "USD", "Entity 1"],
      ["sinv-3", "SINV-3", "Fictional Supplier C", "Open", "2027-01-22", 100001, "USD", "Entity 1"],
    ]);
  const binding = await actions.saveWidgetBinding(db, {
    entity: "Entity 1", install, manifest: pkg.manifest, actor: "Mia Manager",
    bindingKey: "supplierInvoices", sourceDb: "custom:supplier-invoices",
    config: { currency: "USD", amountUnit: "cents" },
  });
  assert.equal(binding.revision, 1);
  await assert.rejects(actions.saveWidgetBinding(db, {
    entity: "Entity 1", install, manifest: pkg.manifest, actor: "Mia Manager",
    bindingKey: "supplierInvoices", sourceDb: "custom:supplier-invoices",
    config: { fields: { amountCents: "Nope" } },
  }), /not in custom:supplier-invoices/);

  const listed = await actions.listInvoiceReview(db, { entity: "Entity 1", install, manifest: pkg.manifest });
  assert.deepEqual(listed.invoices.map((i) => i.amountCents), [100001]);

  const req = await actions.requestWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg.manifest,
    actor: "Alex Staff", role: "Staff", orderId: "sinv-3", idempotencyKey: "inv-req-1",
  });
  // Requester cannot decide; a non-reviewer cannot decide.
  await assert.rejects(actions.decideWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg.manifest,
    actor: "Alex Staff", role: "Finance", actorRoles: ["Accounting Reviewer"],
    approvalId: req.approvalId, approve: true,
  }), /someone else must decide/);
  await assert.rejects(actions.decideWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg.manifest,
    actor: "Blake Staff", role: "Staff", approvalId: req.approvalId, approve: true,
  }), /Accounting Reviewer/);
  const decided = await actions.decideWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg.manifest,
    actor: "Jules Reviewer", role: "Staff", actorRoles: ["Accounting Reviewer"],
    approvalId: req.approvalId, approve: true,
  });
  assert.equal(decided.status, "approved");
  assert.equal(decided.runId, "", "no workflow, no payment");
  const again = await actions.decideWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg.manifest,
    actor: "Jules Reviewer", role: "Staff", actorRoles: ["Accounting Reviewer"],
    approvalId: req.approvalId, approve: true,
  });
  assert.equal(again.decided, false, "decided exactly once");

  const projectsAfter = await db.prepare(
    "SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = 'projects:projects'").get();
  assert.equal(projectsAfter.c, projectsBefore.c, "projects preserved");
});

test("W02 fourth package: scoped idle claims, confirmation, permission and retry", { skip: !live }, async () => {
  const manifest = JSON.parse(read("examples/warranty-inspections/widget.json"));
  const {pkg,install} = await installApp(manifest, "business", "", "Mia Manager");
  const input = {entity:"Entity 1", install, manifest:pkg.manifest, role:"Manager", actor:"Mia Manager", confirmed:true, recordId:"wr-old"};
  assert.match((await actions.listFollowUps(db,input)).bindingRequired,/Last activity/);
  const key = "crm:warranty-and-returns";
  await db.prepare("INSERT INTO custom_cols (db_key,col_id,label,type,multi,position) VALUES (?, 'activity', 'Last activity', 'date', 0, 22)").run(key);
  for(const [id,status,entity,days] of [["wr-old","Open","Entity 1",3],["wr-new","Open","Entity 1",2],["wr-closed","Closed","Entity 1",4],["wr-other","Open","Entity 2",5]]) {
    await db.prepare("INSERT INTO seed_rows (db_key,id,cells,position) VALUES (?,?,?,900)").run(key,id,JSON.stringify([id,"Cracked housing","","",status,entity]));
    await db.prepare("INSERT INTO custom_values (db_key,col_id,row_id,value) VALUES (?,'activity',?,?)").run(key,id,JSON.stringify(new Date(Date.now()-days*86400000).toISOString().slice(0,10)));
  }
  const list = await actions.listFollowUps(db,input);
  assert.deepEqual(list.followUps.map(r=>r.id),["wr-old"]);
  // Pagination (Codex PR58): claims past the first 50 stay reachable
  // and confirmable, with stable page boundaries.
  for (let n = 1; n <= 54; n += 1) {
    const id = "wr-p" + String(n).padStart(2, "0");
    await db.prepare("INSERT INTO seed_rows (db_key,id,cells,position) VALUES (?,?,?,900)").run(key,id,JSON.stringify([id,"Claim "+n,"","","Open","Entity 1"]));
    await db.prepare("INSERT INTO custom_values (db_key,col_id,row_id,value) VALUES (?,'activity',?,?)").run(key,id,JSON.stringify(new Date(Date.now()-3*86400000).toISOString().slice(0,10)));
  }
  const page1 = await actions.listFollowUps(db,input,1);
  assert.equal(page1.total,55); assert.equal(page1.followUps.length,50);
  assert.equal(page1.hasNext,true); assert.equal(page1.hasPrev,false); assert.equal(page1.totalPages,2);
  const page2 = await actions.listFollowUps(db,input,2);
  assert.equal(page2.followUps.length,5); assert.equal(page2.hasNext,false); assert.equal(page2.hasPrev,true);
  const pageIds = [...page1.followUps,...page2.followUps].map(r=>r.id);
  assert.equal(new Set(pageIds).size,55,"no repeats or skips across pages");
  const beyond = await actions.listFollowUps(db,input,99);
  assert.equal(beyond.page,2,"out of range page clamps to last page");
  const page2Confirm = await actions.confirmFollowUp(db,{...input,recordId:page2.followUps[0].id});
  assert.ok(page2Confirm.result.taskId,"claim past first 50 confirms");
  for(const change of [{role:"Viewer"},{role:"Contractor"},{confirmed:false},{recordId:"wr-closed"},{recordId:"wr-other"}]) {
    await assert.rejects(actions.confirmFollowUp(db,{...input,...change}),/permitted manager|no longer matches/);
  }
  const receipts = await Promise.all([actions.confirmFollowUp(db,input),actions.confirmFollowUp(db,input)]);
  assert.equal(receipts.filter(r=>r.replayed).length,1);
  assert.equal(receipts[0].result.taskId,receipts[1].result.taskId);
  const task = await db.prepare("SELECT cells FROM seed_rows WHERE db_key='projects:tasks' AND id=?").get(receipts[0].result.taskId);
  assert.match(task.cells,/Quality inspection - Cracked housing/);
  assert.match(task.cells,/Returns/);
});

test("W02 live: retainer exceptions from bindings; confirmed task exactly once", { skip: !live }, async () => {
  const { pkg, install } = await installApp(
    { ...apps.retainerExceptionsManifest("Tester"), slug: "retainer-live" },
    "business", "", "Mia Manager");
  const unbound = await actions.listRetainerExceptions(db, { entity: "Entity 1", install, manifest: pkg.manifest });
  assert.match(unbound.bindingRequired, /Bind the retainer time source/);

  await makeSourceDb("custom:retainer-time",
    ["Entry", "Client", "Agreement", "Week start", "Hours", "Approved", "Rate cents", "Currency", "Entity"],
    [
      ["rt-1", "Week work", "Fictional Client", "A-15", "2027-01-11", 12, "Approved", 7500, "USD", "Entity 1"],
      ["rt-2", "Pending work", "Fictional Client", "A-15", "2027-01-11", 3, "Pending", 7500, "USD", "Entity 1"],
    ]);
  await makeSourceDb("custom:retainer-agreements",
    ["Agreement", "Client", "Allocation cents", "Currency", "Entity"],
    [["rag-1", "A-15", "Fictional Client", 80000, "USD", "Entity 1"]]);
  await actions.saveWidgetBinding(db, {
    entity: "Entity 1", install, manifest: pkg.manifest, actor: "Mia Manager",
    bindingKey: "retainerTime", sourceDb: "custom:retainer-time",
    config: { currency: "USD", rateUnit: "cents" },
  });
  await actions.saveWidgetBinding(db, {
    entity: "Entity 1", install, manifest: pkg.manifest, actor: "Mia Manager",
    bindingKey: "retainerAgreements", sourceDb: "custom:retainer-agreements",
    config: { currency: "USD", amountUnit: "cents" },
  });
  const listed = await actions.listRetainerExceptions(db, { entity: "Entity 1", install, manifest: pkg.manifest });
  assert.equal(listed.exceptions.length, 1);
  const exception = listed.exceptions[0];
  assert.equal(exception.marginCents, -10000);
  assert.equal(exception.laborCostCents, 90000);

  const tasksBefore = await db.prepare(
    "SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = 'projects:tasks'").get();
  await assert.rejects(actions.createRetainerFollowUpTask(db, {
    entity: "Entity 1", install, manifest: pkg.manifest, actor: "Alex Staff",
    role: "Staff", confirmed: false, exception, idempotencyKey: exception.taskKey,
  }), /Nothing is written until a person confirms/);
  const receipt = await actions.createRetainerFollowUpTask(db, {
    entity: "Entity 1", install, manifest: pkg.manifest, actor: "Alex Staff",
    role: "Staff", confirmed: true, exception, idempotencyKey: exception.taskKey,
  });
  assert.equal(receipt.result.created, true);
  const replay = await actions.createRetainerFollowUpTask(db, {
    entity: "Entity 1", install, manifest: pkg.manifest, actor: "Alex Staff",
    role: "Staff", confirmed: true, exception, idempotencyKey: exception.taskKey,
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.receiptId, receipt.receiptId);
  const tasksAfter = await db.prepare(
    "SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = 'projects:tasks'").get();
  assert.equal(tasksAfter.c, tasksBefore.c + 1, "exactly one follow-up task; existing tasks preserved");
});

test("W03 live: two private installs, shared queue, rollback keeps data, disabled cannot act", { skip: !live }, async () => {
  const manifest = { ...apps.dispatchApprovalManifest("Tester"), slug: "dispatch-live" };
  const pkg = await widgets.submitWidgetPackage(db, manifest, "Tester", {
    tier: "private", ownerEntity: "Entity 1", status: "private",
  });
  const alex = await widgets.installWidget(db, {
    entity: "Entity 1", slug: pkg.manifest.slug, scope: "user",
    ownerEmail: "alex@example.com", actor: "Alex Staff", releaseId: pkg.releaseId,
  });
  const blake = await widgets.installWidget(db, {
    entity: "Entity 1", slug: pkg.manifest.slug, scope: "user",
    ownerEmail: "blake@example.com", actor: "Blake Staff", releaseId: pkg.releaseId,
  });
  assert.notEqual(alex.install.id, blake.install.id, "different private installs");
  await widgets.setWidgetData(db, "Entity 1", pkg.manifest.slug, "user", "alex@example.com",
    "entries", [{ title: "Alex only" }]);
  assert.deepEqual(
    await widgets.getWidgetData(db, "Entity 1", pkg.manifest.slug, "user", "blake@example.com"),
    {}, "personal data stays private");

  // Manager-authorized team adoption: fresh business store.
  const team = await widgets.installWidget(db, {
    entity: "Entity 1", slug: pkg.manifest.slug, scope: "business",
    ownerEmail: "", actor: "Mia Manager", releaseId: pkg.releaseId,
  });
  assert.deepEqual(
    await widgets.getWidgetData(db, "Entity 1", pkg.manifest.slug, "business", ""),
    {}, "fresh team store, personal records not shared");

  // Shared queue: staff requests, requester excluded, Dispatcher
  // rejects with reason and the requester is alerted.
  const listed = await actions.listApprovalOrders(db, {
    entity: "Entity 1", install: team.install, manifest: pkg.manifest,
  });
  const eligible = listed.orders.find((o) => o.eligible);
  assert.ok(eligible, "eligible order exists");
  assert.ok("customer" in eligible && "staffing" in eligible && "due" in eligible);
  const req = await actions.requestWidgetApproval(db, {
    entity: "Entity 1", install: team.install, manifest: pkg.manifest,
    actor: "Alex Staff", role: "Staff", orderId: eligible.id, idempotencyKey: "dispatch-live-1",
  });
  await assert.rejects(actions.decideWidgetApproval(db, {
    entity: "Entity 1", install: team.install, manifest: pkg.manifest,
    actor: "Alex Staff", role: "Manager", approvalId: req.approvalId, approve: false, reason: "self",
  }), /someone else must decide/);
  const rejected = await actions.decideWidgetApproval(db, {
    entity: "Entity 1", install: team.install, manifest: pkg.manifest,
    actor: "Morgan Lead", role: "Staff", actorRoles: ["Operations Lead"],
    approvalId: req.approvalId, approve: false, reason: "Crew not staffed",
  });
  assert.equal(rejected.status, "rejected");
  const alert = await db.prepare(
    "SELECT recipient_user_id, body FROM notification_outbox WHERE entity = 'Entity 1' AND dedupe_key = ?"
  ).get(`widget-reject:${req.approvalId}`);
  assert.equal(alert.recipient_user_id, "Alex Staff");
  assert.match(alert.body, /Crew not staffed/);

  // Update then rollback: data and history preserved.
  const pkg2 = await widgets.submitWidgetPackage(db,
    { ...manifest, version: "1.1.0", changeSummary: "Copy tweak." }, "Tester", {
      tier: "private", ownerEntity: "Entity 1", status: "private",
    });
  await widgets.setWidgetData(db, "Entity 1", pkg.manifest.slug, "business", "",
    "entries", [{ title: "Team entry" }]);
  const updated = await widgets.updateWidget(db, "Entity 1", pkg.manifest.slug, "business", "", "Mia Manager", {
    installId: team.install.id, releaseId: pkg2.releaseId, canManageBusiness: true,
  });
  assert.equal(updated.version, "1.1.0");
  const rolled = await widgets.updateWidget(db, "Entity 1", pkg.manifest.slug, "business", "", "Mia Manager", {
    installId: team.install.id, releaseId: pkg.releaseId, canManageBusiness: true,
  });
  assert.equal(rolled.version, "1.0.0", "rollback to previous release");
  assert.deepEqual(
    (await widgets.getWidgetData(db, "Entity 1", pkg.manifest.slug, "business", "")).entries,
    [{ title: "Team entry" }], "rollback preserves data");

  // Disabled widget cannot execute background actions.
  const disabled = await widgets.setWidgetEnabled(
    db, "Entity 1", pkg.manifest.slug, "business", "", false, "Mia Manager",
    team.install.id, { canManageBusiness: true });
  await assert.rejects(actions.executeWidgetActionWithReceipt(db, {
    entity: "Entity 1", install: disabled, manifest: pkg.manifest,
    actor: "Alex Staff", actionId: "request-dispatch", idempotencyKey: "disabled-1",
  }, async () => ({ ok: true })), /disabled/);
  await assert.rejects(actions.executeWidgetActionWithReceipt(db, {
    entity: "Entity 1", install: { ...disabled, enabled: true }, manifest: pkg.manifest,
    actor: "Alex Staff", actionId: "pay-invoice", idempotencyKey: "unknown-1",
  }, async () => ({ ok: true })), /not declared/);
});
