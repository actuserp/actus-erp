// Review N1/C1/G1-G3 (Dec 16, 2026).
//
// N1: Website Admin and bare website diagnostics render inside
// the exact ERP shell; every page route is classified in the
// route inventory, staff routes carry the shell, public and
// embedded routes document why they do not.
// C1: personal view choice per business+user+database, team
// default separate and editor-only, private pin/rearrange.
// G1: Quick Capture save is an explicit button/Enter action in
// the sandbox (no form submission), exactly once, failed write
// retains input, entry persists across a fresh frame.
// G2: records:create creates exactly one deal, idempotent retry,
// role and field validation, unsupported targets refused.
// G3: private draft editor (paste/upload, validate, sample
// preview, Save to My Library main/subtab), agent-built Dispatch
// Approval lists orders, staff request, manager-only decision,
// approval starts the process exactly once, rejection returns
// the order with a reason, version reinstall preserves data.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

process.env.ACTUS_WIDGET_SIGNING_SECRET =
  process.env.ACTUS_WIDGET_SIGNING_SECRET || "test-only-widget-signing-key-0123456789abcdef";

const widgets = await import("../src/lib/widgets.ts");
const runtime = await import("../src/lib/widget-runtime.ts");
const personal = await import("../src/lib/personal-layout.ts");
const inventory = await import("../src/lib/route-inventory.ts");
const actions = await import("../src/lib/widget-actions.ts");

/* ---------------- N1 ---------------- */

test("N1: Website Admin and bare diagnostics use the exact ERP shell", () => {
  assert.match(read("src/app/website-admin/page.tsx"), /StandaloneShell active="website-admin"/);
  assert.match(read("src/app/website-preview/page.tsx"), /StandaloneShell active="website-preview"/);
  assert.match(read("src/components/StandaloneShell.tsx"), /"website-admin"/);
  assert.match(read("src/components/StandaloneShell.tsx"), /"website-preview"/);
  const app = read("src/app/erp/crm-app.js");
  assert.match(app, /"website-admin": \{ label: "Website admin", module: "website"/);
  assert.match(app, /"website-preview": \{ label: "Website diagnostics", module: "website"/);
  // The rendered site stays free of ERP controls.
  const site = read("src/app/website-preview/[site]/[[...slug]]/page.tsx");
  assert.ok(!site.includes("StandaloneShell"), "staging site has no ERP shell");
});

test("N1: route inventory classifies every page route", () => {
  const pages = [];
  const walk = (dir, route) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === "api") continue;
        walk(path.join(dir, entry.name), route + "/" + entry.name);
      } else if (entry.name === "page.tsx") {
        pages.push(route === "" ? "/" : route);
      }
    }
  };
  walk(path.join(root, "src/app"), "");
  for (const route of pages) {
    const entry = inventory.routeInventoryEntry(route);
    assert.ok(entry, `route ${route} must be classified in src/lib/route-inventory.ts`);
    assert.ok(entry.purpose.length > 10, route + " documents its surface");
    if (entry.surface === "staff" && route !== "/erp") {
      const file = "src/app" + (route === "/" ? "" : route) + "/page.tsx";
      assert.match(read(file), /StandaloneShell/, route + " renders the ERP shell");
    }
    if (entry.surface === "public") {
      const file = "src/app" + (route === "/" ? "" : route) + "/page.tsx";
      assert.ok(!read(file).includes("StandaloneShell"), route + " is public, no ERP controls");
    }
  }
  assert.equal(pages.length, inventory.ROUTE_INVENTORY.length, "no stale inventory entries");
});

/* ---------------- C1 units ---------------- */

