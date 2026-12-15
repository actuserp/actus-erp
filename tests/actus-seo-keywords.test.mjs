// Actus draft SEO (Dec 15, 2026 keyword research, 7,517 terms):
// primary keywords in page language for field service and agency
// buyers, process mapping, and AI implementation. Sitemap lists
// published items only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const seo = await import("../src/lib/website/actus-seo.ts");
const builder = await import("../src/lib/website/builder.ts");

test("keyword targets carry the researched volumes", () => {
  const byTerm = Object.fromEntries(seo.ACTUS_SEO_KEYWORDS.map((k) => [k.term, k]));
  assert.equal(byTerm["field service software small business"].volume, 590);
  assert.equal(byTerm["field service software small business"].november, 1600);
  assert.equal(byTerm["service business management"].volume, 480);
  assert.equal(byTerm["erp small business"].volume, 2400);
  assert.equal(byTerm["open source erp"].volume, 590);
  assert.equal(byTerm["free accounting software for small business"].volume, 4400);
  assert.equal(byTerm["quickbooks alternative"], undefined);
  assert.equal(byTerm["open source crm"].november, 2900);
  assert.equal(byTerm["open source accounting"].volume, 590);
  assert.equal(byTerm["business dashboard"].volume, 1000);
  assert.equal(byTerm["payroll small business"].volume, 3600);
  assert.equal(byTerm["business process improvement consultant"].november, 880);
});

test("Actus draft language uses the primary keywords naturally", () => {
  const text = JSON.stringify(builder.actusStarterPage()).toLowerCase();
  for (const term of [
    "erp for small business",
    "open source erp",
    "field service software for small business",
    "service business management",
    "accounting and payroll",
    "open source crm",
    "open source accounting",
    "business dashboard",
    "payroll for small business",
    "process mapping",
    "ai implementation",
    "agency",
  ]) {
    assert.ok(text.includes(term), term);
  }
  assert.doesNotMatch(text, /—|–/);
  const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data/seed.json"), "utf8"));
  const page = seed["website:pages"].rows.find((r) => r[0] === "wb-actus-home");
  assert.equal(page[3], "Draft", "Actus draft stays unpublished");
  assert.ok(page[4].toLowerCase().includes("open source erp"));
});

test("Doctor refresh only fires on the unchanged starter", () => {
  assert.equal(seo.isUnchangedActusStarterBody(seo.actusSeoStarterBody()), false);
  assert.equal(seo.isUnchangedActusStarterBody('{"root":{},"content":[]}'), false);
  const repair = fs.readFileSync(path.join(root, "src/lib/data-repair.ts"), "utf8");
  assert.match(repair, /isUnchangedActusStarterBody/);
  assert.match(repair, /content is refreshed with SEO keyword language/);
});

test("sitemap lists published items only", () => {
  const seoLib = fs.readFileSync(path.join(root, "src/lib/website/seo.ts"), "utf8");
  assert.match(seoLib, /Only published items are listed/);
  assert.match(seoLib, /String\(row\[source\.statusCol \+ 1\] \?\? ""\) !== source\.status\) continue/);
  assert.match(seoLib, /siteOwnerEntity/);
  assert.match(seoLib, /Sitemap: \$\{base\}\/sitemap\.xml/);
});
