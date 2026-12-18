// Website builder platform tests (Dec 14, 2026).
// Phase 0 reliability, Phase 1 design, Phase 2 database sections,
// Phase 3 AI drafts with approval, Phase 4 constraint actions, and
// the Actus starter draft. Live Postgres proves the form backend,
// approval queue, and experiment link on a seeded scratch database.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const puck = await import("../src/lib/website/puck-data.ts");
const builder = await import("../src/lib/website/builder.ts");
const templates = await import("../src/lib/website/templates.ts");

// --- Phase 0: template and editor compatibility -------------------------

test("starter templates keep every block through the editor parser", () => {
  const expected = { plumber: 11, consultant: 9, landscaper: 9 };
  for (const template of templates.STARTER_TEMPLATES) {
    const authored = template.pages.reduce((n, p) => n + p.puck.content.length, 0);
    assert.equal(authored, expected[template.id], template.id);
    let kept = 0;
    for (const page of template.pages) {
      const parsed = puck.validatePuckData(JSON.parse(JSON.stringify(page.puck)));
      assert.ok(parsed, `${template.id} ${page.slug}`);
      assert.deepEqual(
        parsed.content.map((b) => b.type),
        page.puck.content.map((b) => b.type),
        `${template.id} ${page.slug} block order`
      );
      kept += parsed.content.length;
    }
    assert.equal(kept, authored, `${template.id} kept ${kept} of ${authored}`);
  }
});

test("every block type round-trips through parse and stringify", () => {
  for (const type of puck.WEBSITE_BLOCK_TYPES) {
    const data = {
      root: { props: { title: "Round trip" } },
      content: [{ type, props: { id: `${type}-1`, heading: "Heading", text: "Text" } }],
      zones: { side: [{ type, props: { id: `${type}-2` } }] },
    };
    const parsed = puck.parsePuckBody(puck.stringifyPuckBody(data));
    assert.equal(parsed.content.length, 1, type);
    assert.equal(parsed.content[0].type, type);
    assert.equal(parsed.zones.side[0].type, type, `${type} zone`);
  }
  assert.equal(puck.WEBSITE_BLOCK_TYPES.length, 39);
});

test("editor config defines fields and defaults for every block type", () => {
  const config = fs.readFileSync(path.join(root, "src/components/website/puck-config.tsx"), "utf8");
  for (const type of puck.WEBSITE_BLOCK_TYPES) {
    assert.match(config, new RegExp(`\\n  ${type}: \\{`), type);
  }
  assert.match(config, /WebsiteBlockView/);
  const shared = fs.readFileSync(path.join(root, "src/components/website/block-components.tsx"), "utf8");
  for (const type of puck.WEBSITE_BLOCK_TYPES) {
    assert.match(shared, new RegExp(`case "${type}":`), `shared render ${type}`);
  }
  // One render path: public and staging both use the shared library.
  const pub = fs.readFileSync(path.join(root, "src/lib/website/render-components.tsx"), "utf8");
  assert.match(pub, /WebsitePageBlocks/);
  const staging = fs.readFileSync(path.join(root, "src/app/website-preview/[site]/[[...slug]]/page.tsx"), "utf8");
  assert.match(staging, /WebsitePageBlocks/);
});

test("visual diff names added, removed, changed, and moved blocks", () => {
  const before = {
    root: { props: {} },
    content: [
      { type: "Hero", props: { id: "a", heading: "Old" } },
      { type: "Text", props: { id: "b", text: "Keep" } },
      { type: "Spacer", props: { id: "c", height: 10 } },
    ],
    zones: {},
  };
  const after = {
    root: { props: {} },
    content: [
      { type: "Text", props: { id: "b", text: "Keep" } },
      { type: "Hero", props: { id: "a", heading: "New" } },
      { type: "Button", props: { id: "d", label: "Go" } },
    ],
    zones: {},
  };
  const diff = builder.diffPuckData(before, after);
  assert.deepEqual(diff.added.map((b) => b.type), ["Button"]);
  assert.deepEqual(diff.removed.map((b) => b.type), ["Spacer"]);
  assert.equal(diff.changed[0].type, "Hero");
  assert.ok(diff.changed[0].fields.includes("heading"));
  assert.ok(diff.moved.some((b) => b.type === "Hero"));
});

// --- Phase 0: form guard ---------------------------------------------------

test("form guard rejects honeypot, missing fields, and bad email", () => {
  const required = [{ id: "name", label: "Your name" }];
  assert.equal(builder.guardFormSubmission({ values: { name: "Ada", website_url_hp: "spam" }, required }).ok, false);
  const missing = builder.guardFormSubmission({ values: {}, required });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ["Your name"]);
  assert.equal(
    builder.guardFormSubmission({ values: { name: "Ada", email: "nope" }, required, emailFieldId: "email" }).ok,
    false
  );
  assert.equal(
    builder.guardFormSubmission({ values: { name: "Ada", email: "ada@example.com" }, required, emailFieldId: "email" }).ok,
    true
  );
});

