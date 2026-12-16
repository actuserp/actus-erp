import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const {
  ACTUS_TOUR_ITEMS, ACTUS_MARKETING_MEDIA, TOUR_ICONS,
  normalizeTourItems, resolveInitialTourItem,
  addTourItem, removeTourItem, moveTourItem, updateTourItem, makeTourItem,
} = await import("../src/lib/website/product-tour.ts");
const { WEBSITE_BLOCK_TYPES, validatePuckData, validatePuckDataStrict, parsePuckBody, stringifyPuckBody } =
  await import("../src/lib/website/puck-data.ts");
const { actusStarterPage } = await import("../src/lib/website/builder.ts");
const { ACTUS_SITE_PAGES, actusSitePageData } = await import("../src/lib/website/actus-site.ts");
const { isUnchangedActusStarterBody } = await import("../src/lib/website/actus-seo.ts");

test("ProductTour is registered in the shared block list", () => {
  assert.ok(WEBSITE_BLOCK_TYPES.includes("ProductTour"));
  const body = { root: { props: {} }, content: [{ type: "ProductTour", props: { id: "home-tour", items: ACTUS_TOUR_ITEMS } }], zones: {} };
  assert.deepEqual(validatePuckDataStrict(body).errors, []);
  assert.equal(validatePuckData(body).content[0].type, "ProductTour");
});

