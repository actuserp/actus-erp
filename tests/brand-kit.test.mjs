// Brand Kit (Dec 16, 2026): one brand board per business under
// Marketing/advertising, plus the location list-view filter that
// closes the collect11 gap (location grants now narrow generic
// invoice and expense lists, not only the accounting reports).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");
const subpages = JSON.parse(read("seed-data", "subpages.json"));
const clientJs = read("src", "app", "erp", "crm-app.js");
const routeTs = read("src", "app", "api", "brand-kit", "route.ts");
const stateTs = read("src", "lib", "state.ts");
const seedRowsTs = read("src", "app", "api", "seed-rows", "route.ts");
const migration = read("supabase", "migrations", "0036_brand_kit.sql");
const repairTs = read("src", "lib", "data-repair.ts");

const bk = await import("../src/lib/brand-kit.ts");
const access = await import("../src/lib/company-access.ts");

test("Brand Kit tab sits under Marketing/advertising, separate from Website", () => {
  const marketing = subpages.marketing.map((s) => s.key || s.label);
  assert.ok(marketing.includes("brand-kit"), "marketing subpages carry brand-kit");
  const tab = subpages.marketing.find((s) => s.key === "brand-kit");
  assert.equal(tab.label, "Brand Kit");
  assert.ok(!(subpages.website || []).some((s) => s.key === "brand-kit"), "not under Website");
  assert.match(clientJs, /m\.label = "Marketing\/advertising"/);
  assert.match(clientJs, /dbKey === "marketing:brand-kit"\) \{ renderBrandKit\(\); return; \}/);
  // Brand board preview pieces: swatches, specimens, logo area,
  // voice examples, template, social, and asset lists.
  for (const marker of [
    "brandkit-swatch-chip", "brandkit-specimen", "brandkit-logo-art",
    "brandkit-example", '"Templates"', '"Social profiles"', '"Assets"',
    '"Logo variants"', '"Colors"', '"Fonts"', "Voice and tone", "Guidelines",
    "Edit Brand Kit", "Save Brand Kit",
  ]) {
    assert.ok(clientJs.includes(marker), `client renders ${marker}`);
  }
});

test("normalize keeps every field and drops unsafe values", () => {
  const kit = bk.normalizeBrandKit({
    brandName: "  Acme Builds  ",
    tagline: "Done right.",
    logos: [{ name: "Primary", url: "javascript:alert(1)", usage: "Header" }],
    colors: [{ name: "Green", hex: "16685A", usage: "Buttons" }, { name: "Bad", hex: "red", usage: "" }],
    fonts: [{ name: "Headings", family: "Georgia, serif", usage: "Titles", sample: "Hello" }],
    voice: "Plain.",
    tone: "Warm.",
    voiceExamples: ["One.", ""],
    templates: [{ name: "Cover", kind: "Doc", url: "https://example.com/cover", notes: "" }],
    socialProfiles: [{ platform: "Instagram", handle: "@acme", url: "" }],
    assets: [{ name: "Photos", kind: "Photos", url: "/assets/photos", notes: "" }],
    guidelines: "Clear space.",
    junk: "dropped",
  });
  assert.equal(kit.brandName, "Acme Builds");
  assert.equal(kit.logos[0].url, "", "script link dropped");
  assert.equal(kit.colors[0].hex, "#16685a");
  assert.equal(kit.colors[1].hex, "", "non-hex color blanked");
  assert.equal(kit.fonts[0].sample, "Hello");
  assert.deepEqual(kit.voiceExamples, ["One."]);
  assert.equal(kit.templates[0].url, "https://example.com/cover");
  assert.equal(kit.socialProfiles[0].handle, "@acme");
  assert.equal(kit.assets[0].url, "/assets/photos");
  assert.equal(kit.guidelines, "Clear space.");
  assert.equal("junk" in kit, false);
});