test("rate limiter allows a burst then stops", () => {
  const limiter = new builder.FormRateLimiter(3, 60000);
  assert.equal(limiter.check("form:1.2.3.4", 1000), true);
  assert.equal(limiter.check("form:1.2.3.4", 2000), true);
  assert.equal(limiter.check("form:1.2.3.4", 3000), true);
  assert.equal(limiter.check("form:1.2.3.4", 4000), false);
  assert.equal(limiter.check("form:5.6.7.8", 4000), true);
  assert.equal(limiter.check("form:1.2.3.4", 100000), true);
});

// --- Phase 1: design platform ----------------------------------------------

test("design defaults, safe values, and scoped custom CSS", () => {
  const design = builder.designFromRoot({
    design: { colorPrimary: "#123456", fontBody: "Georgia, serif", sectionPadding: 999, headerText: "Acme" },
  });
  assert.equal(design.colorPrimary, "#123456");
  assert.equal(design.fontBody, "Georgia, serif");
  assert.equal(design.sectionPadding, 160);
  const unsafe = builder.designFromRoot({ design: { colorPrimary: "red; } body { display:none", fontBody: "<script>" } });
  assert.equal(unsafe.colorPrimary, builder.DEFAULT_DESIGN.colorPrimary);
  assert.equal(unsafe.fontBody, builder.DEFAULT_DESIGN.fontBody);

  const scoped = builder.scopeCustomCss(
    "h2 { color: #111; } @import url(https://evil.example/x.css); .card { background: url(https://evil.example/a.png); padding: 8px; } @media (max-width: 640px) { h2 { font-size: 20px; } }"
  );
  assert.match(scoped, /\.actus-site h2\{color: #111\}/);
  assert.doesNotMatch(scoped, /@import|evil\.example/);
  assert.match(scoped, /@media \(max-width: 640px\)\{\.actus-site h2/);
});

// --- Phase 2: database sections ----------------------------------------------

test("database presets cover the ten section kinds", () => {
  assert.deepEqual(
    builder.DATABASE_PRESETS.map((p) => p.id),
    ["products", "services", "team", "jobs", "projects", "reviews", "locations", "promotions", "availability", "faq"]
  );
});

test("publish checkbox filters and field mapping shapes records", () => {
  const rows = [
    { Title: "Kitchen remodel", Category: "Projects", Description: "Done in six weeks", Publish: "Yes" },
    { Title: "Secret draft", Category: "Projects", Description: "Hidden", Publish: "" },
    { Title: "Bathroom", Category: "Projects", Description: "Tiled", Publish: "Published" },
  ];
  const mapped = builder.mapDatabaseRecords(rows, {
    titleField: "Title",
    subtitleField: "Category",
    bodyField: "Description",
    publishField: "Publish",
  });
  assert.deepEqual(mapped.map((r) => r.title), ["Kitchen remodel", "Bathroom"]);
  // Audit Batch 2 F09: no publish value on the row denies visibility,
  // so internal or draft rows never render by accident.
  const noColumn = builder.mapDatabaseRecords([{ Title: "Open role" }], {
    titleField: "Title",
    publishField: "Publish",
  });
  assert.equal(noColumn.length, 0);
});

// --- Phase 3: AI drafts ---------------------------------------------------------

test("AI draft uses brand, projects, and reviews, and stays a draft", () => {
  const data = builder.buildAiDraftPage("Spring cleanup special", {
    businessName: "Greenacre Lawns",
    projects: [{ title: "Riverside garden", detail: "Full redesign" }],
    reviews: [{ quote: "Best lawn on the street.", author: "Sam" }],
  });
  assert.equal(data.root.props.approval, "pending");
  assert.equal(data.root.props.draftSource, "ai");
  const types = data.content.map((b) => b.type);
  assert.deepEqual(types, ["Hero", "Features", "Testimonials", "ContactForm"]);
  assert.match(JSON.stringify(data), /Riverside garden/);
  assert.match(JSON.stringify(data), /Best lawn/);
  assert.doesNotMatch(JSON.stringify(data), /<script|Published/);
});

test("conversion proposals name only what the page lacks", () => {
  const proposals = builder.conversionProposals({
    hasContactForm: false,
    hasPricing: true,
    hasReviews: false,
    hasFaq: true,
  });
  assert.deepEqual(proposals.map((p) => p.id), ["add-contact-form", "add-reviews"]);
  assert.ok(proposals.every((p) => p.status === "pending"));
});

// --- Phase 4: constraint actions -------------------------------------------------

test("verdict maps to website actions", () => {
  assert.deepEqual(builder.websiteActionsForVerdict({ verdict: "demand" }), ["leads-landing", "conversion-cta"]);
  assert.deepEqual(builder.websiteActionsForVerdict({ verdict: "supply" }), ["waitlist", "hiring-careers", "faq"]);
  assert.ok(
    builder.websiteActionsForVerdict({ verdict: "mixed", signalIds: ["idle-capacity", "low-aov", "excess-inventory"] })
      .join(",") === "capacity-slots,aov-packages,inventory-feature"
  );
  assert.deepEqual(builder.websiteActionsForVerdict({ verdict: "insufficient" }), []);
});

test("every constraint action drafts structured blocks for approval", () => {
  const kinds = ["leads-landing", "conversion-cta", "capacity-slots", "waitlist", "aov-packages", "inventory-feature", "hiring-careers", "faq"];
  for (const kind of kinds) {
    const action = builder.proposeWebsiteAction(kind, { businessName: "Acme" });
    assert.equal(action.draft.root.props.approval, "pending", kind);
    assert.ok(action.targetMetric.length > 0, kind);
    assert.ok(puck.validatePuckData(action.draft).content.length >= 2, kind);
  }
});

// --- Actus starter draft -------------------------------------------------------------

test("Actus starter draft links to pricing, setup and the waitlist", () => {
  const data = builder.actusStarterPage();
  const text = JSON.stringify(data);
  for (const needle of ["Get Actus", "Take a product tour", "/pricing", "/docs/getting-started", "/waitlist", "process tree", "What kind of work"]) {
    assert.match(text, new RegExp(needle.replace(/[$,]/g, "\\$&")), needle);
  }
  assert.doesNotMatch(text, /—|–/);
  const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data/seed.json"), "utf8"));
  const page = seed["website:pages"].rows.find((r) => r[0] === "wb-actus-home");
  assert.ok(page, "seeded Actus draft page");
  assert.equal(page[3], "Draft");
  assert.equal(page[8], "Actus ERP");
  const seeded = puck.parsePuckBody(page[4]);
  assert.deepEqual(seeded.content.map((b) => b.type), data.content.map((b) => b.type));
  const site = seed["website:sites"].rows.find((r) => r[0] === "wb-site-actus");
  assert.equal(site[4], "Draft");
});

test("migration 0024 and backups carry the approval queue", () => {
  const migration = fs.readFileSync(path.join(root, "supabase/migrations/0024_website_builder.sql"), "utf8");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS website_proposals/);
  const backup = fs.readFileSync(path.join(root, "src/lib/backup.ts"), "utf8");
  assert.match(backup, /website_proposals: \{/);
});

// --- Live Postgres fixture --------------------------------------------------------------

import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) console.log("website builder: no live Postgres reachable; live tests skipped.");
const dbName = live ? await createScratchDb(found.admin, "actus_website_builder") : null;
let liveDb = null;
let closeDb = null;
if (live) {
  const scratchUrl = scratchDbUrl(found.url, dbName);
  process.env.DATABASE_URL = scratchUrl;
  await applyMigrations(scratchUrl, (msg) => console.log("website builder: " + msg));
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
  await closeDb();
  liveDb = dbMod.getDb();
}
test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  await found.admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await found.admin.end();
});
const liveTest = live ? test : test.skip;