test("C1: personal view wins over team default; pins clean and move", () => {
  const team = { "crm:deals": "v-table" };
  const mine = { "Entity 1": { "crm:deals": "v-board" } };
  assert.equal(personal.resolveActiveViewId(team, mine, "Entity 1", "crm:deals"), "v-board");
  assert.equal(personal.resolveActiveViewId(team, mine, "Entity 2", "crm:deals"), "v-table");
  assert.equal(personal.canEditTeamLayout("Staff"), false);
  assert.equal(personal.canEditTeamLayout("Manager"), true);
  const pins = personal.cleanPersonalPins([
    { key: "a", label: "A", href: "/erp#/crm/deals", icon: "table" },
    { key: "a", label: "Dupe", href: "/erp#/x", icon: "table" },
    { key: "evil", label: "Evil", href: "https://example.com", icon: "table" },
    { key: "b", label: "B", href: "/widgets?entity=Entity%201", icon: "grid" },
  ]);
  assert.deepEqual(pins.map((p) => p.key), ["a", "b"]);
  assert.deepEqual(personal.movePersonalPin(pins, "b", -1).map((p) => p.key), ["b", "a"]);
  assert.deepEqual(personal.movePersonalPin(pins, "a", -1).map((p) => p.key), ["a", "b"]);
  const app = read("src/app/erp/crm-app.js");
  assert.match(app, /Pin to my layout/);
  assert.match(app, /Move pin up/);
  assert.match(app, /Set as team default view/);
  assert.match(app, /scope: "personal"/);
  assert.match(read("src/app/api/views/active/route.ts"), /canEditTeamLayout/);
});

/* ---------------- G1 runtime ---------------- */

class El {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.id = attrs.id || "";
    this.dataset = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith("data-")) {
        this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
      }
    }
    this.value = attrs.value || "";
    this.textContent = "";
    this._innerHTML = "";
    this.listeners = {};
    this.fields = [];
    this.statusEl = null;
    this.saveBtn = null;
    this.disabled = false;
    this.selectedIndex = 0;
  }
  set innerHTML(html) { this._innerHTML = html; }
  get innerHTML() { return this._innerHTML; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, ev = {}) {
    for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, ...ev });
  }
  querySelectorAll(selector) {
    if (selector === "[data-field]") return this.fields;
    return [];
  }
  querySelector(selector) {
    if (selector === "[data-widget-status]") return this.statusEl;
    if (selector === "[data-widget-save]") return this.saveBtn;
    return null;
  }
  hasAttribute(name) { return name in this.attrs; }
}

