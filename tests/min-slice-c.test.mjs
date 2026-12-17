// Minimum slice C (Dec 16, 2026): website/generator/BPIC/B00.
// Batch A items 2-4 plus C02 and the B00 baseline guard.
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
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const site = await import("../src/lib/website/actus-site.ts");
const future = await import("../src/lib/website/future-copy-repair.ts");
const widgets = await import("../src/lib/widgets.ts");
const caps = await import("../src/lib/business-capabilities.ts");
const waitlist = await import("../src/lib/waitlist.ts");
const baseline = await import("../scripts/baseline-inventory.mjs");
const { planSweepRepair } = await import("../src/lib/data-repair.ts");

// ---- C02 / Batch A item 2: Future A/B/C purge, generated copy ----

test("generated Actus copy carries no Future A/B/C comparison; Current state stays", () => {
  for (const page of site.ACTUS_ALL_PAGES) {
    const body = JSON.stringify(site.actusSitePageData(page));
    assert.doesNotMatch(body, /future options A, B, and C|Current and future|Future state/i, page.slug);
    assert.doesNotMatch(JSON.stringify(page), /future options/i, page.slug);
  }
  const tree = site.ACTUS_SITE_PAGES.find((p) => p.slug === "features/process-tree");
  assert.ok(tree.points.some(([t]) => t === "Current state"), "Current state wording stays");
  assert.doesNotMatch(site.actusLlmsTxt(), /future options/i, "llms.txt clean");
});

test("Current state only helper is gone from the process tree header", () => {
  const client = read("src/app/erp/crm-app.js");
  assert.doesNotMatch(client, /roles, and triggers are edited\. Current state only\./);
});

// ---- C02: existing draft repair, named/reversible/exact-match ----

const oldTreeBody = JSON.stringify({
  root: { props: { title: "Process tree" } },
  content: [{ type: "Features", props: { id: "f1", items: [
    { title: "One tree", text: "Lead to delivered, paid job on one view." },
    { title: "Current and future", text: "Compare current state with future options A, B, and C." },
  ] } }],
  zones: {},
});
const oldTabsBody = JSON.stringify({
  root: { props: { title: "Widgets" } },
  content: [{ type: "Tabs", props: { id: "t1", tabs: [
    { label: "Current state", content: "Map how work flows today." },
    { label: "Future state", content: "Design the fix, then run it." },
  ] } }],
  zones: {},
});
const row = (id, slug, body, status = "Draft") =>
  ({ id, slug, site: "wb-site-actus", entity: "Entity 9", status, body });

test("future copy purge: exact match only, named, status unchanged, idempotent, reversible", () => {
  const rows = [
    row("wb-actus-tree", "features/process-tree", oldTreeBody),
    row("wb-actus-widgets", "features/widgets", oldTabsBody, "Published"),
    // Owner edit mentioning the stale claim: conflict, preserved.
    row("wb-actus-edited", "features/process-tree",
      JSON.stringify({ content: [{ type: "Text", props: { text: "My take on future options A, B, and C." } }] })),
    // BPIC archive/private copy is out of scope by slug.
    row("bpic-services", "services",
      JSON.stringify({ content: [{ type: "Text", props: { text: "Future state design for clients." } }] })),
  ];
  const plan = future.planFutureCopyPurge(rows);
  assert.equal(plan.repair, "future-a-b-c-copy-purge");
  assert.deepEqual(plan.changes.map((c) => c.id).sort(), ["wb-actus-tree", "wb-actus-widgets"]);
  assert.deepEqual(plan.conflicts.map((c) => c.id), ["wb-actus-edited"]);
  const lines = future.describeFutureCopyPlan(plan);
  assert.ok(lines.some((l) => l.includes("future-a-b-c-copy-purge") && l.includes("features/process-tree") && l.includes("status Draft unchanged")), lines.join("\n"));
  assert.ok(lines.some((l) => l.includes("status Published unchanged")), "published stays published, repair never publishes or unpublishes");

  const applied = future.applyFutureCopyPurge(rows, plan);
  assert.doesNotMatch(applied[0].body, /future options/i);
  assert.match(applied[0].body, /Current state/);
  assert.doesNotMatch(applied[1].body, /Future state/i);
  assert.equal(applied[2].body, rows[2].body, "owner edit untouched");
  assert.equal(applied[3].body, rows[3].body, "BPIC copy untouched");
  assert.equal(applied[1].status, "Published");

  // Repeat preview empty for applied entries (conflict still named).
  const again = future.planFutureCopyPurge(applied);
  assert.equal(again.changes.length, 0);
  assert.deepEqual(again.conflicts.map((c) => c.id), ["wb-actus-edited"]);

  // Reversible, and only while the after body is still current.
  const reverted = future.revertFutureCopyPurge(applied, plan);
  assert.deepEqual(reverted.reverted.sort(), ["wb-actus-tree", "wb-actus-widgets"]);
  assert.equal(reverted.rows[0].body, oldTreeBody);
  const editedSince = applied.map((r) => r.id === "wb-actus-tree" ? { ...r, body: "{}" } : r);
  const blocked = future.revertFutureCopyPurge(editedSince, plan);
  assert.deepEqual(blocked.conflicts.map((c) => c.id), ["wb-actus-tree"]);
  assert.equal(blocked.rows[0].body, "{}", "owner edit since repair is never overwritten");
});