test("Demo kit is fictional and seeded by migration 0036 for Entity 1", () => {
  const demo = bk.demoBrandKit();
  assert.equal(demo.brandName, "Demo Company");
  assert.ok(demo.logos.length >= 3 && demo.colors.length >= 4 && demo.fonts.length >= 2);
  assert.ok(demo.templates.length && demo.socialProfiles.length && demo.assets.length);
  assert.ok(demo.voice && demo.tone && demo.voiceExamples.length && demo.guidelines);
  const text = JSON.stringify(demo) + migration;
  for (const real of ["Brendan", "Kristen", "Steele", "Sage", "Millie", "Hudson"]) {
    assert.ok(!text.includes(real), `sample data names no real person: ${real}`);
  }
  assert.match(migration, /CREATE TABLE IF NOT EXISTS brand_kits/);
  assert.match(migration, /'Entity 1'/);
  assert.match(migration, /ON CONFLICT \(entity\) DO NOTHING/);
  assert.ok(migration.includes("Demo Company"));
});

/* In-memory brand_kits table with the prepare shapes brand-kit.ts
   uses, so save, reload, and Doctor ensure run without Postgres. */
function fakeDb() {
  const rows = new Map();
  return {
    rows,
    prepare(sql) {
      return {
        async all() {
          if (sql.includes("SELECT 1 FROM brand_kits")) return [{ "?column?": 1 }];
          if (sql.includes("SELECT entity FROM brand_kits")) {
            return [...rows.keys()].map((entity) => ({ entity }));
          }
          throw new Error("unexpected all: " + sql);
        },
        async get(entity) {
          const row = rows.get(entity);
          return row ? { data_json: row.data, updated_at: row.updatedAt, updated_by: row.updatedBy } : undefined;
        },
        async run(entity, data, createdAt, updatedAt, updatedBy) {
          if (sql.includes("DO NOTHING") && rows.has(entity)) return;
          rows.set(entity, { data, createdAt, updatedAt, updatedBy });
        },
      };
    },
  };
}

test("save persists per business and reloads the same kit", async () => {
  const db = fakeDb();
  const before = await bk.getBrandKit(db, "Entity 2");
  assert.equal(before.exists, false);
  await bk.saveBrandKit(db, {
    entity: "Entity 2",
    kit: { ...bk.blankBrandKit("Second Company"), tagline: "Second tagline" },
    updatedBy: "Test User",
  });
  const after = await bk.getBrandKit(db, "Entity 2");
  assert.equal(after.exists, true);
  assert.equal(after.kit.brandName, "Second Company");
  assert.equal(after.kit.tagline, "Second tagline");
  const other = await bk.getBrandKit(db, "Entity 3");
  assert.equal(other.exists, false, "another business does not see the saved kit");
});

test("Doctor ensure adds missing kits once and never overwrites edits", async () => {
  const db = fakeDb();
  const entities = [
    { tag: "Entity 1", legalName: "Demo Company" },
    { tag: "Entity 2", legalName: "Second Company" },
  ];
  assert.deepEqual(await bk.missingBrandKits(db, ["Entity 1", "Entity 2"]), ["Entity 1", "Entity 2"]);
  const added = await bk.ensureBrandKits(db, { entities, demoTag: "Entity 1", actor: "Actus doctor" });
  assert.deepEqual(added, ["Entity 1", "Entity 2"]);
  assert.equal((await bk.getBrandKit(db, "Entity 1")).kit.brandName, "Demo Company");
  assert.equal((await bk.getBrandKit(db, "Entity 2")).kit.brandName, "Second Company");
  assert.equal((await bk.getBrandKit(db, "Entity 2")).kit.tagline, "", "real business gets a blank starter");
  // User edit, then a second Doctor run: nothing added, edit kept.
  await bk.saveBrandKit(db, {
    entity: "Entity 2",
    kit: { ...bk.blankBrandKit("Second Company"), tagline: "Edited by the user" },
    updatedBy: "Test User",
  });
  const again = await bk.ensureBrandKits(db, { entities, demoTag: "Entity 1", actor: "Actus doctor" });
  assert.deepEqual(again, [], "second preview is empty");
  assert.equal((await bk.getBrandKit(db, "Entity 2")).kit.tagline, "Edited by the user");
  assert.match(repairTs, /Brand Kit tab record added for/);
  assert.match(repairTs, /brandKitsMissing\.length > 0/);
});

