import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const pt = await import("../src/lib/website/post-types.ts");
const seo = await import("../src/lib/website/seo.ts");
const root = process.cwd();
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

test("public query data: drafts excluded and private fields stripped", () => {
  assert.equal(pt.isPublicPostItem({ status: "Draft" }), false);
  assert.equal(pt.isPublicPostItem({ status: "Published" }), true);
  assert.equal(pt.isPublicPostItem({ status: "Open" }), true);
  const fields = pt.publicPostFields({ display: { title: "CRM", body: "secret", "preview-token": "tok", design: "{}", description: "ok" } });
  assert.deepEqual(fields, { title: "CRM", description: "ok" });
  const route = read("src/app/api/website/query/route.ts");
  assert.match(route, /!postType\.public/);
  assert.match(route, /status: undefined/);
  assert.match(route, /filter\(isPublicPostItem\)/);
  assert.match(route, /fields: publicPostFields\(it, allowed\)/);
});

test("nested feature page keeps stored slug and renders page body first", async () => {
  const item = await pt.buildPostItem({ prepare: () => ({ get: async () => undefined }) },
    { id: "wc-pt-features", dbKey: "website:pages", slugPattern: "/features/:slug" },
    [["Page"], ["Slug"], ["Status", "chip"], ["Body"], ["Preview token"]],
    { id: "p1", cells: ["p1", "CRM and sales", "features/crm", "Published", "{}", "tok"], meta: {} }, [], {});
  assert.equal(item.slug, "crm");
  assert.equal(item.url, "/features/crm");
  const page = read("src/app/site/[postType]/[slug]/page.tsx");
  assert.ok(page.indexOf("const nested") < page.indexOf("getPostTypeByPathSegment(db"));
  assert.match(read("src/lib/website/render.ts"), /!isPublicPostItem\(item\)/);
});

test("section editor loads existing copy and blank save cannot wipe it", () => {
  const admin = read("src/components/website/CptAdmin.tsx");
  assert.match(admin, /JSON\.parse\(String\(page\.Body/);
  assert.match(admin, /block\?\.props\?\.text/);
  const api = read("src/app/api/website/post-sections/route.ts");
  assert.match(api, /section\.text\.trim\(\) !== ""/);
  assert.match(api, /section\.heading\?\.trim\(\)/);
});

test("child sitemap matches /site-prefixed nested URLs", async () => {
  const cols = {
    "website:seo-settings": [["Setting"], ["Value"], ["Notes"], ["Entity", "chip"]],
    "website:pages": [["Page"], ["Slug"], ["Status"], ["Body"], ["Preview token"], ["Template"], ["Updated"], ["Site"], ["Publish at"], ["Unpublish at"], ["Author"], ["Category"], ["Type"], ["Entity", "chip"]],
    "website:sites": [["Site"], ["Entity"], ["Domain"], ["Status"], ["Staging URL"]],
  };
  const rows = {
    "website:seo-settings": [["s", "Site name", "Actus", "", "Entity 6"]],
    "website:pages": [
      ["p1", "CRM", "features/crm", "Published", "{}", "", "2026-12-15", "Actus ERP", "", "", "", "", "", "Page", "Entity 6"],
      ["p2", "HVAC", "industries/hvac", "Published", "{}", "", "2026-12-15", "Actus ERP", "", "", "", "", "", "Page", "Entity 6"],
      ["p3", "Draft", "features/secret", "Draft", "{}", "", "2026-12-15", "Actus ERP", "", "", "", "", "", "Page", "Entity 6"],
    ],
    "website:sites": [["site", "Actus ERP", "Entity 6", "", "Draft", ""]],
  };
  const db = { prepare: () => ({
    all: async (k) => (rows[k] ?? []).map((cells) => ({ cells: JSON.stringify(cells) })),
    get: async (k) => cols[k] ? { cols: JSON.stringify(cols[k]) } : undefined,
  }) };
  assert.deepEqual((await seo.listSitemapUrls("https://actus.example.com", "features", db)).map((u) => u.loc),
    ["https://actus.example.com/site/features/crm"]);
  assert.deepEqual((await seo.listSitemapUrls("https://actus.example.com", "industries", db)).map((u) => u.loc),
    ["https://actus.example.com/site/industries/hvac"]);
});

test("Doctor footer sweep only replaces untouched seeded footer", () => {
  const repair = read("src/lib/data-repair.ts");
  assert.match(repair, /const untouched = design\.footerColumns === undefined/);
  assert.match(repair, /JSON\.stringify\(design\.footerLinks\) === JSON\.stringify\(oldLinks\)/);
  assert.doesNotMatch(repair, /footerColumns\.length >= 6/);
});