test("Doctor repair plan wires the purge by stable Actus identity", () => {
  const PAGE_COLS = [["Page"], ["Slug"], ["Status"], ["Body"], ["Preview token"], ["Template"], ["Updated"], ["Site"], ["Publish at"], ["Unpublish at"], ["Author"], ["Category"], ["Type"], ["Entity", "chip"]];
  const SITE_COLS = [["Site"], ["Entity"], ["Domain"], ["Status"], ["Staging URL"]];
  const ENTITY_COLS = [["Entity"], ["Legal name"], ["Tax ID"], ["Base currency"], ["Fiscal year-end"], ["Invoice prefix"], ["Bank accounts"], ["Status", "chip"]];
  const pageRow = (id, title, slug, body) =>
    [id, title, slug, "Draft", body, "", "", "", "wb-site-actus", "", "", "", "Page", "Entity 9"];
  const tables = new Map([
    ["users:entities", { cols: ENTITY_COLS, rows: new Map([
      ["ent-9", ["ent-9", "Entity 9", "Actus ERP", "", "USD", "December 31", "ACT-", "", "Active"]],
    ]) }],
    ["website:sites", { cols: SITE_COLS, rows: new Map([
      ["wb-site-actus", ["wb-site-actus", "Actus ERP", "Entity 9", "", "Draft", ""]],
    ]) }],
    ["website:pages", { cols: PAGE_COLS, rows: new Map([
      ["wb-actus-tree", pageRow("wb-actus-tree", "Process tree", "features/process-tree", oldTreeBody)],
    ]) }],
    ["website:seo-settings", { cols: [["Setting"], ["Value"], ["Notes"], ["Entity"]], rows: new Map() }],
  ]);
  const plan = planSweepRepair(tables, new Map());
  assert.equal(plan.futureCopyChanges.length, 1, JSON.stringify(plan.websiteRepairItems));
  assert.equal(plan.futureCopyChanges[0].id, "wb-actus-tree");
  assert.equal(plan.futureCopyChanges[0].status, "Draft");
  assert.ok(plan.websiteRepairItems.some((l) => l.includes("future-a-b-c-copy-purge")), plan.websiteRepairItems.join("\n"));
  assert.ok(plan.websiteRepairItems.some((l) => l.includes("rollback change set")), "reversible changeset named");
  const update = plan.updates.find((u) => u.dbKey === "website:pages" && u.id === "wb-actus-tree");
  assert.ok(update, "page update planned");
  assert.doesNotMatch(String(update.cells[4]), /future options/i);
  assert.equal(update.cells[3], "Draft", "status cell unchanged");
});

