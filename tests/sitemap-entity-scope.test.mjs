// Sitemap entity scope + robots Sitemap line (Dec 15, 2026):
// only the site owner business, published rows only.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const seo = await import("../src/lib/website/seo.ts");

const COLS = {
  "website:seo-settings": [["Setting"],["Value"],["Notes"],["Entity","chip"]],
  "marketing:website-pages": [["Page"],["Path"],["Status","chip"],["Updated","date"],["Entity","chip"]],
  "website:pages": [["Page"],["Slug"],["Status"],["Body"],["Preview token"],["Template"],["Updated"],["Site"],["Publish at"],["Unpublish at"],["Author"],["Category"],["Type"],["Entity","chip"]],
  "website:sites": [["Site"],["Entity"],["Domain"],["Status"],["Staging URL"]],
};
const ROWS = {
  "website:seo-settings": [["wd-seo-site-name","Site name","Actus ERP","","Entity 6"]],
  "marketing:website-pages": [
    ["wp1","Home","/","Live","2026-12-01","Entity 6"],
    ["wp2","Other","/other","Live","2026-12-01","Entity 8"],
    ["wp3","Draft","/draft","Draft","2026-12-01","Entity 6"],
  ],
  "website:pages": [
    ["p1","Features","features","Published","{}","","2026-12-02","Actus ERP","","","","","","Page","Entity 6"],
    ["p2","Secret","secret","Draft","{}","","2026-12-02","Actus ERP","","","","","","Page","Entity 6"],
    ["p3","Demo page","demo-page","Published","{}","","2026-12-02","Main site","","","","","","Page","Entity 8"],
  ],
  "website:sites": [["wb-site-actus","Actus ERP","Entity 6","","Draft",""]],
};
const fakeDb = {
  prepare(sql) {
    return {
      async all(key) { return (ROWS[key] ?? []).map((cells) => ({ cells: JSON.stringify(cells) })); },
      async get(key) { return COLS[key] ? { cols: JSON.stringify(COLS[key]) } : undefined; },
    };
  },
};
test("sitemap lists site owner published pages only", async () => {
  assert.equal(await seo.siteOwnerEntity(fakeDb), "Entity 6");
  const urls = await seo.listSitemapUrls("https://actus.example.com", "pages", fakeDb);
  assert.deepEqual(urls.map((u) => u.loc).sort(), ["https://actus.example.com/"]);
  const features = await seo.listSitemapUrls("https://actus.example.com", "features", fakeDb);
  assert.deepEqual(features.map((u) => u.loc), ["https://actus.example.com/site/features"]);
});
test("robots.txt always carries absolute Sitemap line", async () => {
  const txt = await seo.getRobotsTxt("https://actus.example.com", fakeDb);
  assert.match(txt, /Sitemap: https:\/\/actus\.example\.com\/sitemap\.xml/);
  assert.match(txt, /OAI-SearchBot/);
});
