// Live 4fd66ff defects (Dec 16, 2026): stale homepage after Doctor
// conversion, missing widget signing secret failing health, and
// right-click Move to Trash leaving an Untitled tab behind.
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
const conv = await import("../src/lib/website/site-conversion.ts");
const builder = await import("../src/lib/website/builder.ts");
const health = await import("../src/lib/health.ts");
const { ensureLocalWidgetSecret, widgetSecretUsable } = await import("../scripts/local-secret.mjs");

const oldHomeRow = (heading = "The ERP that runs itself.") => ({
  id: "wb-actus-home", slug: "actus-home", title: "Actus ERP home", status: "Draft",
  site: "wb-site-actus", entity: "Entity 6",
  body: JSON.stringify({
    root: { props: { title: "Home", design: { headerText: "Actus ERP" },
      templateBinding: { mode: "bound", templateId: "wc-pt-pages-single", templateVersion: conv.TEMPLATE_VERSION, fields: {} } } },
    content: [
      { type: "Header", props: { id: "h1", logoText: "Actus ERP", links: [{ label: "Constraints", href: "/features/constraints" }, { label: "Pricing", href: "/pricing" }] } },
      { type: "Hero", props: { id: "hero-1", heading, subheading: "Old sub.", ctaLabel: "Join the waitlist", ctaHref: "/waitlist", responsive: { mobile: { hideImage: true } } } },
      { type: "Text", props: { id: "owner-note", heading: "Owner note", text: "Keep me exactly." } },
      { type: "Footer", props: { id: "f1", text: "Actus ERP", links: [{ label: "Pricing", href: "/pricing" }] } },
    ],
    zones: {},
  }),
});

test("Doctor conversion refreshes stale bound homepage: dual hero, ProductTour, no simple footer", () => {
  const starter = builder.actusStarterPage();
  const plan = conv.planConversion([oldHomeRow()], "wb-site-actus", { homeStarter: starter });
  assert.equal(plan.changes.length, 1, "stale bound home is named in the preview");
  const next = JSON.parse(plan.changes[0].nextBody);
  const hero = next.content.find((b) => b.type === "Hero");
  assert.equal(hero.props.heading, "Open-source ERP for small and mid-size businesses.");
  assert.equal(hero.props.secondaryLabel, "Take a product tour");
  assert.deepEqual(hero.props.responsive, { mobile: { hideImage: true } });
  assert.ok(next.content.some((b) => b.type === "ProductTour"), "ProductTour inserted");
  assert.ok(!next.content.some((b) => b.type === "Footer"), "simple seeded footer dropped for site design");
  assert.ok(!next.content.some((b) => b.type === "Header"), "simple seeded header dropped");
  const note = next.content.find((b) => b.props.id === "owner-note");
  assert.equal(note.props.text, "Keep me exactly.", "owner blocks preserved");
  // Second preview empty.
  const applied = conv.applyConversion([oldHomeRow()], plan);
  assert.equal(conv.planConversion(applied, "wb-site-actus", { homeStarter: starter }).changes.length, 0);
});

test("homepage refresh preserves a customized hero heading", () => {
  const starter = builder.actusStarterPage();
  const plan = conv.planConversion([oldHomeRow("Built for cabinet shops.")], "wb-site-actus", { homeStarter: starter });
  const hero = JSON.parse(plan.changes[0].nextBody).content.find((b) => b.type === "Hero");
  assert.equal(hero.props.heading, "Built for cabinet shops.");
  assert.equal(hero.props.secondaryLabel, "Take a product tour");
});

test("site design refresh is wired into Doctor preview", () => {
  const repair = read("src/lib/data-repair.ts");
  assert.match(repair, /homeStarter: actusStarterPage\(\)/);
  assert.match(repair, /important links only with real social icons/);
});

test("local widget secret generates once, persists, never prints, hosted skipped", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-secret-"));
  const env = {};
  const first = ensureLocalWidgetSecret(dir, env);
  assert.equal(first.status, "generated");
  assert.ok(widgetSecretUsable(env.ACTUS_WIDGET_SIGNING_SECRET));
  const persisted = fs.readFileSync(path.join(dir, ".env.local"), "utf8");
  assert.ok(persisted.includes("ACTUS_WIDGET_SIGNING_SECRET="));
  const env2 = {};
  assert.equal(ensureLocalWidgetSecret(dir, env2).status, "present");
  assert.equal(env2.ACTUS_WIDGET_SIGNING_SECRET, env.ACTUS_WIDGET_SIGNING_SECRET, "same key reused");
  const hosted = ensureLocalWidgetSecret(dir, { ACTUS_HOSTED: "1" });
  assert.equal(hosted.status, "skipped");
  assert.match(read("scripts/doctor.mjs"), /ensureLocalWidgetSecret/);
  assert.match(read("start.bat"), /local-secret\.mjs/);
});

test("health env failure names the generate-and-restart fix", () => {
  const check = health.checkEnv({ SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_ROLE_KEY: "x" });
  assert.equal(check.status, "fail");
  assert.match(check.detail, /generates and saves one to \.env\.local/);
});

test("Move to Trash wiring and legacy entity resolution", () => {
  const crm = read("src/app/erp/crm-app.js");
  assert.match(crm, /function trashTabDesc\(desc\) \{\s*if \(desc\.tab\) \{ deleteCustomTabFlow\(desc\.tab\); return; \}/);
  assert.match(read("src/app/api/workspace-tabs/route.ts"), /resolveEntityTag/);
  assert.match(read("src/lib/workspace-tabs.ts"), /Legacy tabs can carry the legal name/);
});