// ---- Archives + waitlist regression proof ----

test("archives generate directory blocks and the waitlist page keeps its form", () => {
  assert.deepEqual([...site.ACTUS_ARCHIVE_SLUGS],
    ["directory", "features", "industries", "blog", "use-cases", "docs"]);
  for (const slug of site.ACTUS_ARCHIVE_SLUGS) {
    const page = site.ACTUS_ALL_PAGES.find((p) => p.slug === slug);
    assert.ok(page, `${slug} archive page exists`);
    const types = site.actusSitePageData(page).content.map((b) => b.type);
    assert.ok(types.includes("DirectorySearch"), `${slug} directory block`);
    assert.ok(types.includes("RelatedPages"), `${slug} related block`);
  }
  const waitlistPage = site.ACTUS_ALL_PAGES.find((p) => p.slug === "waitlist");
  const form = site.actusSitePageData(waitlistPage).content.find((b) => b.type === "NewsletterForm");
  assert.equal(form.props.mode, "waitlist");
});

test("waitlist signup normalizes, dedupes to one row, keeps attribution", async () => {
  const stored = new Map();
  const db = {
    exec: async () => {},
    prepare: () => ({
      run: async (id, email, source, page, referrer, utmSource, utmMedium, utmCampaign) => {
        if (stored.has(email)) return { changes: 0 };
        stored.set(email, { id, email, source, page, referrer, utmSource, utmMedium, utmCampaign });
        return { changes: 1 };
      },
    }),
  };
  const first = await waitlist.addWaitlistSignup(db, "  Person@Example.COM ", {
    source: "landing", page: "/waitlist", utmSource: "build-in-public",
  });
  assert.deepEqual(first, { email: "person@example.com", created: true });
  const dupe = await waitlist.addWaitlistSignup(db, "person@example.com", { source: "other" });
  assert.deepEqual(dupe, { email: "person@example.com", created: false });
  assert.equal(stored.size, 1, "exactly one row");
  assert.equal(stored.get("person@example.com").utmSource, "build-in-public", "first-touch attribution kept");
  await assert.rejects(() => waitlist.addWaitlistSignup(db, "not-an-email"), /valid email/);
});

// ---- Batch A item 3: AI widget generator honesty ----

test("unsupported widget requests name the missing block, never a wrong type", () => {
  const cases = [
    // W02 supersedes the old invoice honesty cases: supplier
    // invoice review over a threshold is now a supported app.
    ["A dispatch board to assign crews to jobs", "dispatch-board"],
    ["Client profitability by client and service", "profitability-report"],
    ["Profitability dashboard for jobs", "profitability-report"],
    ["Expense approval queue", "approval-queue for that record type"],
    ["Chart of revenue by month", "record-report"],
    ["List unpaid invoices", "invoice-list"],
  ];
  for (const [prompt, missing] of cases) {
    const result = widgets.draftWidgetFromPromptResult(prompt, "Tester");
    assert.equal(result.ok, false, prompt);
    assert.equal(result.unsupported.missingBlock, missing, prompt);
    assert.match(result.unsupported.reason, /Unsupported widget request/);
    assert.match(result.unsupported.reason, /No draft was created/);
    assert.throws(() => widgets.draftWidgetFromPrompt(prompt, "Tester"),
      widgets.UnsupportedWidgetPromptError, prompt);
  }
  // The API answers 422 with the missing block and saves nothing.
  const route = read("src/app/api/widgets/route.ts");
  assert.match(route, /unsupported: true/);
  assert.match(route, /missingBlock: drafted\.unsupported\.missingBlock/);
  assert.match(route, /\}, 422\)/);
});

