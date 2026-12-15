// Yoast-style SEO screen and per-post SEO panel (Dec 10, 2026, item 4,
// f96): readability + SEO analysis scoring, sitemap per-type toggles,
// snippet preview inputs, breadcrumbs, and the per-post SEO round trip
// through /api/website/seo.
//
// Pure checks run everywhere. Live checks seed a scratch Postgres and
// skip when none is reachable (same pattern as mcp-tokens.test.mjs);
// CI runs them.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

// TypeScript sources are imported dynamically, after the resolver hooks
// above: static imports resolve before register() runs, so a .ts file
// that uses the @/ alias (seo.ts imports @/lib/db) would fail to load.
const { analyzeSeo, snippetPreviewModel } = await import("../src/lib/website/seo-analysis.ts");
const { publicUrlFor } = await import("../src/lib/website/urls.ts");
const { extractPuckSeoText } = await import("../src/lib/website/puck-data.ts");
const { absoluteCanonical, breadcrumbJsonLd, schemaForType, sitemapEnabled } = await import(
  "../src/lib/website/seo.ts"
);
import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

// ---- Analysis scoring (pure) ---------------------------------------------

function goodPage(overrides = {}) {
  const body =
    "Wall bed plans for a small workshop. " +
    "Build a cabinet bed with cut lists and step-by-step videos. ".repeat(30) +
    "The plans cover every size, and the workshop answers questions by email. " +
    "Order the plan that fits your room and start this weekend.";
  return {
    title: "Wall Bed Plans",
    seoTitle: "Wall bed plans for small rooms",
    metaDescription:
      "Wall bed plans with cut lists, step-by-step videos, and weekly support from the workshop that builds them for small rooms.",
    keyphrase: "wall bed plans",
    bodyText: body,
    headings: ["Wall bed plans", "What you get"],
    images: [{ src: "/covers/plan.svg", alt: "Cabinet bed plan" }],
    cornerstone: false,
    ...overrides,
  };
}

test("analysis: a complete page scores 100", () => {
  const result = analyzeSeo(goodPage());
  assert.equal(result.score, 100);
  assert.ok(result.checks.every((c) => c.status === "pass"));
});

test("analysis: an empty page scores low and warns about the keyphrase", () => {
  const result = analyzeSeo({
    title: "",
    seoTitle: "",
    metaDescription: "",
    keyphrase: "",
    bodyText: "",
    headings: [],
    images: [],
    cornerstone: false,
  });
  assert.ok(result.score < 50, `expected a low score, got ${result.score}`);
  const ids = result.checks.map((c) => c.id);
  assert.ok(ids.includes("keyphrase-set"));
  assert.ok(ids.includes("title-length"));
});

test("analysis: keyphrase missing from the title fails that check", () => {
  const result = analyzeSeo(goodPage({ seoTitle: "Plans for small rooms" }));
  const check = result.checks.find((c) => c.id === "keyphrase-title");
  assert.equal(check?.status, "fail");
  assert.ok(result.score < 100);
});

test("analysis: cornerstone pages are judged strictly", () => {
  // 400 words: enough for a normal page, too thin for cornerstone.
  const body = "Short sentences here. ".repeat(133);
  const normal = analyzeSeo(goodPage({ bodyText: body, cornerstone: false }));
  const corner = analyzeSeo(goodPage({ bodyText: body, cornerstone: true }));
  assert.equal(normal.checks.find((c) => c.id === "body-length")?.status, "pass");
  assert.equal(corner.checks.find((c) => c.id === "body-length")?.status, "fail");
  assert.ok(corner.score < normal.score);
  // A missing meta description warns normally and fails for cornerstone.
  const normalMeta = analyzeSeo(goodPage({ metaDescription: "", cornerstone: false }));
  const cornerMeta = analyzeSeo(goodPage({ metaDescription: "", cornerstone: true }));
  assert.equal(normalMeta.checks.find((c) => c.id === "meta-length")?.status, "warn");
  assert.equal(cornerMeta.checks.find((c) => c.id === "meta-length")?.status, "fail");
});

test("analysis: long sentences warn, and images without alt text warn", () => {
  const longSentence = "This sentence keeps going with clause after clause and detail after detail ".repeat(3) + "until it is far too long to read easily.";
  const result = analyzeSeo(
    goodPage({ bodyText: longSentence, images: [{ src: "/a.svg", alt: "" }] })
  );
  assert.equal(result.checks.find((c) => c.id === "sentence-length")?.status, "warn");
  assert.equal(result.checks.find((c) => c.id === "image-alt")?.status, "warn");
});

// ---- Snippet preview inputs (pure) ---------------------------------------