test("seven captures resolve to owned media and page IDs, Sales orders first", () => {
  assert.equal(ACTUS_TOUR_ITEMS.length, 7);
  assert.equal(resolveInitialTourItem(ACTUS_TOUR_ITEMS, "orders").label, "Sales orders");
  for (const item of ACTUS_TOUR_ITEMS) {
    assert.ok(TOUR_ICONS.includes(item.icon), item.icon);
    assert.match(item.mediaId, /^wb-media-actus-/);
    assert.match(item.pageId, /^wb-actus-features\//);
    assert.ok(item.src.startsWith("/product/") && item.src.endsWith(".svg"), item.src);
    assert.ok(item.alt.length > 0 && item.caption.length > 0 && item.href.startsWith("/features/"));
    const asset = read("public" + item.src);
    assert.match(asset, /^<svg /);
    assert.match(asset, /data:image\/webp;base64,/);
  }
  assert.equal(ACTUS_MARKETING_MEDIA.length, 8);
  assert.match(read("public/actus-logo.svg"), /data:image\/png;base64,/);
});

test("owner can add an eighth screenshot, caption, reorder, delete; seven intact after save and reload", () => {
  let items = normalizeTourItems(ACTUS_TOUR_ITEMS);
  const eighth = makeTourItem({ label: "Reports", src: "/product/crm.svg", alt: "Reports screen" });
  items = addTourItem(items, eighth);
  assert.equal(items.length, 8);
  items = updateTourItem(items, eighth.id, { caption: "A brand new caption." });
  items = moveTourItem(items, "accounts", 0);
  assert.equal(items[0].id, "accounts");
  assert.deepEqual(items.map((i) => i.id).sort(),
    [...ACTUS_TOUR_ITEMS.map((i) => i.id), eighth.id].sort());
  // Save and reload through the stored body shape.
  const body = stringifyPuckBody({
    root: { props: { title: "Home" } },
    content: [{ type: "ProductTour", props: { id: "home-tour", initialItemId: "orders", items } }],
    zones: {},
  });
  const reloaded = normalizeTourItems(parsePuckBody(body).content[0].props.items);
  assert.deepEqual(reloaded, items);
  assert.equal(reloaded.find((i) => i.id === eighth.id).caption, "A brand new caption.");
  // Delete the eighth; the original seven remain intact.
  const afterDelete = removeTourItem(reloaded, eighth.id);
  assert.equal(afterDelete.length, 7);
  for (const original of ACTUS_TOUR_ITEMS) {
    const kept = afterDelete.find((i) => i.id === original.id);
    assert.ok(kept, original.id);
    assert.equal(kept.caption, original.caption);
    assert.equal(kept.src, original.src);
    assert.equal(kept.mediaId, original.mediaId);
    assert.equal(kept.pageId, original.pageId);
  }
});

test("unrelated business can run a two-item tour with its own branding", () => {
  const items = normalizeTourItems([
    { id: "before", label: "Before", icon: "image", heading: "Before", caption: "Old room.", src: "/covers/pine-board.svg", alt: "Before", href: "/services" },
    { id: "after", label: "After", icon: "star", heading: "After", caption: "New room.", src: "/covers/brass-handle.svg", alt: "After", href: "/services" },
  ]);
  assert.equal(items.length, 2);
  assert.equal(resolveInitialTourItem(items, "").id, "before");
  const src = read("src/components/website/block-components.tsx");
  assert.doesNotMatch(src.slice(src.indexOf("function ProductTourBlock"), src.indexOf("export function WebsiteBlockView")), /Actus/);
});

test("homepage heading, subheading, actions, and tour are exact", () => {
  const home = actusStarterPage();
  const hero = home.content.find((b) => b.type === "Hero");
  assert.equal(hero.props.heading, "Open-source ERP for small and mid-size businesses.");
  assert.match(hero.props.subheading, /sales, accounting, inventory, projects and people/);
  assert.equal(hero.props.ctaLabel, "Get Actus");
  assert.equal(hero.props.ctaHref, "/open-source");
  assert.equal(hero.props.secondaryLabel, "Take a product tour");
  assert.equal(hero.props.secondaryTargetBlockId, "home-tour");
  assert.equal(hero.props.secondaryStartItemId, "crm");
  const tour = home.content.find((b) => b.type === "ProductTour");
  assert.equal(tour.props.id, "home-tour");
  assert.equal(tour.props.initialItemId, "orders");
  assert.equal(normalizeTourItems(tour.props.items).length, 7);
  const design = home.root.props.design;
  assert.equal(design.logoImage, "/actus-logo.svg");
  assert.equal(design.headerCtaLabel, "Join the waitlist");
  assert.equal(design.sourceLinkHref, "https://github.com/actuserp/actus-erp");
  assert.match(design.fontBody, /Public Sans/);
  assert.doesNotMatch(JSON.stringify(home), /—|–|notion|quickbooks|odoo|erpnext/i);
});

test("CRM feature and Features archive carry the first slice", () => {
  const crm = actusSitePageData(ACTUS_SITE_PAGES.find((p) => p.slug === "features/crm"));
  const tour = crm.content.find((b) => b.type === "ProductTour");
  assert.ok(tour, "CRM tour");
  assert.deepEqual(normalizeTourItems(tour.props.items).map((i) => i.id), ["crm", "orders"]);
  const archive = actusSitePageData(ACTUS_SITE_PAGES.find((p) => p.slug === "features"));
  const directory = archive.content.find((b) => b.type === "DirectorySearch");
  assert.ok(directory, "features directory");
  const featureChildren = ACTUS_SITE_PAGES.filter((p) => p.slug.startsWith("features/"));
  assert.equal(directory.props.items.length, featureChildren.length);
  assert.ok(directory.props.items.some((i) => i.href === "/site/features/crm"));
});

test("seed homepage and media rows match the generators, draft and unpublished", () => {
  const seed = JSON.parse(read("seed-data/seed.json"));
  const home = seed["website:pages"].rows.find((r) => r[0] === "wb-actus-home");
  assert.equal(home[3], "Draft");
  const body = JSON.parse(home[4]);
  assert.equal(body.content[0].props.heading, "Open-source ERP for small and mid-size businesses.");
  assert.ok(body.content.some((b) => b.type === "ProductTour"));
  const mediaIds = new Set(seed["website:media"].rows.map((r) => r[0]));
  for (const media of ACTUS_MARKETING_MEDIA) assert.ok(mediaIds.has(media.id), media.id);
  const site = seed["website:sites"].rows.find((r) => r[0] === "wb-site-actus");
  assert.equal(site[4], "Draft");
});

test("previous homepage starter is refreshable, owner edits are not", () => {
  const seed = JSON.parse(read("seed-data/seed.json"));
  const home = seed["website:pages"].rows.find((r) => r[0] === "wb-actus-home");
  assert.equal(isUnchangedActusStarterBody(home[4]), false, "new body is current");
  const edited = home[4].replace("Open-source ERP for small and mid-size businesses.", "My own heading.");
  assert.equal(isUnchangedActusStarterBody(edited), false);
});

test("tour rendering: keyboard dialog, escape, focus return, mobile pan, deferred images", () => {
  const src = read("src/components/website/block-components.tsx");
  const tour = src.slice(src.indexOf("function ProductTourBlock"), src.indexOf("export function WebsiteBlockView"));
  assert.match(tour, /role="tablist"/);
  assert.match(tour, /aria-selected/);
  assert.match(tour, /<dialog/);
  assert.match(tour, /aria-label=\{zoomItem/);
  assert.match(tour, /Escape/);
  assert.match(tour, /zoomButtonRef\.current\?\.focus\(\)/);
  assert.match(tour, /overflow: "auto"/);
  assert.match(tour, /minWidth: 980/);
  assert.match(tour, /loading=\{selected\.id === initial\?\.id \? "eager" : "lazy"\}/);
  assert.match(tour, /No product screens yet\. Add the first image/);
  assert.doesNotMatch(tour, /fetch\(/);
  // Hero secondary scrolls, focuses CRM, updates selected screen.
  assert.match(src, /actus-tour-select/);
  assert.match(src, /scrollIntoView/);
  assert.match(src, /aria-selected="true"\]'\)\?\.focus/);
});

test("header and footer controls: source, groups, waitlist, mobile disclosure, icons, contrast", () => {
  const src = read("src/components/website/block-components.tsx");
  assert.match(src, /actus-header-mobile/);
  assert.match(src, /aria-label="Open menu"/);
  assert.match(src, /sourceLinkLabel/);
  assert.match(src, /minHeight: 44/);
  assert.match(src, /:focus-visible/);
  assert.match(src, /SOCIAL_ICON_PATHS/);
  assert.match(src, /aria-label=\{l\.label\}/);
  assert.match(src, /onDark/);
  assert.match(src, /#e6f2ec/);
  const editor = read("src/components/website/HeaderFooterEditor.tsx");
  assert.match(editor, /Source link label/);
  assert.match(editor, /Waitlist action label/);
  const config = read("src/components/website/puck-config.tsx");
  assert.match(config, /ProductTour:/);
  assert.match(config, /TourItemsEditor/);
  assert.match(config, /draggable/);
  assert.match(config, /\/api\/website\/media/);
  assert.match(config, /secondaryTargetBlockId/);
  assert.match(config, /mediaPosition/);
  assert.match(config, /headingScale/);
});

test("local Public Sans font ships as text and is imported by the block library", () => {
  const css = read("src/app/site/public-sans.css");
  assert.match(css, /@font-face/);
  assert.match(css, /font-family: "Public Sans"/);
  assert.match(css, /data:font\/woff2;base64,/);
  assert.match(read("src/components/website/block-components.tsx"), /public-sans\.css/);
});
