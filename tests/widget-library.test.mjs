// Widget Library (Dec 15, 2026): installable sub-tab plugins.
// Declarative signed manifests, declared permissions, sandboxed
// runtime, per-business isolation, AI builder, GitHub submission
// review queue, private GitHub install, core/community badges.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const widgets = await import("../src/lib/widgets.ts");
const page = fs.readFileSync(path.join(root, "src/app/widgets/page.tsx"), "utf8");
const route = fs.readFileSync(path.join(root, "src/app/api/widgets/route.ts"), "utf8");
const app = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const migration = fs.readFileSync(path.join(root, "supabase/migrations/0025_widget_library.sql"), "utf8");

test("included library has the five example widgets, all valid and signed", () => {
  const slugs = widgets.BUILTIN_WIDGETS.map((w) => w.slug);
  assert.deepEqual(slugs, ["audio-podcast", "pipeline-chart", "margin-calculator", "focus-timer", "quick-capture-form"]);
  for (const manifest of widgets.BUILTIN_WIDGETS) {
    const checked = widgets.validateManifest(manifest);
    assert.equal(checked.ok, true, manifest.slug + JSON.stringify(checked.errors || []));
    assert.equal(widgets.verifyManifestSignature(manifest, widgets.signManifest(manifest)), true);
    assert.ok(widgets.runWidgetSecurityChecks(manifest).every((c) => c.ok), manifest.slug);
  }
  const podcast = widgets.BUILTIN_WIDGETS[0];
  assert.ok(podcast.blocks.some((b) => b.type === "audio-player"));
  assert.ok(podcast.permissions.includes("audio:play"));
});

test("tampered manifest fails signature verification", () => {
  const manifest = { ...widgets.BUILTIN_WIDGETS[0] };
  const signature = widgets.signManifest(manifest);
  const tampered = { ...manifest, permissions: [...manifest.permissions, "records:create"] };
  assert.equal(widgets.verifyManifestSignature(tampered, signature), false);
});

test("arbitrary code, HTML, and unknown permissions are rejected", () => {
  const base = widgets.BUILTIN_WIDGETS[4];
  for (const bad of [
    { ...base, slug: "evil-1", blocks: [{ type: "html", body: "<script>alert(1)</script>" }] },
    { ...base, slug: "evil-2", permissions: ["network:fetch"] },
    { ...base, slug: "evil-3", description: "x <script>alert(1)</script>" },
    { ...base, slug: "evil-4", blocks: [{ type: "calculator", formula: "process.exit()", inputs: [] }] },
    { ...base, slug: "evil-5", blocks: [{ type: "audio-player", src: "http://example.com/a.mp3" }], permissions: ["audio:play"] },
  ]) {
    assert.equal(widgets.validateManifest(bad).ok, false, bad.slug);
  }
});

test("permission must be declared for the block that needs it", () => {
  const base = widgets.BUILTIN_WIDGETS[0];
  const noAudioPerm = { ...base, slug: "podcast-2", permissions: ["data:read-own", "data:write-own"] };
  assert.equal(widgets.validateManifest(noAudioPerm).ok, false);
  assert.equal(widgets.widgetMay(base, "audio:play"), true);
  assert.equal(widgets.widgetMay(base, "records:create"), false);
});

test("calculator evaluates arithmetic only", () => {
  assert.equal(widgets.evaluateFormula("(materials + hours * rate) / (1 - margin / 100)",
    { materials: 400, hours: 8, rate: 75, margin: 30 }), 1428.5714285714287);
  assert.throws(() => widgets.evaluateFormula("alert(1); x", {}));
});

test("AI builder drafts a podcast widget from a prompt, pending review shape", () => {
  const draft = widgets.draftWidgetFromPrompt(
    'An audio-only podcast widget called Morning Show with saved episodes', "Brendan Steele");
  assert.equal(draft.name, "Morning Show");
  assert.equal(draft.category, "Media");
  assert.ok(draft.blocks.some((b) => b.type === "audio-player"));
  assert.ok(draft.permissions.includes("audio:play"));
  assert.equal(widgets.validateManifest(draft).ok, true);
  const timer = widgets.draftWidgetFromPrompt("A 45 minute focus timer", "Brendan Steele");
  assert.equal(timer.blocks.find((b) => b.type === "timer").minutes, 45);
});

test("GitHub submission and private install URLs resolve to manifest files", () => {
  assert.deepEqual(
    widgets.githubManifestCandidates("https://github.com/you/my-widget/blob/main/widget.json"),
    ["https://raw.githubusercontent.com/you/my-widget/main/widget.json"]);
  assert.ok(widgets.githubManifestCandidates("https://github.com/you/my-widget")
    .includes("https://raw.githubusercontent.com/you/my-widget/main/widget.json"));
  assert.ok(widgets.githubManifestCandidates("https://github.com/actuserp/actus-erp/pull/42").length > 0);
  assert.deepEqual(widgets.githubManifestCandidates("https://example.com/widget.json"), []);
  assert.deepEqual(widgets.githubManifestCandidates("javascript:alert(1)"), []);
});

test("security checks cover code, permissions, network, audio, formula, size", () => {
  const ids = widgets.runWidgetSecurityChecks(widgets.BUILTIN_WIDGETS[0]).map((c) => c.id);
  assert.deepEqual(ids, ["declarative", "permissions", "network", "audio", "formula", "size", "records"]);
});

test("migration creates packages, installs, and business-scoped data", () => {
  for (const table of ["widget_packages", "widget_installs", "widget_data"]) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`));
  }
  assert.match(migration, /UNIQUE \(entity, slug, scope, owner_email\)/);
  assert.match(migration, /tier TEXT/);
  assert.match(migration, /owner_entity TEXT/);
});

test("library page: exact shell, search, categories, badges, review queue", () => {
  assert.match(page, /StandaloneShell active="widgets"/);
  assert.match(page, /Search widgets/);
  for (const label of ["Core", "Community", "Private", "Review queue", "Approve for core",
    "Approve community", "Request changes", "Reject", "Build a widget with AI",
    "Offer a widget to the library", "Install a private widget from GitHub",
    "Add just for me", "Update to", "Disable", "Remove"]) {
    assert.ok(page.includes(label), label);
  }
});

test("runtime is sandboxed with CSP and a permission bridge", () => {
  assert.match(page, /sandbox="allow-scripts"/);
  assert.ok(!page.includes("allow-same-origin"));
  assert.match(page, /Content-Security-Policy/);
  assert.match(page, /connect-src 'none'/);
  assert.match(page, /postMessage/);
});

test("sidebar has Add widget and search finds the library", () => {
  assert.match(app, /railAddWidgetBtn/);
  assert.match(app, /Add widget/);
  assert.match(app, /Widget Library/);
  assert.match(app, /widgets: \{ label: "Widget Library"/);
});

test("API enforces session, business scope, manage role, and permissions", () => {
  assert.match(route, /getSessionUser/);
  assert.match(route, /resolveConstraintEntity/);
  assert.match(route, /Admin or Manager only for business-wide widgets/);
  for (const action of ["install", "enable", "disable", "update", "uninstall",
    "ai-draft", "submit", "submit-github", "install-github", "review",
    "data-get", "data-set", "record-counts", "calculate"]) {
    assert.ok(route.includes(`"${action}"`), action);
  }
  assert.match(route, /widgetMay/);
});