test("snippet preview: empty title and description fall back", () => {
  const view = snippetPreviewModel({ title: "  ", url: "example.com/", description: "", siteName: "My Business" });
  assert.equal(view.title, "Untitled page");
  assert.equal(view.description, "No meta description set yet. Google will pick text from the page instead.");
  assert.equal(view.siteName, "My Business");
  assert.equal(view.url, "example.com/");
});

test("snippet preview: filled inputs pass through trimmed", () => {
  const view = snippetPreviewModel({
    title: "  Wall Bed Plans  ",
    url: "example.com/plans",
    description: "Plans, pricing and a gallery.",
    siteName: "My Business",
  });
  assert.equal(view.title, "Wall Bed Plans");
  assert.equal(view.description, "Plans, pricing and a gallery.");
});

// ---- Sitemap toggles and schema settings (pure) --------------------------

test("sitemap toggles: Off disables, missing defaults to on", () => {
  assert.equal(sitemapEnabled({ "sitemap-faqs": "Off" }, "faqs"), false);
  assert.equal(sitemapEnabled({ "sitemap-faqs": "off" }, "faqs"), false);
  assert.equal(sitemapEnabled({ "sitemap-pages": "On" }, "pages"), true);
  assert.equal(sitemapEnabled({}, "posts"), true);
});

test("schema per post type: settings win, then the built-in default", () => {
  assert.equal(schemaForType({ "schema-posts": "BlogPosting" }, "posts"), "BlogPosting");
  assert.equal(schemaForType({}, "posts"), "Article");
  assert.equal(schemaForType({}, "jobs"), "JobPosting");
  assert.equal(schemaForType({}, "homepage"), "LocalBusiness");
  assert.equal(schemaForType({}, "unknown-type"), "WebPage");
});

test("canonical: absolute stays, relative resolves against the base", () => {
  assert.equal(absoluteCanonical("https://example.com/plans", "https://mysite.example.com"), "https://example.com/plans");
  assert.equal(absoluteCanonical("/plans", "https://mysite.example.com/"), "https://mysite.example.com/plans");
  assert.equal(absoluteCanonical("plans", "https://mysite.example.com"), "https://mysite.example.com/plans");
});

test("breadcrumbs: JSON-LD lists Home then the page at its canonical", () => {
  const meta = {
    targetId: "wp5",
    title: "Pricing | My Business",
    seoTitle: "Pricing",
    metaDescription: "",
    canonicalUrl: "/pricing",
    robots: "index, follow",
    keyphrase: "",
    cornerstone: false,
    breadcrumbs: ["Home", "Pricing"],
    ogTitle: "Pricing | My Business",
    ogDescription: "",
    twitterCard: "summary_large_image",
  };
  const ld = breadcrumbJsonLd(meta, "https://mysite.example.com");
  assert.equal(ld?.["@type"], "BreadcrumbList");
  const items = ld?.itemListElement;
  assert.equal(items?.length, 2);
  assert.equal(items?.[0].item, "https://mysite.example.com/");
  assert.equal(items?.[1].item, "https://mysite.example.com/pricing");
  assert.equal(items?.[1].name, "Pricing");
});

test("breadcrumbs: turned off means no JSON-LD", () => {
  const meta = {
    targetId: "wp5",
    title: "Pricing",
    seoTitle: "Pricing",
    metaDescription: "",
    canonicalUrl: "/pricing",
    robots: "index, follow",
    keyphrase: "",
    cornerstone: false,
    breadcrumbs: [],
    ogTitle: "Pricing",
    ogDescription: "",
    twitterCard: "summary_large_image",
  };
  assert.equal(breadcrumbJsonLd(meta, "https://mysite.example.com"), null);
});

test("public URLs: builder pages and posts serve at /site/<slug>", () => {
  assert.equal(publicUrlFor("website:pages", ["wa-1", "Home", "home", "Published", "{}"]), "/site/home");
  assert.equal(
    publicUrlFor("website:posts", ["wb-post-1", "How to plan a kitchen remodel", "plan-a-kitchen-remodel"]),
    "/site/plan-a-kitchen-remodel"
  );
  assert.equal(publicUrlFor("marketing:website-pages", ["wp2", "Cabinet plans", "/plans", "Live"]), "/plans");
});

// ---- Puck text extraction for the editor panel (pure) --------------------