liveTest("TEST fixture: form backend creates CRM contact and deal", async () => {
  const { createCrmLead } = await import("../src/lib/website/content.ts");
  const lead = await createCrmLead(liveDb, {
    name: "TEST Website Visitor",
    email: "test-visitor@example.com",
    message: "TEST fixture submission",
    formName: "Contact form",
    entity: "Entity 1",
  });
  const contacts = await liveDb.prepare("SELECT data FROM crm_records WHERE db = 'contacts' AND id = ?").all(lead.contactId);
  const deals = await liveDb.prepare("SELECT data FROM crm_records WHERE db = 'deals' AND id = ?").all(lead.dealId);
  assert.equal(contacts.length, 1);
  assert.equal(JSON.parse(contacts[0].data).email, "test-visitor@example.com");
  assert.equal(deals.length, 1);
  assert.equal(JSON.parse(deals[0].data).stage, "New lead");
  assert.equal(JSON.parse(deals[0].data).contactId, lead.contactId);
});

liveTest("published website waitlist creates one scoped CRM lead across retries and rolls back atomically",async()=>{
  const {joinWebsiteWaitlist} = await import("../src/lib/website/waitlist.ts");
  const context = {siteId:"fixture-public",host:"test.invalid",name:"Fictional Visitor"};
  const attr = {source:"website-waitlist",utmCampaign:"demo-campaign",page:"/waitlist"};
  const signup = (db,email) => joinWebsiteWaitlist(db,email,attr,context);
  const site = ["fixture-public","Fixture","Entity 6","test.invalid","Published",""];
  await liveDb.prepare("INSERT INTO seed_rows (db_key,id,cells,position) VALUES ('website:sites',?,?,980)").run(site[0],JSON.stringify(site));
  await assert.rejects(joinWebsiteWaitlist(liveDb,"visitor@test.invalid",attr,{...context,host:"wrong.invalid"}),/unavailable/);
  const results = await Promise.all([signup(liveDb,"visitor@test.invalid"),signup(liveDb,"Visitor@test.invalid")]);
  assert.equal(results.filter(r=>r.created).length,1);
  const leads = await liveDb.prepare("SELECT data FROM crm_records WHERE db='deals' AND data LIKE ?").all("%demo-campaign%");
  assert.equal(leads.length,1);
  assert.equal(JSON.parse(leads[0].data).entity,"Entity 6");
  await assert.rejects(liveDb.withTransaction(async tx=>{
    await signup(tx,"fail@test.invalid");
    throw Error("rollback fixture");
  }),/rollback fixture/);
  assert.equal((await liveDb.prepare("SELECT id FROM waitlist_signups WHERE email=?").all("fail@test.invalid")).length,0);
  assert.equal((await liveDb.prepare("SELECT id FROM crm_records WHERE db='contacts' AND data LIKE ?").all("%fail@test.invalid%")).length,0);
});