function runFrame(manifest) {
  const doc = runtime.widgetDocument(manifest);
  const scripts = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  new vm.Script(scripts[1]);
  const byId = new Map();
  const all = [];
  for (const m of doc.matchAll(/<(div|ul|p|button|input|select|audio)\b([^>]*)>/g)) {
    const attrs = {};
    for (const a of m[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? "";
    const el = new El(m[1], attrs);
    all.push(el);
    if (el.id) byId.set(el.id, el);
  }
  const forms = all.filter((el) => el.dataset.widgetForm !== undefined);
  for (const form of forms) {
    form.fields = all.filter((el) => el.dataset.field);
    form.statusEl = new El("p", { "data-widget-status": "" });
    form.saveBtn = all.find((el) => el.dataset.widgetSave !== undefined) || null;
  }
  const sent = [];
  const parent = { postMessage(msg) { sent.push(msg); } };
  const listeners = [];
  const sandbox = {
    window: { addEventListener(t, fn) { if (t === "message") listeners.push(fn); } },
    document: {
      getElementById: (id) => byId.get(id) || null,
      querySelectorAll(selector) {
        if (selector === "[data-widget-form]") return forms;
        if (selector === "[data-timer-start]" || selector === "[data-timer-reset]") return [];
        const calc = /^\[data-calc="(\d+)"\]$/.exec(selector);
        if (calc) return all.filter((el) => el.dataset.calc === calc[1]);
        return [];
      },
    },
    parent,
    location: { reload() {} },
    console: { log() {}, warn() {}, error() {} },
    setInterval: () => 1,
    clearInterval: () => {},
    URL, Date, JSON, Math, Number, String, Object, Array,
  };
  sandbox.window.__WIDGET_BLOCKS__ = manifest.blocks;
  sandbox.window.__WIDGET_PERMISSIONS__ = manifest.permissions;
  vm.createContext(sandbox);
  vm.runInContext(scripts[1], sandbox);
  const reply = (payload) => {
    for (const fn of listeners) fn({ source: parent, data: { widgetReply: true, ...payload } });
  };
  return { doc, sent, byId, forms, reply };
}

test("G1: Quick Capture click and Enter save exactly once; failure retains; refresh persists", () => {
  const manifest = widgets.BUILTIN_WIDGETS.find((w) => w.slug === "quick-capture-form");
  const w = runFrame(manifest);
  assert.ok(!w.doc.includes("<form"), "no form element for the sandbox to block");
  assert.match(w.doc, /data-widget-save/);
  const get = w.sent.find((m) => m.type === "data-get");
  w.reply({ type: "data-get", req: get.req, data: { entries: [] } });
  const form = w.forms[0];
  const title = form.fields.find((f) => f.dataset.field === "title");
  title.value = "Call the supplier";

  // Click + Enter + click while in flight: one write.
  form.saveBtn.dispatch("click");
  title.dispatch("keydown", { key: "Enter" });
  form.saveBtn.dispatch("click");
  const writes = w.sent.filter((m) => m.type === "data-set");
  assert.equal(writes.length, 1, "exactly one save in flight");
  assert.equal(title.value, "Call the supplier", "not cleared before confirmation");

  // Failed write retains input and lists nothing.
  w.reply({ type: "data-set", req: writes[0].req, ok: false, error: "Save failed." });
  assert.equal(title.value, "Call the supplier");
  assert.doesNotMatch(w.byId.get("list2").innerHTML, /Call the supplier/);

  // Enter retries and succeeds: listed, cleared, saved once more.
  title.dispatch("keydown", { key: "Enter" });
  const retry = w.sent.filter((m) => m.type === "data-set").at(-1);
  w.reply({ type: "data-set", req: retry.req, ok: true });
  assert.match(w.byId.get("list2").innerHTML, /Call the supplier/);
  assert.equal(title.value, "");

  // Refresh: a fresh frame reads the persisted entry back.
  const w2 = runFrame(manifest);
  const get2 = w2.sent.find((m) => m.type === "data-get");
  w2.reply({ type: "data-get", req: get2.req, data: { entries: retry.value } });
  assert.match(w2.byId.get("list2").innerHTML, /Call the supplier/);
});

test("G1: a widget without data:write-own never fakes a save", () => {
  const manifest = {
    slug: "no-write", name: "No Write", version: "1.0.0", description: "",
    category: "Forms", icon: "doc", author: "T",
    permissions: ["network:none"], parentKey: "crm",
    blocks: [
      { type: "form", title: "Entry", fields: [{ key: "title", label: "Title", kind: "text" }] },
      { type: "list", title: "Entries" },
    ],
  };
  const w = runFrame(manifest);
  const form = w.forms[0];
  form.fields[0].value = "Keep me";
  form.saveBtn.dispatch("click");
  assert.equal(w.sent.filter((m) => m.type === "data-set").length, 0);
  assert.equal(form.fields[0].value, "Keep me");
  assert.match(form.statusEl.textContent, /cannot save/);
});

/* ---------------- G2/G3 manifest + draft units ---------------- */

test("G2: unsupported record targets are refused at validation", () => {
  const base = {
    slug: "deal-form", name: "Deal Form", version: "1.0.0", description: "",
    category: "Forms", icon: "doc", author: "T",
    permissions: ["records:create", "network:none"], parentKey: "crm",
    blocks: [{ type: "form", title: "New deal", targetDb: "crm:deals",
      fields: [{ key: "title", label: "Title", kind: "text" }] }],
  };
  assert.equal(widgets.validateManifest(base).ok, true);
  const bad = { ...base, blocks: [{ ...base.blocks[0], targetDb: "sales:sales-orders" }] };
  const checked = widgets.validateManifest(bad);
  assert.equal(checked.ok, false);
  assert.match(checked.errors.join(" "), /not supported yet/);
  assert.deepEqual([...widgets.WIDGET_CREATE_TARGETS], ["crm:deals"]);
  assert.throws(() => actions.cleanDealFields({ title: "" }), /title/);
  assert.throws(() => actions.cleanDealFields({ title: "X", value: -1 }), /Value/);
  assert.throws(() => actions.cleanDealFields({ title: "X", stage: "Bogus" }), /Stage/);
  assert.equal(actions.cleanDealFields({ title: "X", value: "250" }).value, 250);
});

test("G3: AI builder drafts Dispatch Approval; editor surface exists", () => {
  const draft = widgets.draftWidgetFromPrompt(
    "Dispatch Approval: list confirmed orders, staff request approval, a manager decides, approval starts the dispatch process",
    "Tester"
  );
  assert.ok(draft.blocks.some((b) => b.type === "approval-queue" && b.sourceDb === "sales:sales-orders"));
  assert.ok(draft.permissions.includes("approvals:request"));
  assert.ok(draft.permissions.includes("approvals:decide"));
  assert.equal(widgets.validateManifest(draft).ok, true);
  const page = read("src/app/widgets/page.tsx");
  for (const label of [
    "Your private draft", "Upload widget.json", "Validate",
    "Preview with sample data", "Add to my ERP", "Main tab",
    "Subtab", "Submit for review", "Reinstall v", "keeps data",
  ]) {
    assert.ok(page.includes(label), label);
  }
  const route = read("src/app/api/widgets/route.ts");
  for (const action of [
    "draft-validate", "draft-save", "draft-load", "save-to-my-library",
    "record-create", "approval-list", "approval-request", "approval-decide",
  ]) {
    assert.ok(route.includes(`"${action}"`), action);
  }
  assert.match(read("supabase/migrations/0031_review_navigation_widgets.sql"),
    /CREATE TABLE IF NOT EXISTS widget_approvals/);
});

/* ---------------- live Postgres ---------------- */

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("review-n1-c1-g: no live Postgres reachable; live tests skipped.");

let db = null;
let scratchDbName = null;
if (live) {
  const scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_review_b", (m) =>
    console.log("review-b: " + m)
  );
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

test("C1 live: two users keep different views; pins are private and ordered", { skip: !live }, async () => {
  await personal.setPersonalActiveView(db, {
    entity: "Entity 1", userKey: "ada@example.com", dbKey: "crm:deals", viewId: "v-board",
  });
  await personal.setPersonalActiveView(db, {
    entity: "Entity 1", userKey: "bo@example.com", dbKey: "crm:deals", viewId: "v-table",
  });
  await personal.setPersonalActiveView(db, {
    entity: "Entity 2", userKey: "ada@example.com", dbKey: "crm:deals", viewId: "v-cal",
  });
  const ada = await personal.listPersonalActiveViews(db, "ada@example.com");
  const bo = await personal.listPersonalActiveViews(db, "bo@example.com");
  assert.equal(ada["Entity 1"]["crm:deals"], "v-board");
  assert.equal(bo["Entity 1"]["crm:deals"], "v-table");
  assert.equal(ada["Entity 2"]["crm:deals"], "v-cal");
  // Team default untouched by personal choices.
  const team = await db.prepare("SELECT view_id FROM active_views WHERE db_key = 'crm:deals'").get();
  assert.notEqual(team?.view_id, "v-board");

  // A regular employee pins and rearranges only their own layout.
  await personal.setPersonalLayout(db, {
    entity: "Entity 1", userKey: "staff@example.com",
    pins: [
      { key: "crm:deals", label: "Deals", href: "/erp#/crm/deals", icon: "table" },
      { key: "custom:tab-1", label: "My dispatch", href: "/erp#/custom/tab-1", icon: "doc" },
    ],
  });
  const mine = await personal.listPersonalLayouts(db, "staff@example.com");
  assert.deepEqual(mine["Entity 1"].map((p) => p.key), ["crm:deals", "custom:tab-1"]);
  const moved = personal.movePersonalPin(mine["Entity 1"], "custom:tab-1", -1);
  await personal.setPersonalLayout(db, { entity: "Entity 1", userKey: "staff@example.com", pins: moved });
  const after = await personal.listPersonalLayouts(db, "staff@example.com");
  assert.deepEqual(after["Entity 1"].map((p) => p.key), ["custom:tab-1", "crm:deals"]);
  assert.deepEqual(await personal.listPersonalLayouts(db, "other@example.com"), {});
});

const dealManifest = {
  slug: "review-deal-form", name: "Review Deal Form", version: "1.0.0",
  description: "Creates deals.", category: "Forms", icon: "doc", author: "Tester",
  permissions: ["records:create", "data:read-own", "data:write-own", "network:none"],
  parentKey: "crm",
  blocks: [
    { type: "form", title: "New deal", targetDb: "crm:deals", fields: [
      { key: "title", label: "Title", kind: "text" },
      { key: "value", label: "Value", kind: "number" },
      { key: "stage", label: "Stage", kind: "select", options: ["New lead", "Qualified"] },
    ] },
    { type: "list", title: "Created" },
  ],
};

test("G2 live: exactly one deal, idempotent retry, permissions, rejected writes create nothing", { skip: !live }, async () => {
  const pkg = await widgets.submitWidgetPackage(db, dealManifest, "Tester", {
    tier: "private", ownerEntity: "Entity 1", status: "private",
  });
  const { install } = await widgets.installWidget(db, {
    entity: "Entity 1", slug: pkg.manifest.slug, scope: "user",
    ownerEmail: "staff@example.com", actor: "Sam Staff", releaseId: pkg.releaseId,
  });
  const before = (await db.prepare("SELECT COUNT(*) AS c FROM crm_records WHERE db = 'deals'").get()).c;
  const first = await actions.createWidgetRecord(db, {
    entity: "Entity 1", install, manifest: pkg.manifest,
    actor: "Sam Staff", role: "Staff",
    values: { title: "Review deal", value: "1200", stage: "Qualified", bogus: "x" },
    idempotencyKey: "form-instance-1",
  });
  assert.equal(first.created, true);
  const retry = await actions.createWidgetRecord(db, {
    entity: "Entity 1", install, manifest: pkg.manifest,
    actor: "Sam Staff", role: "Staff",
    values: { title: "Review deal", value: "1200", stage: "Qualified" },
    idempotencyKey: "form-instance-1",
  });
  assert.equal(retry.created, false);
  assert.equal(retry.recordId, first.recordId);
  const after = (await db.prepare("SELECT COUNT(*) AS c FROM crm_records WHERE db = 'deals'").get()).c;
  assert.equal(after, before + 1, "exactly one deal");
  const row = await db.prepare("SELECT data FROM crm_records WHERE db = 'deals' AND id = ?").get(first.recordId);
  const rec = JSON.parse(row.data);
  assert.equal(rec.name, "Review deal");
  assert.equal(rec.entity, "Entity 1");
  assert.equal(rec.value, 1200);
  assert.equal(rec.bogus, undefined, "undeclared fields never write");

  await assert.rejects(actions.createWidgetRecord(db, {
    entity: "Entity 1", install, manifest: pkg.manifest,
    actor: "Vic Viewer", role: "Viewer",
    values: { title: "Nope" }, idempotencyKey: "form-instance-2",
  }), /cannot create deals/);
  await assert.rejects(actions.createWidgetRecord(db, {
    entity: "Entity 1", install, manifest: pkg.manifest,
    actor: "Sam Staff", role: "Staff",
    values: { title: "" }, idempotencyKey: "form-instance-3",
  }), /title/);
  const final = (await db.prepare("SELECT COUNT(*) AS c FROM crm_records WHERE db = 'deals'").get()).c;
  assert.equal(final, before + 1, "rejected writes create nothing");
});

test("G3 live: Dispatch Approval full flow; reinstall preserves data and history", { skip: !live }, async () => {
  const proc = await import("../src/lib/process-execution.ts");
  const graph = {
    nodes: [
      { id: "n-start", kind: "start", title: "Start" },
      { id: "n-dispatch", kind: "task", title: "Dispatch crew", stepId: "s-dispatch" },
      { id: "n-end", kind: "end", title: "End" },
    ],
    edges: [
      { id: "e1", from: "n-start", to: "n-dispatch" },
      { id: "e2", from: "n-dispatch", to: "n-end" },
    ],
    steps: [
      { id: "s-dispatch", title: "Dispatch crew", role: "Field lead", assigneeKind: "person",
        executionMode: "human", queue: "Dispatch", minutesPerRun: 30, hourlyRate: 50, timesPerMonth: 10 },
    ],
  };
  // A process map row so the picker can name it, plus a published version.
  await db.prepare(
    "INSERT INTO process_maps (id, title, seed_key, current_json, entity, updated_at) VALUES (?, ?, NULL, ?, 'Entity 1', ?)"
  ).run("map-dispatch-review", "Dispatch and install", JSON.stringify(graph), new Date().toISOString());
  const version = await proc.publishVersion(db, "Entity 1", "map-dispatch-review", "current", graph, "Ada Admin");

  const draft = widgets.draftWidgetFromPrompt(
    "Dispatch Approval: list confirmed orders, staff request approval, a manager decides",
    "Tester"
  );
  const manifestV1 = { ...draft, slug: "dispatch-approval-review", version: "1.0.0", parentKey: "workflows" };
  const pkg1 = await widgets.submitWidgetPackage(db, manifestV1, "Tester", {
    tier: "private", ownerEntity: "Entity 1", status: "private",
  });
  const { install } = await widgets.installWidget(db, {
    entity: "Entity 1", slug: pkg1.manifest.slug, scope: "user",
    ownerEmail: "staff@example.com", actor: "Sam Staff", releaseId: pkg1.releaseId,
  });
  await widgets.setWidgetData(db, "Entity 1", install.slug, "user", "staff@example.com",
    "entries", [{ title: "Kept across versions" }]);

  const listed = await actions.listApprovalOrders(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
  });
  assert.ok(listed.orders.length > 0, "orders listed");
  assert.ok(listed.processes.some((p) => p.mapId === "map-dispatch-review"));
  const eligible = listed.orders.filter((o) => o.eligible);
  assert.ok(eligible.length >= 2, "eligible orders exist: " + JSON.stringify(listed.orders.map((o) => [o.title, o.status, o.eligible])));
  const delivered = listed.orders.find((o) => o.status === "Delivered");
  if (delivered) assert.equal(delivered.eligible, false);

  // Staff requests; retry with the same key is one request.
  const req = await actions.requestWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
    actor: "Sam Staff", role: "Staff", orderId: eligible[0].id,
    processMapId: "map-dispatch-review", idempotencyKey: "req-1",
  });
  const reqRetry = await actions.requestWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
    actor: "Sam Staff", role: "Staff", orderId: eligible[0].id,
    processMapId: "map-dispatch-review", idempotencyKey: "req-1",
  });
  assert.equal(reqRetry.approvalId, req.approvalId);
  assert.equal(reqRetry.created, false);
  await assert.rejects(actions.requestWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
    actor: "Vic Viewer", role: "Viewer", orderId: eligible[1].id,
    processMapId: "map-dispatch-review", idempotencyKey: "req-viewer",
  }), /cannot request/);

  // Only a manager decides.
  await assert.rejects(actions.decideWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
    actor: "Sam Staff", role: "Staff", approvalId: req.approvalId, approve: true,
  }), /Dispatcher or Operations Lead/);

  // Approval starts the process exactly once; a second decision
  // returns the recorded outcome and starts nothing new.
  const decided = await actions.decideWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
    actor: "Mia Manager", role: "Manager", approvalId: req.approvalId, approve: true,
  });
  assert.equal(decided.status, "approved");
  assert.ok(decided.runId, "run started");
  const again = await actions.decideWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
    actor: "Mia Manager", role: "Manager", approvalId: req.approvalId, approve: true,
  });
  assert.equal(again.decided, false);
  assert.equal(again.runId, decided.runId);
  const runs = await db.prepare(
    "SELECT COUNT(*) AS c FROM process_runs WHERE entity = 'Entity 1' AND idempotency_key = ?"
  ).get(`widget-approval:${req.approvalId}`);
  assert.equal(runs.c, 1, "process started exactly once");
  const run = await db.prepare("SELECT * FROM process_runs WHERE id = ?").get(decided.runId);
  assert.equal(run.version_id, version.id);
  assert.equal(run.linked_record_id, eligible[0].id);
  assert.equal(run.started_by, "Mia Manager");

  // Rejection needs a reason and returns the order eligible.
  const req2 = await actions.requestWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
    actor: "Sam Staff", role: "Staff", orderId: eligible[1].id,
    processMapId: "map-dispatch-review", idempotencyKey: "req-2",
  });
  await assert.rejects(actions.decideWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
    actor: "Mia Manager", role: "Manager", approvalId: req2.approvalId, approve: false,
  }), /reason/);
  const rejected = await actions.decideWidgetApproval(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
    actor: "Mia Manager", role: "Manager", approvalId: req2.approvalId,
    approve: false, reason: "Parts not staged yet",
  });
  assert.equal(rejected.status, "rejected");
  const relisted = await actions.listApprovalOrders(db, {
    entity: "Entity 1", install, manifest: pkg1.manifest,
  });
  const returned = relisted.orders.find((o) => o.id === eligible[1].id);
  assert.equal(returned.eligible, true, "rejected order is eligible again");
  assert.equal(returned.approval.reason, "Parts not staged yet");
  assert.equal(returned.approval.decidedBy, "Mia Manager");

  // Save v2, move to it, then reinstall v1: data and approval
  // history survive because they key on slug and owner.
  const pkg2 = await widgets.submitWidgetPackage(db,
    { ...manifestV1, version: "2.0.0", description: "Second version." }, "Tester",
    { tier: "private", ownerEntity: "Entity 1", status: "private" });
  const moved = await widgets.updateWidget(db, "Entity 1", install.slug, "user",
    "staff@example.com", "Sam Staff", { installId: install.id, releaseId: pkg2.releaseId });
  assert.equal(moved.version, "2.0.0");
  const back = await widgets.updateWidget(db, "Entity 1", install.slug, "user",
    "staff@example.com", "Sam Staff", { installId: install.id, releaseId: pkg1.releaseId });
  assert.equal(back.version, "1.0.0", "prior version reinstalls");
  const data = await widgets.getWidgetData(db, "Entity 1", install.slug, "user", "staff@example.com");
  assert.deepEqual(data.entries, [{ title: "Kept across versions" }]);
  const history = await actions.listApprovalOrders(db, {
    entity: "Entity 1", install: back, manifest: pkg1.manifest,
  });
  const approvedOrder = history.orders.find((o) => o.id === eligible[0].id);
  assert.equal(approvedOrder.approval.status, "approved");
  assert.equal(approvedOrder.approval.runId, decided.runId);

  // Private draft round-trips per user and business.
  await actions.saveWidgetDraft(db, {
    entity: "Entity 1", userKey: "staff@example.com", manifest: manifestV1,
  });
  const loaded = await actions.loadWidgetDraft(db, {
    entity: "Entity 1", userKey: "staff@example.com",
  });
  assert.equal(loaded.slug, "dispatch-approval-review");
  assert.equal(await actions.loadWidgetDraft(db, {
    entity: "Entity 1", userKey: "other@example.com",
  }), null);
});
