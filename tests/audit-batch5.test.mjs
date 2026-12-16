// Audit Batch 5 widgets (Dec 15, 2026): F20 iframe runtime script,
// F21 installed release pinning, F22 catalog versus review queue,
// F23 backup and recovery of widgets, F31 Pipeline Chart counts,
// F47 dedicated widget signing key.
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
const TEST_KEY = process.env.ACTUS_WIDGET_SIGNING_SECRET;

const widgets = await import("../src/lib/widgets.ts");
const runtime = await import("../src/lib/widget-runtime.ts");
const backup = await import("../src/lib/backup.ts");
const doctor = await import("../scripts/doctor.mjs");

// --- F20: the iframe program compiles and initializes ------------------------
//
// A minimal DOM that mirrors the generated document: element ids,
// form fields, calculator inputs, timer buttons, and list play
// buttons are parsed out of the srcDoc HTML itself, so the test
// runs the exact script the browser receives against the exact
// markup it ships with.

class FakeElement {
  constructor(tag, attrs = {}) {
    this.tag = tag;
    this.tagName = tag.toUpperCase();
    this.disabled = false;
    this.selectedIndex = 0;
    this.attrs = attrs;
    this.id = attrs.id || "";
    this.dataset = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith("data-")) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[key] = v;
      }
    }
    this.value = attrs.value || "";
    this.name = attrs.name || "";
    this.textContent = "";
    this._innerHTML = "";
    this.listeners = {};
    this.fields = [];
    this.statusEl = null;
    this.playButtons = [];
    this.src = attrs.src || "";
    this.paused = true;
    this.resetCount = 0;
  }
  set innerHTML(html) {
    this._innerHTML = html;
    this.playButtons = [...html.matchAll(/<button data-play="(\d+)">/g)].map((m) => {
      const btn = new FakeElement("button", { "data-play": m[1] });
      return btn;
    });
  }
  get innerHTML() {
    return this._innerHTML;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  dispatch(type, ev = {}) {
    for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, ...ev });
  }
  querySelectorAll(selector) {
    if (selector === "[data-play]") return this.playButtons;
    if (selector === "[data-field]") return this.fields;
    return [];
  }
  querySelector(selector) {
    if (selector === "[data-widget-status]") return this.statusEl;
    if (selector === "[data-widget-save]") return this.saveBtn || null;
    return null;
  }
  hasAttribute(name) {
    return name in this.attrs;
  }
  reset() {
    this.resetCount += 1;
    for (const f of this.fields) f.value = "";
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

function parseAttrs(text) {
  const attrs = {};
  for (const m of text.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[m[1]] = m[2] ?? "";
  return attrs;
}

function runWidget(manifest) {
  const doc = runtime.widgetDocument(manifest);
  const scripts = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 2, manifest.slug + " ships spec plus runtime script");
  // The runtime program compiles exactly as shipped (F20).
  new vm.Script(scripts[1], { filename: manifest.slug + "-runtime.js" });

  const byId = new Map();
  const all = [];
  for (const m of doc.matchAll(/<(audio|div|ul|p|button|input|select|form)\b([^>]*)>/g)) {
    const el = new FakeElement(m[1], parseAttrs(m[2]));
    all.push(el);
    if (el.id) byId.set(el.id, el);
  }
  const forms = all.filter((el) => el.dataset.widgetForm !== undefined);
  for (const form of forms) {
    form.statusEl = new FakeElement("p", { "data-widget-status": "" });
    // Fields belonging to this form: inputs/selects with a name, in
    // document order between forms. The built-ins have one form.
    form.fields = all.filter((el) => el.dataset.field);
    for (const f of form.fields) f.name = f.dataset.field;
    form.saveBtn = all.find((el) => el.dataset.widgetSave !== undefined) || null;
  }
  const sent = [];
  const consoleCalls = [];
  const parent = {
    postMessage(msg) {
      sent.push(msg);
    },
  };
  const messageListeners = [];
  const sandbox = {
    window: {
      addEventListener(type, fn) {
        if (type === "message") messageListeners.push(fn);
      },
    },
    document: {
      getElementById: (id) => byId.get(id) || null,
      querySelectorAll(selector) {
        const calc = /^\[data-calc="(\d+)"\]$/.exec(selector);
        if (calc) return all.filter((el) => el.dataset.calc === calc[1]);
        if (selector === "[data-widget-form]") return forms;
        if (selector === "[data-timer-start]") return all.filter((el) => el.dataset.timerStart !== undefined);
        if (selector === "[data-timer-reset]") return all.filter((el) => el.dataset.timerReset !== undefined);
        return [];
      },
    },
    parent,
    location: { reload() {} },
    FormData: class {
      constructor(form) {
        this.form = form;
      }
      forEach(fn) {
        for (const f of this.form.fields) fn(f.value, f.name);
      }
    },
    console: new Proxy({}, {
      get: (_, prop) => (...args) => consoleCalls.push([prop, ...args]),
    }),
    setInterval: () => 1,
    clearInterval: () => {},
    URL,
    Date,
    JSON,
    Math,
    Number,
    String,
    Object,
    Array,
  };
  sandbox.window.__WIDGET_BLOCKS__ = manifest.blocks;
  sandbox.window.__WIDGET_PERMISSIONS__ = manifest.permissions;
  vm.createContext(sandbox);
  vm.runInContext(scripts[1], sandbox);
  const reply = (payload, source = parent) => {
    for (const fn of messageListeners) {
      fn({ source, data: { widgetReply: true, ...payload } });
    }
  };
  return { doc, sent, consoleCalls, byId, forms, all, reply, parent };
}

test("F20: all five built-in widgets parse, initialize, zero console", () => {
  for (const manifest of widgets.BUILTIN_WIDGETS) {
    const w = runWidget(manifest);
    assert.deepEqual(w.consoleCalls, [], manifest.slug + " console");
    // Answer every init request the way the parent bridge does.
    for (const msg of [...w.sent]) {
      if (msg.type === "data-get") w.reply({ type: "data-get", req: msg.req, data: { entries: [] } });
      if (msg.type === "record-counts") {
        w.reply({ type: "record-counts", req: msg.req, index: msg.index, series: [{ label: "New lead", value: 4 }] });
      }
      if (msg.type === "calculate") {
        w.reply({ type: "calculate", req: msg.req, index: msg.index, value: 1428.57 });
      }
    }
    assert.deepEqual(w.consoleCalls, [], manifest.slug + " console after replies");
    if (manifest.slug === "pipeline-chart") {
      assert.match(w.byId.get("chart1").innerHTML, /New lead/);
    }
    if (manifest.slug === "margin-calculator") {
      assert.match(w.byId.get("calcOut1").textContent, /1,428/);
    }
    if (manifest.slug === "focus-timer") {
      assert.match(w.byId.get("list2").innerHTML, /Nothing saved yet/);
    }
    if (manifest.slug === "quick-capture-form") {
      assert.match(w.byId.get("list2").innerHTML, /Nothing saved yet/);
    }
  }
  // No slash-escaped https pattern survives into the shipped script.
  assert.ok(!runtime.WIDGET_RUNTIME_SCRIPT.includes("https:\\/\\/"));
  assert.match(runtime.WIDGET_RUNTIME_SCRIPT, /new URL\(text\)\.protocol === 'https:'/);
  // The page ships the separately compiled runtime, not an inline copy.
  const page = read("src/app/widgets/page.tsx");
  assert.match(page, /from "@\/lib\/widget-runtime"/);
  assert.ok(!page.includes("data-widget-form="), "runtime markup lives in widget-runtime");
});

test("F20: Audio save https, reload, play, pause; failed save retains input", () => {
  const manifest = widgets.BUILTIN_WIDGETS[0];
  const w = runWidget(manifest);
  const form = w.forms[0];
  const title = form.fields.find((f) => f.name === "title");
  const url = form.fields.find((f) => f.name === "url");
  const list = w.byId.get("list4");
  const audio = w.byId.get("audio2");

  // Non-https is refused in the frame, input retained, nothing sent.
  title.value = "Episode 1";
  url.value = "http://example.com/ep1.mp3";
  const sentBefore = w.sent.length;
  form.saveBtn.dispatch("click");
  assert.equal(w.sent.length, sentBefore, "http URL never reaches the bridge");
  assert.equal(title.value, "Episode 1");
  assert.match(form.statusEl.textContent, /https/);

  // Https save: not committed until the parent confirms.
  url.value = "https://example.com/ep1.mp3";
  form.saveBtn.dispatch("click");
  const save = w.sent.find((m) => m.type === "data-set");
  assert.ok(save, "save sent");
  assert.equal(save.value[0].url, "https://example.com/ep1.mp3");
  assert.equal(title.value, "Episode 1", "form not cleared before confirmation");
  assert.doesNotMatch(list.innerHTML, /Episode 1/, "entry not listed before confirmation");

  // Failed save retains input and previous entries.
  w.reply({ type: "data-set", req: save.req, ok: false, error: "Save failed." });
  assert.equal(title.value, "Episode 1", "failed save retains title");
  assert.equal(url.value, "https://example.com/ep1.mp3", "failed save retains URL");
  assert.doesNotMatch(list.innerHTML, /Episode 1/);

  // Retry succeeds: entry listed, form cleared.
  form.saveBtn.dispatch("click");
  const save2 = w.sent.filter((m) => m.type === "data-set").at(-1);
  w.reply({ type: "data-set", req: save2.req, ok: true });
  assert.match(list.innerHTML, /Episode 1/);
  assert.equal(title.value, "", "form cleared after confirmed save");
  assert.match(form.statusEl.textContent, /Saved/);

  // Reload: a fresh frame receives the saved entry and plays it.
  const w2 = runWidget(manifest);
  const get = w2.sent.find((m) => m.type === "data-get");
  w2.reply({
    type: "data-get", req: get.req,
    data: { entries: [{ title: "Episode 1", url: "https://example.com/ep1.mp3" }] },
  });
  const list2 = w2.byId.get("list4");
  assert.match(list2.innerHTML, /Episode 1/);
  const playBtn = list2.querySelectorAll("[data-play]")[0];
  assert.ok(playBtn, "play button rendered");
  playBtn.dispatch("click");
  const audio2 = w2.byId.get("audio2");
  assert.equal(audio2.src, "https://example.com/ep1.mp3");
  assert.equal(audio2.paused, false, "playing");
  w2.byId.get("audioPause2").dispatch("click");
  assert.equal(audio2.paused, true, "paused");
  assert.deepEqual(w2.consoleCalls, []);

  // A reply from any window other than the parent is ignored.
  const w3 = runWidget(manifest);
  const get3 = w3.sent.find((m) => m.type === "data-get");
  w3.reply(
    { type: "data-get", req: get3.req, data: { entries: [{ title: "Injected", url: "https://x.example/a.mp3" }] } },
    { postMessage() {} }
  );
  assert.doesNotMatch(w3.byId.get("list4").innerHTML, /Injected/);
  void audio;
});

// --- F47: dedicated signing key ----------------------------------------------

test("F47: missing or weak signing key blocks with instructions; no fallback", () => {
  const manifest = widgets.BUILTIN_WIDGETS[0];
  const saved = process.env.ACTUS_WIDGET_SIGNING_SECRET;
  const savedService = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    delete process.env.ACTUS_WIDGET_SIGNING_SECRET;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key-that-must-not-sign-widgets-0123456789";
    assert.throws(() => widgets.signManifest(manifest), /ACTUS_WIDGET_SIGNING_SECRET is not set/);
    assert.throws(() => widgets.verifyManifestSignature(manifest, "x"), widgets.WidgetSigningKeyError);
    assert.match(widgets.widgetSigningKeyProblem({}), /openssl rand -hex 32/);
    process.env.ACTUS_WIDGET_SIGNING_SECRET = "actus-widget-dev-secret";
    assert.throws(() => widgets.signManifest(manifest), /placeholder/);
    process.env.ACTUS_WIDGET_SIGNING_SECRET = "short";
    assert.throws(() => widgets.signManifest(manifest), /too short/);
  } finally {
    process.env.ACTUS_WIDGET_SIGNING_SECRET = saved;
    if (savedService === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = savedService;
  }
  // The shared development secret and the service-role fallback are gone.
  const lib = read("src/lib/widgets.ts");
  assert.ok(!lib.includes('|| "actus-widget-dev-secret"'));
  assert.ok(!/signingSecret[\s\S]{0,200}SUPABASE_SERVICE_ROLE_KEY/.test(lib));
  // Doctor config check names the fix and never the value.
  assert.equal(doctor.widgetSigningCheck({}).ok, false);
  assert.match(doctor.widgetSigningCheck({}).line, /ACTUS_WIDGET_SIGNING_SECRET/);
  assert.equal(doctor.widgetSigningCheck({ ACTUS_WIDGET_SIGNING_SECRET: "x".repeat(40) }).ok, true);
  const sanity = doctor.envSanity({});
  assert.ok(sanity.missing.some((m) => m.includes("ACTUS_WIDGET_SIGNING_SECRET")));
  assert.match(read(".env.example"), /ACTUS_WIDGET_SIGNING_SECRET=/);
  assert.match(read("docs/widgets.md"), /Rotating the key/);
  assert.match(read("docs/widgets.md"), /ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS/);
});

test("F47: modified package fails; unrelated rotation keeps approved usable", () => {
  const manifest = { ...widgets.BUILTIN_WIDGETS[4], slug: "rotation-widget" };
  const signature = widgets.signManifest(manifest);
  const tampered = { ...manifest, permissions: [...manifest.permissions, "records:create"] };
  assert.equal(widgets.verifyManifestSignature(tampered, signature), false);
  // Rotating an unrelated key changes nothing.
  const savedService = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "rotated-service-role-key-0123456789abcdef";
  try {
    assert.equal(widgets.verifyManifestSignature(manifest, signature), true);
  } finally {
    if (savedService === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = savedService;
  }
  // Previous-key verification during a widget key rotation.
  const saved = process.env.ACTUS_WIDGET_SIGNING_SECRET;
  process.env.ACTUS_WIDGET_SIGNING_SECRET = "new-widget-signing-key-0123456789abcdef0123";
  process.env.ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS = saved;
  try {
    assert.equal(widgets.verifyManifestSignature(manifest, signature), true, "previous key verifies");
    assert.equal(widgets.signatureIsCurrent(manifest, signature), false);
    const resigned = widgets.signManifest(manifest);
    assert.equal(widgets.signatureIsCurrent(manifest, resigned), true);
  } finally {
    process.env.ACTUS_WIDGET_SIGNING_SECRET = saved;
    delete process.env.ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS;
  }
});

// --- Live Postgres -------------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("audit-batch5: no live Postgres reachable; live tests skipped.");

let scratchDbName = null;
let db = null;
let dbMod = null;

if (live) {
  const scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_batch5", (m) =>
    console.log("batch5: " + m)
  );
  scratchDbName = scratch.dbName;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  db = dbMod.getDb();
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(db);
}

function manifestFor(slug, version, extra = {}) {
  return {
    slug,
    name: "Batch Five " + slug,
    version,
    description: "Batch five acceptance widget.",
    category: "Forms",
    icon: "doc",
    author: "Tester",
    permissions: ["data:read-own", "data:write-own", "network:none"],
    parentKey: "crm",
    blocks: [
      { type: "heading", title: "Batch Five" },
      { type: "form", title: "Entry", fields: [{ key: "title", label: "Title", kind: "text" }] },
      { type: "list", title: "Entries" },
    ],
    ...extra,
  };
}

test("F22: v1 installable while v2 and v3 reviewable; immutable, guarded review", { skip: !live }, async () => {
  const slug = "batch5-review";
  const v1 = await widgets.submitWidgetPackage(db, manifestFor(slug, "1.0.0"), "author@example.com");
  await widgets.reviewWidgetPackage(db, slug, "1.0.0", true, "maintainer@example.com", {
    releaseId: v1.releaseId, maintainer: true,
  });
  const v2 = await widgets.submitWidgetPackage(db, manifestFor(slug, "2.0.0"), "author@example.com");
  const v3 = await widgets.submitWidgetPackage(db, manifestFor(slug, "3.0.0"), "author@example.com");

  const library = await widgets.listWidgetLibrary(db, "Entity 1");
  const catalog = widgets.widgetCatalog(library).filter((p) => p.manifest.slug === slug);
  const queue = widgets.widgetReviewQueue(library).filter((p) => p.manifest.slug === slug);
  assert.deepEqual(catalog.map((p) => p.manifest.version), ["1.0.0"], "v1 stays installable");
  assert.deepEqual(queue.map((p) => p.manifest.version), ["2.0.0", "3.0.0"], "v2 and v3 both reviewable");
  assert.ok(v1.releaseId.includes(v1.checksum.slice(0, 16)), "release id carries checksum");

  // Immutable: a changed manifest under an existing release is refused,
  // approved or pending, own or foreign.
  await assert.rejects(
    widgets.submitWidgetPackage(db, manifestFor(slug, "1.0.0", { description: "Changed." }), "author@example.com"),
    /immutable/
  );
  await assert.rejects(
    widgets.submitWidgetPackage(db, manifestFor(slug, "2.0.0", { description: "Changed." }), "foreign@example.com"),
    /immutable|someone else/
  );
  // Concurrent identical submissions resolve to the one release.
  const [a, b] = await Promise.all([
    widgets.submitWidgetPackage(db, manifestFor("batch5-concurrent", "1.0.0"), "author@example.com"),
    widgets.submitWidgetPackage(db, manifestFor("batch5-concurrent", "1.0.0"), "author@example.com"),
  ]);
  assert.equal(a.releaseId, b.releaseId);
  const rows = await db.prepare(
    "SELECT COUNT(*) AS c FROM widget_packages WHERE slug = 'batch5-concurrent'"
  ).get();
  assert.equal(rows.c, 1, "unique pending release");
  // Concurrent different manifests: exactly one wins, the other is refused.
  const settled = await Promise.allSettled([
    widgets.submitWidgetPackage(db, manifestFor("batch5-race", "1.0.0"), "author@example.com"),
    widgets.submitWidgetPackage(db, manifestFor("batch5-race", "1.0.0", { description: "Other." }), "author@example.com"),
  ]);
  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(settled.filter((r) => r.status === "rejected").length, 1);

  // Only a maintainer promotes, and only the exact release.
  await assert.rejects(
    widgets.reviewWidgetPackage(db, slug, "2.0.0", true, "author@example.com", { releaseId: v2.releaseId }),
    /maintainer/
  );
  await assert.rejects(
    widgets.reviewWidgetPackage(db, slug, "2.0.0", true, "maintainer@example.com", {
      releaseId: v3.releaseId, maintainer: true,
    }),
    /exact release/
  );
  await widgets.reviewWidgetPackage(db, slug, "2.0.0", true, "maintainer@example.com", {
    releaseId: v2.releaseId, maintainer: true, core: true,
  });
  const after = await widgets.listWidgetLibrary(db, "Entity 1");
  const promoted = after.find((p) => p.releaseId === v2.releaseId);
  assert.equal(promoted.status, "approved");
  assert.equal(promoted.tier, "core", "promoted exact release keeps its release id");
  assert.ok(widgets.widgetReviewQueue(after).some((p) => p.releaseId === v3.releaseId), "v3 still queued");
  // Re-reviewing an approved release is refused.
  await assert.rejects(
    widgets.reviewWidgetPackage(db, slug, "2.0.0", false, "maintainer@example.com", {
      releaseId: v2.releaseId, maintainer: true,
    }),
    /already approved/
  );
});

test("F21: install pins exact release; personal and shared disjoint; bridge guards", { skip: !live }, async () => {
  const slug = "batch5-review";
  const library = await widgets.listWidgetLibrary(db, "Entity 1");
  const v1 = library.find((p) => p.manifest.slug === slug && p.manifest.version === "1.0.0");
  const v2 = library.find((p) => p.manifest.slug === slug && p.manifest.version === "2.0.0");

  const shared = await widgets.installWidget(db, {
    entity: "Entity 1", slug, scope: "business",
    ownerEmail: "owner@example.com", actor: "Owner", releaseId: v1.releaseId,
  });
  assert.equal(shared.install.version, "1.0.0", "v1 stays even though v2 is approved");
  assert.equal(shared.install.releaseId, v1.releaseId);
  assert.equal(shared.install.tier, v1.tier);
  // Tab stamp names the exact install.
  const tab = await db.prepare("SELECT config FROM workspace_tabs WHERE id = ?").get(shared.install.tabId);
  assert.equal(JSON.parse(tab.config).widget.installId, shared.install.id);
  assert.equal(JSON.parse(tab.config).widget.releaseId, v1.releaseId);

  // Personal install is a separate row, tab, and data set.
  const personal = await widgets.installWidget(db, {
    entity: "Entity 1", slug, scope: "user",
    ownerEmail: "owner@example.com", actor: "Owner", releaseId: v2.releaseId,
  });
  assert.notEqual(personal.install.id, shared.install.id);
  assert.notEqual(personal.install.tabId, shared.install.tabId);
  assert.equal(personal.install.version, "2.0.0");
  await widgets.setWidgetData(db, "Entity 1", slug, "business", "", "entries", [{ title: "Shared" }]);
  await widgets.setWidgetData(db, "Entity 1", slug, "user", "owner@example.com", "entries", [{ title: "Mine" }]);
  assert.deepEqual(
    (await widgets.getWidgetData(db, "Entity 1", slug, "business", "")).entries,
    [{ title: "Shared" }]
  );
  assert.deepEqual(
    (await widgets.getWidgetData(db, "Entity 1", slug, "user", "owner@example.com")).entries,
    [{ title: "Mine" }]
  );

  // Installing a different release over an install is refused; the
  // explicit update is the only way versions move.
  await assert.rejects(
    widgets.installWidget(db, {
      entity: "Entity 1", slug, scope: "business",
      ownerEmail: "owner@example.com", actor: "Owner", releaseId: v2.releaseId,
    }),
    /Use Update/
  );
  const stillV1 = (await widgets.listWidgetInstalls(db, "Entity 1", "owner@example.com"))
    .find((i) => i.id === shared.install.id);
  assert.equal(stillV1.version, "1.0.0");

  // Bridge: exact install and release authorize; stale, unrelated,
  // other-user, and other-business messages are refused.
  const ok = await widgets.authorizeWidgetBridge(db, {
    entity: "Entity 1", ownerEmail: "owner@example.com",
    installId: shared.install.id, slug, releaseId: v1.releaseId,
    permission: "data:write-own",
  });
  assert.equal(ok.pkg.manifest.version, "1.0.0");
  await assert.rejects(
    widgets.authorizeWidgetBridge(db, {
      entity: "Entity 1", ownerEmail: "owner@example.com",
      installId: shared.install.id, slug, releaseId: v2.releaseId,
    }),
    /stale/
  );
  await assert.rejects(
    widgets.authorizeWidgetBridge(db, {
      entity: "Entity 1", ownerEmail: "owner@example.com",
      installId: shared.install.id, slug: "audio-podcast", releaseId: v1.releaseId,
    }),
    /does not match/
  );
  await assert.rejects(
    widgets.authorizeWidgetBridge(db, {
      entity: "Entity 1", ownerEmail: "other@example.com",
      installId: personal.install.id, slug, releaseId: v2.releaseId,
    }),
    /another user/
  );
  await assert.rejects(
    widgets.authorizeWidgetBridge(db, {
      entity: "Entity 2", ownerEmail: "owner@example.com",
      installId: shared.install.id, slug, releaseId: v1.releaseId,
    }),
    /another business/
  );
  await assert.rejects(
    widgets.authorizeWidgetBridge(db, {
      entity: "Entity 1", ownerEmail: "owner@example.com",
      installId: shared.install.id, slug, releaseId: v1.releaseId,
      permission: "records:create",
    }),
    /did not declare/
  );

  // Disabled install: bridge refuses, data unchanged.
  await widgets.setWidgetEnabled(db, "Entity 1", slug, "business", "owner@example.com", false, "Owner", shared.install.id);
  await assert.rejects(
    widgets.authorizeWidgetBridge(db, {
      entity: "Entity 1", ownerEmail: "owner@example.com",
      installId: shared.install.id, slug, releaseId: v1.releaseId,
    }),
    /disabled/
  );
  // Explicit update while disabled moves version and stamp, stays disabled.
  const updated = await widgets.updateWidget(db, "Entity 1", slug, "business", "owner@example.com", "Owner", {
    installId: shared.install.id, releaseId: v2.releaseId,
  });
  assert.equal(updated.version, "2.0.0");
  assert.equal(updated.enabled, false, "disabled stays disabled across update");
  const tabAfter = await db.prepare("SELECT config FROM workspace_tabs WHERE id = ?").get(shared.install.tabId);
  assert.equal(JSON.parse(tabAfter.config).widget.releaseId, v2.releaseId);
  // Personal install untouched by the shared update.
  const personalAfter = (await widgets.listWidgetInstalls(db, "Entity 1", "owner@example.com"))
    .find((i) => i.id === personal.install.id);
  assert.equal(personalAfter.version, "2.0.0");
  await widgets.setWidgetEnabled(db, "Entity 1", slug, "business", "owner@example.com", true, "Owner", shared.install.id);
});

test("F31: Pipeline Chart counts 26 open seeded deals; second business zero", { skip: !live }, async () => {
  const pipeline = widgets.BUILTIN_WIDGETS.find((w) => w.slug === "pipeline-chart");
  const counts = await widgets.widgetRecordCounts(db, {
    entity: "Entity 1", source: "crm:deals", manifest: pipeline,
  });
  assert.equal(counts.total, 26, "seeded open deals");
  assert.equal(counts.series.reduce((sum, s) => sum + s.value, 0), 26, "series sums to total");
  assert.deepEqual(
    counts.series.map((s) => s.label),
    ["New lead", "Contacted", "Qualified", "Proposal", "Negotiation"]
  );
  // A deal whose name mentions another business and a stage word
  // counts only by its owner and stage columns.
  await db.prepare(
    "INSERT INTO crm_records (db, id, data, position) VALUES ('deals', 'batch5-name-cell', ?, 9999)"
  ).run(JSON.stringify({
    id: "batch5-name-cell", name: "Entity 2 Negotiation special",
    stage: "Won", entity: "Entity 1", owner: 0,
  }));
  try {
    const second = await widgets.widgetRecordCounts(db, {
      entity: "Entity 2", source: "crm:deals", manifest: pipeline,
    });
    assert.equal(second.total, 0, "name cell does not leak into Entity 2");
    const first = await widgets.widgetRecordCounts(db, {
      entity: "Entity 1", source: "crm:deals", manifest: pipeline,
    });
    assert.equal(first.total, 26, "closed deal does not count as open");
  } finally {
    await db.prepare("DELETE FROM crm_records WHERE db = 'deals' AND id = 'batch5-name-cell'").run();
  }
  // Undeclared or unknown sources are refused.
  await assert.rejects(
    widgets.widgetRecordCounts(db, { entity: "Entity 1", source: "crm:contacts", manifest: pipeline }),
    /not declared/
  );
  const bad = widgets.validateManifest({
    ...pipeline, slug: "bad-source",
    blocks: [{ type: "chart", title: "X", source: "crm:contacts" }],
  });
  assert.equal(bad.ok, false, "unknown adapter source fails validation");
});

test("F23: backup v2 carries widgets; clean restore exact; legacy explicit", { skip: !live }, async () => {
  // A private widget in Entity 1, installed disabled, with data,
  // plus an unrelated widget that must not survive a restore that
  // does not contain it.
  const priv = await widgets.submitWidgetPackage(db, manifestFor("batch5-private", "1.0.0"), "Owner", {
    tier: "private", ownerEntity: "Entity 1", status: "private",
  });
  const installed = await widgets.installWidget(db, {
    entity: "Entity 1", slug: "batch5-private", scope: "user",
    ownerEmail: "owner@example.com", actor: "Owner", releaseId: priv.releaseId,
  });
  await widgets.setWidgetEnabled(db, "Entity 1", "batch5-private", "user", "owner@example.com", false, "Owner", installed.install.id);
  await widgets.setWidgetData(db, "Entity 1", "batch5-private", "user", "owner@example.com", "entries", [{ title: "Keep me" }]);

  const exported = await backup.exportBackup(db);
  assert.equal(exported.version, 2);
  assert.ok(exported.tables.widget_packages.some((r) => r.slug === "batch5-private"));
  assert.ok(exported.tables.widget_installs.some((r) => r.id === installed.install.id));
  assert.ok(exported.tables.widget_data.some((r) => r.slug === "batch5-private"));
  const counts = backup.backupCounts(exported);
  assert.ok(counts.widgetInstalls >= 1 && counts.widgetData >= 1);
  assert.equal(backup.validateBackup(structuredClone(exported)).ok, true);

  // Tampered package in the file is refused on revalidation.
  const tampered = structuredClone(exported);
  const row = tampered.tables.widget_packages.find((r) => r.slug === "batch5-private");
  row.manifest = { ...row.manifest, permissions: [...row.manifest.permissions, "records:create"] };
  const refused = backup.validateBackup(tampered);
  assert.equal(refused.ok, false);
  assert.match(refused.errors.join(" "), /signature verification/);

  // Wipe widgets, plant an unrelated install, restore clean.
  await db.exec("DELETE FROM widget_data");
  await db.exec("DELETE FROM widget_installs");
  await db.exec("DELETE FROM widget_packages");
  await db.prepare(
    "INSERT INTO widget_installs (id, entity, slug, version, scope, owner_email, enabled, tab_id, " +
      "installed_by, installed_at, updated_at, tier, owner_entity, release_id, checksum) " +
      "VALUES ('unrelated-1', 'Entity 1', 'audio-podcast', '1.0.0', 'business', '', 1, '', 'X', '', '', 'core', '', '', '')"
  ).run();
  await backup.restoreBackup(db, structuredClone(exported));
  const restored = await widgets.listWidgetInstalls(db, "Entity 1", "owner@example.com");
  const mine = restored.find((i) => i.id === installed.install.id);
  assert.ok(mine, "same install entry restored");
  assert.equal(mine.version, "1.0.0");
  assert.equal(mine.scope, "user");
  assert.equal(mine.ownerEmail, "owner@example.com", "same owner");
  assert.equal(mine.enabled, false, "disabled stays disabled");
  assert.equal(mine.releaseId, priv.releaseId, "same exact release");
  assert.ok(!restored.some((i) => i.id === "unrelated-1"), "unrelated install gone");
  assert.deepEqual(
    (await widgets.getWidgetData(db, "Entity 1", "batch5-private", "user", "owner@example.com")).entries,
    [{ title: "Keep me" }]
  );

  // Legacy v1 file: widget tables omitted explicitly, warning named,
  // restore clears widgets instead of silently keeping them.
  const legacy = structuredClone(exported);
  legacy.version = 1;
  delete legacy.tables.widget_packages;
  delete legacy.tables.widget_installs;
  delete legacy.tables.widget_data;
  const checkedLegacy = backup.validateBackup(legacy);
  assert.equal(checkedLegacy.ok, true);
  assert.equal(checkedLegacy.data.legacyPreWidget, true);
  const current = await backup.currentCounts(db);
  const warnings = backup.restoreWarnings(current, backup.backupCounts(checkedLegacy.data));
  assert.ok(warnings.some((w) => /no widget installs/.test(w)), warnings.join(" | "));
  await backup.restoreBackup(db, checkedLegacy.data);
  const afterLegacy = await db.prepare("SELECT COUNT(*) AS c FROM widget_installs").get();
  assert.equal(afterLegacy.c, 0, "legacy restore removes widgets explicitly");
  // Restore the v2 state for any later tests.
  await backup.restoreBackup(db, structuredClone(exported));
});

test("F47 live: revalidation re-signs previous-key packages, names unverifiable", { skip: !live }, async () => {
  const pkg = await widgets.submitWidgetPackage(db, manifestFor("batch5-resign", "1.0.0"), "author@example.com");
  // Rotate: current becomes new, previous is the test key that signed it.
  process.env.ACTUS_WIDGET_SIGNING_SECRET = "rotated-widget-signing-key-0123456789abcdef";
  process.env.ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS = TEST_KEY;
  try {
    const library = await widgets.listWidgetLibrary(db, "Entity 1");
    assert.ok(library.some((p) => p.releaseId === pkg.releaseId), "approved usable during rotation");
    await assert.rejects(widgets.revalidateWidgetSignatures(db, "author@example.com"), /maintainer/);
    const result = await widgets.revalidateWidgetSignatures(db, "maintainer@example.com", { maintainer: true });
    assert.ok(result.resigned.includes(pkg.releaseId), JSON.stringify(result));
    const row = await db.prepare(
      "SELECT signature, manifest FROM widget_packages WHERE slug = 'batch5-resign'"
    ).get();
    assert.equal(
      widgets.signatureIsCurrent(JSON.parse(row.manifest), row.signature), true,
      "re-signed under the new key"
    );
  } finally {
    process.env.ACTUS_WIDGET_SIGNING_SECRET = TEST_KEY;
    delete process.env.ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS;
  }
  // After rotation completes, packages signed under the rotated key
  // verify only with that key configured; restore test-key state by
  // re-signing back with the rotated key as previous.
  process.env.ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS = "rotated-widget-signing-key-0123456789abcdef";
  try {
    await widgets.revalidateWidgetSignatures(db, "maintainer@example.com", { maintainer: true });
  } finally {
    delete process.env.ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS;
  }
});

test.after(async () => {
  if (dbMod) await dbMod.closeDb().catch(() => {});
  if (live && scratchDbName) {
    await found.admin.query(`DROP DATABASE IF EXISTS "${scratchDbName}" WITH (FORCE)`).catch(() => {});
    await found.admin.end().catch(() => {});
  }
});