test("supported widget requests still draft the requested type", () => {
  const dispatch = widgets.draftWidgetFromPrompt(
    "Dispatch Approval: list confirmed orders, staff request approval, a manager decides", "Tester");
  assert.ok(dispatch.blocks.some((b) => b.type === "approval-queue" && b.sourceDb === "sales:sales-orders"));
  const margin = widgets.draftWidgetFromPrompt("A margin calculator for quote pricing", "Tester");
  assert.ok(margin.blocks.some((b) => b.type === "calculator"));
  const pipeline = widgets.draftWidgetFromPrompt("Pipeline chart of deals by stage", "Tester");
  assert.ok(pipeline.blocks.some((b) => b.type === "chart" && b.source === "crm:deals"));
  const capture = widgets.draftWidgetFromPrompt("A form to capture an invoice number and amount", "Tester");
  assert.ok(capture.blocks.some((b) => b.type === "form"));
});

// ---- Batch A item 4: BPIC portability, business created third ----

test("BPIC capability resolves by business, not slot: third business works", () => {
  const businesses = [
    { tag: "Entity 1", legalName: "Demo Company" },
    { tag: "Entity 2", legalName: "Acme Services" },
    { tag: "Entity 3", legalName: "Business Process Improvement Consultant" },
  ];
  const config = { legalNames: caps.BPIC_LEGAL_NAMES };
  assert.equal(caps.resolveCapabilityBusiness(businesses, config), "Entity 3");
  assert.equal(caps.businessHasCapability("Entity 3", businesses, config), true);
  assert.equal(caps.businessHasCapability("Entity 2", businesses, config), false,
    "the literal second slot gets nothing");
  // Explicit configuration wins over the name; data ownership is the fallback.
  assert.equal(caps.resolveCapabilityBusiness(businesses,
    { ...config, configuredTag: "Entity 2" }), "Entity 2");
  assert.equal(caps.resolveCapabilityBusiness(
    businesses.map((b) => ({ ...b, legalName: "Renamed Co" })),
    { legalNames: caps.BPIC_LEGAL_NAMES, dataOwnerTags: ["Entity 3"] }), "Entity 3");
  // Not installed / ambiguous: null, never a guessed slot.
  assert.equal(caps.resolveCapabilityBusiness(businesses.slice(0, 2), config), null);
  assert.equal(caps.resolveCapabilityBusiness(
    [...businesses, { tag: "Entity 4", legalName: "Business Process Improvement Consultant" }],
    config), null);
});