test("editor SEO panel: page text, headings, and images come from Puck data", () => {
  const extracted = extractPuckSeoText({
    root: { props: { title: "Home" } },
    content: [
      { type: "Hero", props: { id: "h1", heading: "Murphy beds and cabinetry", subheading: "Built for small rooms." } },
      {
        type: "Features",
        props: {
          id: "f1",
          heading: "What we do",
          items: [
            { title: "Design", text: "A plan for your room before a board is cut." },
            { title: "Build", text: "Murphy beds installed by our own crew." },
          ],
        },
      },
      {
        type: "Gallery",
        props: {
          id: "g1",
          heading: "Materials",
          images: [{ src: "/covers/pine-board.svg", alt: "Stacked pine boards" }],
        },
      },
    ],
    zones: {},
  });
  assert.ok(extracted.bodyText.includes("Murphy beds and cabinetry"));
  assert.ok(extracted.bodyText.includes("A plan for your room"));
  assert.deepEqual(extracted.headings, ["Murphy beds and cabinetry", "What we do", "Materials"]);
  assert.deepEqual(extracted.images, [{ src: "/covers/pine-board.svg", alt: "Stacked pine boards" }]);
  assert.deepEqual(extractPuckSeoText(null), { bodyText: "", headings: [], images: [] });
});

// ---- Live checks against a seeded scratch database -----------------------

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "seo-screen: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live SEO tests skipped."
  );
}

let dbName = null;
let liveDb = null;
let closeDb = null;
let seo = null;
let seoRoute = null;
let sitemapRoute = null;

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_seo_screen_test", (m) =>
    console.log("seo-screen: " + m)
  );
  dbName = scratch.dbName;
  const scratchUrl = scratch.url;
  process.env.DATABASE_URL = scratchUrl;
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
  seo = await import("../src/lib/website/seo.ts");
  seoRoute = await import("../src/app/api/website/seo/route.ts");
  sitemapRoute = await import("../src/app/sitemap/[type]/route.ts");
}

test.after(async () => {
  if (closeDb) await closeDb();
  if (dbName) await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  if (admin) await admin.end().catch(() => {});
});

const liveTest = live ? test : test.skip;

liveTest("live: seed ships the post-seo rows with the Breadcrumbs and Entity columns and f96 Shipped", async () => {
  const cols = await liveDb.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get("website:post-seo");
  const labels = JSON.parse(cols.cols).map((c) => c[0]);
  assert.ok(labels.includes("Breadcrumbs"), `post-seo cols: ${labels.join(", ")}`);
  // Evening sweep (Dec 13, 2026): post-seo is entity-scoped, so the
  // seed carries an Entity column and every row is tagged. Cells are
  // [id, ...cols], so 9 columns means 10 cells.
  assert.equal(labels[labels.length - 1], "Entity", `post-seo cols: ${labels.join(", ")}`);
  const rows = await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all("website:post-seo");
  assert.equal(rows.length, 4);
  for (const r of rows) {
    const cells = JSON.parse(r.cells);
    assert.equal(cells.length, labels.length + 1);
    assert.equal(cells[cells.length - 1], "Entity 1");
  }
  // An SEO edit through the API keeps the row's Entity tag instead of
  // rewriting the row back to the pre-sweep 9-cell shape.
  const { createMcpToken } = await import("../src/lib/website.ts");
  const seoTok = await createMcpToken(liveDb, {
    name: "seo screen test", scopes: ["seo", "read"], canPublish: false, entity: "Entity 1",
    owner: { userId: "u1", name: "Demo Admin", email: "demo.admin@actusdemo.example", role: "Admin", entities: ["Entity 1"] },
  });
  const edit = await seoRoute.POST(
    new Request("http://localhost/api/website/seo", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + seoTok.token },
      body: JSON.stringify({
        targetId: "wp1",
        keyphrase: "wall bed plans",
        seoTitle: "Wall Bed Plans",
        metaDescription: "Plans, pricing and a gallery for the workshop that builds them.",
        canonicalUrl: "",
        robots: "index, follow",
        cornerstone: true,
        breadcrumbs: true,
      }),
    })
  );
  const editJson = await edit.json(); assert.equal(editJson.ok, true, JSON.stringify(editJson));
  const wp1 = await liveDb
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get("website:post-seo", "wd-seo-home");
  const wp1Cells = JSON.parse(wp1.cells);
  assert.equal(wp1Cells.length, labels.length + 1);
  assert.equal(wp1Cells[wp1Cells.length - 1], "Entity 1");
  const f96 = await liveDb
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get("research:features", "f96");
  assert.equal(JSON.parse(f96.cells)[2], "Shipped");
});