liveTest("AI draft proposal approves into an unpublished draft page", async () => {
  const server = await import("../src/lib/website/builder-server.ts");
  const proposal = await server.proposeAiDraft(liveDb, {
    entity: "Entity 1",
    businessName: "Demo",
    instruction: "TEST spring offer landing page",
    actor: "Tester",
    provider: server.fakeDraftProvider,
  });
  assert.equal(proposal.status, "pending");
  const decided = await server.decideWebsiteProposal(liveDb, {
    id: proposal.id,
    entity: "Entity 1",
    approve: true,
    actor: "Tester",
    siteName: "Main site",
  });
  assert.equal(decided.status, "approved");
  assert.ok(decided.pageId);
  const rows = await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = 'website:pages' AND id = ?").all(decided.pageId);
  const cells = JSON.parse(rows[0].cells);
  assert.equal(cells[3], "Draft", "approved draft is unpublished");
  await assert.rejects(
    server.decideWebsiteProposal(liveDb, { id: proposal.id, entity: "Entity 1", approve: true, actor: "Tester", siteName: "Main site" }),
    /already approved/
  );
});

liveTest("constraint action approval creates draft and linked experiment", async () => {
  const server = await import("../src/lib/website/builder-server.ts");
  const proposals = await server.proposeConstraintActions(liveDb, {
    entity: "Entity 1",
    businessName: "Demo",
    verdict: "supply",
    actor: "Tester",
  });
  assert.equal(proposals.length, 3);
  const decided = await server.decideWebsiteProposal(liveDb, {
    id: proposals[0].id,
    entity: "Entity 1",
    approve: true,
    actor: "Tester",
    siteName: "Main site",
    owner: "Tester",
  });
  assert.ok(decided.pageId);
  assert.ok(decided.experimentId, "experiment linked");
  const experiments = await liveDb.prepare("SELECT * FROM constraint_experiments WHERE id = ?").all(decided.experimentId);
  assert.equal(experiments.length, 1);
  assert.match(experiments[0].baseline_detail, new RegExp(proposals[0].id));
  const rejected = await server.decideWebsiteProposal(liveDb, {
    id: proposals[1].id,
    entity: "Entity 1",
    approve: false,
    actor: "Tester",
    siteName: "Main site",
  });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.pageId, "");
});

liveTest("database section data is entity scoped and Actus draft is seeded", async () => {
  const server = await import("../src/lib/website/builder-server.ts");
  const data = {
    root: { props: {} },
    content: [
      {
        type: "DatabaseSection",
        props: { id: "db-1", preset: "reviews", dbKey: "website:testimonials", titleField: "Name" }, // declared public collection; no visibility column exists
      },
      { type: "JobsList", props: { id: "jobs-1", heading: "Open roles" } },
    ],
    zones: {},
  };
  const blockData = await server.loadWebsiteBlockData(liveDb, data, "Entity 1");
  assert.ok(blockData.records["db-1"].length >= 1);
  assert.ok(Array.isArray(blockData.jobs));
  const other = await server.loadWebsiteBlockData(liveDb, data, "Entity 99");
  assert.equal(other.records["db-1"].length, 0);
  const pages = await liveDb.prepare("SELECT cells FROM seed_rows WHERE db_key = 'website:pages' AND id = 'wb-actus-home'").all();
  assert.equal(pages.length, 1);
  assert.equal(JSON.parse(pages[0].cells)[3], "Draft");
});