test("My Day gates BPIC lists on capability, with no literal Entity 2", () => {
  const client = read("src/app/erp/crm-app.js");
  const start = client.indexOf("function myDayItems");
  const end = client.indexOf("/* CSV export and import", start);
  assert.ok(start > 0 && end > start, "My Day segment found");
  const segment = client.slice(start, end);
  assert.doesNotMatch(segment, /Entity 2/, "no literal slot in My Day");
  assert.match(segment, /activeBusinessHasBpic\(\)/);
  assert.match(client, /function bpicBusinessTag\(\)/);
  assert.match(client, /capabilityBusinessTag\(\["Business Process Improvement Consultant"\]/);
});

// ---- B00: baseline inventory + guard ----

test("baseline guard refuses production URLs and unmarked shared databases", () => {
  assert.throws(() => baseline.assertSafeBaselineTarget({ baseUrl: "https://actus.example.com" }),
    /Refusing production URL/);
  assert.throws(() => baseline.assertSafeBaselineTarget({ baseUrl: "https://actus-erp.vercel.app" }),
    /Refusing production URL/);
  assert.throws(() => baseline.assertSafeBaselineTarget(
    { databaseUrl: "postgresql://u:p@localhost:5432/actus" }), /unmarked shared database/);
  assert.throws(() => baseline.assertSafeBaselineTarget(
    { databaseUrl: "postgresql://u:p@db.example.com/actus_baseline_test" }), /shared database/);
  const ok = baseline.assertSafeBaselineTarget({
    baseUrl: "http://localhost:3101",
    databaseUrl: "postgresql://u:p@localhost:5432/actus_baseline_test",
  });
  assert.equal(ok.baseUrl, "http://localhost:3101");
  assert.deepEqual(ok.database, { name: "actus_baseline_test", host: "localhost", disposable: true });
  const remote = baseline.assertSafeBaselineTarget({
    databaseUrl: "postgresql://u:p@db.example.com/actus_baseline_test",
    marker: "actus_baseline_test",
  });
  assert.equal(remote.database.disposable, true);
});

test("baseline inventory reports build, counts, hashes, skips, and cleanliness", () => {
  const report = baseline.buildBaselineInventory(root, { baseUrl: null, database: null });
  assert.equal(report.report, "actus-baseline-inventory");
  assert.ok(report.build.commit, "precise build recorded");
  assert.ok(report.inventory.fileCount > 100);
  assert.ok(report.inventory.keyFileHashes["package.json"]);
  assert.ok(report.data.seedTables > 0 && report.data.migrations > 0 && report.data.testFiles > 0);
  assert.deepEqual(report.skips, []);
  assert.deepEqual(report.expectedFailures, []);
  assert.deepEqual(report.inventory.secretFiles, []);
  assert.deepEqual(report.inventory.privateSeedFiles, []);
  // A checkout under test has node_modules (and often .next) in it:
  // those are recorded build artifacts and make the report not
  // clean (Codex PR #51). Clean means no secrets, no private seed,
  // and no artifacts, exactly.
  assert.equal(report.clean, report.inventory.buildArtifacts.length === 0,
    JSON.stringify(report.inventory.buildArtifacts));
  assert.deepEqual(report.data.entities, [{ tag: "Entity 1", legalName: "Demo Company", status: "Demo" }],
    "public artifact carries fictional demo data only");

  // A planted secret/private file is flagged, never clean.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "actus-baseline-"));
  try {
    fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "x", version: "0.0.1" }));
    fs.writeFileSync(path.join(tmp, ".env.local"), "SECRET=1");
    fs.mkdirSync(path.join(tmp, "seed-data-private"));
    fs.writeFileSync(path.join(tmp, "seed-data-private", "seed.json"), "{}");
    const dirty = baseline.buildBaselineInventory(tmp, {});
    assert.equal(dirty.clean, false);
    assert.deepEqual(dirty.inventory.secretFiles, [".env.local"]);
    assert.deepEqual(dirty.inventory.privateSeedFiles, ["seed-data-private/seed.json"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Doctor plan preserves user Projects, tasks, and custom task columns", () => {
  const tables = new Map();
  tables.set("users:entities", { cols: [["Entity"],["Legal name"],["Tax ID"],["Base currency"],["Fiscal year-end"],["Invoice prefix"],["Bank accounts"],["Status","chip"]],
    rows: new Map([["ent6",["ent6","Entity 6","Actus ERP","","USD","December 31","ACT-","","Active"]],["ent8",["ent8","Entity 8","Demo Company","","USD","December 31","DEMO-","","Demo"]]]) });
  const projects = Array.from({length:6},(_,i)=>[`chatgpt-project-${i+1}`,[`chatgpt-project-${i+1}`,`Actus ERP Project ${i+1}`,"In progress","2027-01-15","High","Instructions","Entity 6"]]);
  const tasks = Array.from({length:50},(_,i)=>[`chatgpt-task-${i+1}`,[`chatgpt-task-${i+1}`,`Task ${i+1}`,"To do","2027-01-15","High","Instructions", i%2?"Entity 6":"Entity 8"]]);
  tables.set("projects:projects",{cols:[["Project"],["Status"],["Due"],["Priority"],["Instructions"],["Entity","chip"]],rows:new Map(projects)});
  tables.set("projects:tasks",{cols:[["Task"],["Status"],["Due"],["Priority"],["Instructions"],["Entity","chip"]],rows:new Map(tasks)});
  const plan = planSweepRepair(tables, new Map());
  const userIds = new Set([...projects,...tasks].map(([id])=>id));
  assert.equal(plan.deletes.some(d=>userIds.has(d.id)), false, "Doctor deletes user project/task");
  assert.equal(plan.updates.some(u=>userIds.has(u.id)), false, "Doctor overwrites user project/task");
});