liveTest("live: sitemap index honours the per-type toggles", async () => {
  const settings = await seo.readSeoSettings(liveDb);
  assert.equal(settings["sitemap-faqs"], "Off");
  assert.equal(settings["sitemap-pages"], "On");
  const entries = await seo.sitemapIndexEntries("https://mysite.example.com", liveDb);
  const types = entries.map((e) => e.type);
  assert.ok(types.includes("pages"));
  assert.ok(!types.includes("faqs"), "faqs is Off, so it must not appear in the index");
  assert.ok(entries.every((e) => e.url.startsWith("https://mysite.example.com/sitemap/")));
  // Flip faqs on: the index gains it.
  const row = await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get("website:seo-settings", "wd-seo-sitemap-faqs");
  const cells = JSON.parse(row.cells);
  cells[2] = "On";
  await liveDb.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), "website:seo-settings", "wd-seo-sitemap-faqs");
  const after = await seo.sitemapIndexEntries("https://mysite.example.com", liveDb);
  assert.ok(after.map((e) => e.type).includes("faqs"));
  // Restore the seeded Off so later tests see the shipped toggle state.
  cells[2] = "Off";
  await liveDb.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), "website:seo-settings", "wd-seo-sitemap-faqs");
});

liveTest("live: sitemap child route 404s for a disabled type", async () => {
  const req = new Request("http://localhost/sitemap/faqs.xml");
  const res = await sitemapRoute.GET(req, { params: Promise.resolve({ type: "faqs.xml" }) });
  assert.equal(res.status, 404);
  const pages = await sitemapRoute.GET(new Request("http://localhost/sitemap/pages.xml"), {
    params: Promise.resolve({ type: "pages.xml" }),
  });
  assert.equal(pages.status, 200);
  const body = await pages.text();
  assert.ok(body.includes("<urlset"));
  assert.ok(body.includes("<loc>"), body.slice(0, 200));
});

liveTest("live: per-post meta for wp1 uses the saved SEO row", async () => {
  const meta = await seo.getMetaFor("wp1", liveDb);
  assert.ok(meta);
  assert.equal(meta.title, "Wall Bed Plans | My Business");
  assert.equal(meta.keyphrase, "wall bed plans");
  assert.equal(meta.metaDescription, "Plans, pricing and a gallery for the workshop that builds them.");
  assert.equal(meta.canonicalUrl, "/");
  assert.equal(meta.robots, "index, follow");
  assert.equal(meta.cornerstone, true);
  assert.deepEqual(meta.breadcrumbs, ["Home"]);
});

liveTest("live: a builder post resolves through website:posts", async () => {
  const meta = await seo.getMetaFor("wb-post-1", liveDb);
  assert.ok(meta);
  assert.equal(meta.title, "How to plan a kitchen remodel without blowing the budget | My Business");
  assert.equal(meta.canonicalUrl, "/site/plan-a-kitchen-remodel");
  assert.deepEqual(meta.breadcrumbs, ["Home", "How to plan a kitchen remodel without blowing the budget"]);
  const schema = await seo.getSchemaForTarget("wb-post-1", liveDb);
  assert.equal(schema?.["@type"], "Article");
  assert.equal(schema?.headline, "How to plan a kitchen remodel without blowing the budget");
});

liveTest("live: homepage schema is LocalBusiness at the served path", async () => {
  const schema = await seo.getSchemaForTarget("wa-1", liveDb, "/");
  assert.equal(schema?.["@type"], "LocalBusiness");
  assert.equal(schema?.url, "/");
  const job = await seo.getSchemaForTarget("jp1", liveDb);
  assert.equal(job?.["@type"], "JobPosting");
});

liveTest("live: SEO API upsert saves breadcrumbs and the meta follows", async () => {
  const { createMcpToken } = await import("../src/lib/website.ts");
  const seoTok = await createMcpToken(liveDb, {
    name: "seo upsert test", scopes: ["seo", "read"], canPublish: false, entity: "Entity 1",
    owner: { userId: "u1", name: "Demo Admin", email: "demo.admin@actusdemo.example", role: "Admin", entities: ["Entity 1"] },
  });
  const post = await seoRoute.POST(
    new Request("http://localhost/api/website/seo", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + seoTok.token },
      body: JSON.stringify({
        targetId: "wb-post-1",
        keyphrase: "kitchen remodel budget",
        seoTitle: "Kitchen remodel budget guide",
        metaDescription: "Plan a kitchen remodel without blowing the budget, step by step.",
        canonicalUrl: "",
        robots: "index, follow",
        cornerstone: false,
        breadcrumbs: false,
      }),
    })
  );
  const saved = await post.json();
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.row.breadcrumbs, false);
  // A new post-seo row is written in the current shape, Entity cell
  // included (untagged here, which the ERP treats as Demo-home).
  const created = await liveDb
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get("website:post-seo", "wd-seo-wb-post-1");
  const createdCells = JSON.parse(created.cells);
  assert.equal(createdCells.length, 10);
  assert.equal(createdCells[9], "Entity 1"); // ownership stamped from the editor grant (Batch 2 F15)
  const meta = await seo.getMetaFor("wb-post-1", liveDb);
  assert.deepEqual(meta?.breadcrumbs, []);
  assert.equal(meta?.keyphrase, "kitchen remodel budget");
});