test("API route enforces business assignment and edit roles on the server", () => {
  assert.match(routeTs, /getSessionUser/);
  assert.match(routeTs, /403/);
  assert.match(routeTs, /session\.entities\.includes\(entity\)/);
  assert.match(routeTs, /EDIT_ROLES/);
  assert.match(routeTs, /saveBrandKit\(getDb\(\), \{/);
});

/* ---------------- location list-view filter ---------------- */

const invoiceCols = [["Invoice"], ["Company"], ["Amount", "money"], ["Location"], ["Entity"]];
const invoiceRows = [
  ["inv1", "INV-1", "Acme", 100, "Fort Mill", "Entity 1"],
  ["inv2", "INV-2", "Beta", 200, "Remote", "Entity 1"],
  ["inv3", "INV-3", "Gamma", 300, "", "Entity 1"],
  ["inv4", "INV-4", "Delta", 400, "Remote", "Entity 2"],
];

test("location-restricted user sees only granted locations in lists", () => {
  const grants = access.locationGrantsByEntity("Staff", [
    { entity: "Entity 1", locationName: "Fort Mill" },
  ]);
  const visible = access.filterSeedRowsByLocation(
    "accounting:invoices-and-payments", invoiceCols, invoiceRows, grants);
  // Fort Mill in Entity 1, plus Entity 2 untouched (no grant rows
  // there means no narrowing). Remote and No location in Entity 1
  // stay hidden.
  assert.deepEqual(visible.map((r) => r[0]), ["inv1", "inv4"]);
  const expenses = access.filterSeedRowsByLocation(
    "accounting:expenses-and-receipts", invoiceCols, invoiceRows, grants);
  assert.deepEqual(expenses.map((r) => r[0]), ["inv1", "inv4"]);
});

test("No location rows need an explicit grant", () => {
  const grants = access.locationGrantsByEntity("Staff", [
    { entity: "Entity 1", locationName: "Fort Mill" },
    { entity: "Entity 1", locationName: "__none__" },
  ]);
  const visible = access.filterSeedRowsByLocation(
    "accounting:invoices-and-payments", invoiceCols, invoiceRows, grants);
  assert.deepEqual(visible.map((r) => r[0]), ["inv1", "inv3", "inv4"]);
});

test("Admin and Owner bypass, no grants means no narrowing", () => {
  for (const role of ["Admin", "Owner"]) {
    const grants = access.locationGrantsByEntity(role, [
      { entity: "Entity 1", locationName: "Fort Mill" },
    ]);
    assert.equal(grants, null, `${role} bypasses`);
    assert.equal(
      access.filterSeedRowsByLocation("accounting:invoices-and-payments", invoiceCols, invoiceRows, grants).length,
      4);
  }
  assert.equal(access.locationGrantsByEntity("Staff", []), null);
});

test("tables where Location means something else stay unscoped", () => {
  const grants = access.locationGrantsByEntity("Staff", [
    { entity: "Entity 1", locationName: "Fort Mill" },
  ]);
  for (const dbKey of ["website:menus", "databases:backup-and-retention", "purchasing:warehouses", "hr:job-postings"]) {
    assert.equal(
      access.filterSeedRowsByLocation(dbKey, invoiceCols, invoiceRows, grants).length,
      4,
      `${dbKey} is not location scoped`);
  }
});

test("state boot payload and seed-rows list API apply the filter", () => {
  assert.match(stateTs, /filterSeedRowsByLocation\(/);
  assert.match(stateTs, /listLocationGrants\(db, \[caller\.name, caller\.email/);
  assert.match(seedRowsTs, /filterSeedRowsByLocation\(parsed\.key, cols, cells, locationGrants\)/);
  assert.match(seedRowsTs, /filterSeedRowsByLocation\("accounting:journal-entries"/);
});
