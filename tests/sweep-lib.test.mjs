// Sweep fix batch, lib side (Dec 12, 2026). Pure checks for the
// fixes builder 3 owns: native-only automation, bank-feed matching,
// actor resolution, cell validation and normalization, formula
// columns, capacity and currency math, website status counting and
// preview-token stripping, redirect validation, Stripe status label,
// profitability invoice counts, usage formatting, and the build
// version source.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

const { suggestFeedCategory } = await import("../src/lib/bank-feed.ts");
const { actorName, isAuditTrailDb } = await import("../src/lib/audit.ts");
const { cellValueError, normalizeCellValue, relationSelfLinkError } = await import("../src/lib/csv-import.ts");
const { evaluateFormula, isValidFormula } = await import("../src/lib/formula.ts");
const { capacityPercent, convertToBase, convertedTotal, isPlaceholderRate } = await import("../src/lib/reporting-math.ts");
const { countWebsiteStatuses, dedupePublishFields, mediaThumbnailUrl, resolveSiteName, withoutPreviewToken } =
  await import("../src/lib/website/data.ts");
const { redirectValidationError } = await import("../src/lib/website/redirects.ts");
const { stripeStatusLabel } = await import("../src/lib/stripe.ts");
const { computeClientProfit, computeJobProfit, computeUnattributed } = await import("../src/lib/profitability.ts");
const { formatBytes } = await import("../src/lib/usage.ts");
const { buildVersionLabel, readBuildVersion } = await import("../src/lib/version.ts");

test("automation is native only: no provider seam, no third-party engine names", () => {
  assert.ok(!/createActivepiecesProvider|ActivepiecesProvider/.test(read("src/lib/automation/providers.ts")), "provider seam removed");
  for (const f of ["src/lib/automation.ts", "src/lib/automation/actions.ts", "docs/flow-automation-v1.md", "README.md"]) {
    assert.ok(!/activepieces|n8n/i.test(read(f)), f);
  }
  assert.ok(!read("README.md").includes("no hosted Actus"), "README must not deny the hosted edition");
});

test("bank feed: Staples is not fuel, bank fee is not depreciation, United is not owner draw", () => {
  const rules = [
    { id: "r-fuel", keyword: "tap", accountId: "fuel", position: 0 },
    { id: "r-bank", keyword: "bank", accountId: "depreciation", position: 1 },
    { id: "r-uni", keyword: "uni", accountId: "owner-draw", position: 2 },
    { id: "r-staples", keyword: "staples", accountId: "office-supplies", position: 3 },
    { id: "r-fee", keyword: "bank fee", accountId: "bank-fees", position: 4 },
    { id: "r-united", keyword: "united", accountId: "travel", position: 5 },
  ];
  assert.equal(suggestFeedCategory("Staples", "Staples, job folders", rules, []).accountId, "office-supplies");
  assert.equal(suggestFeedCategory("Gringotts Bank", "bank fee, monthly service", rules, []).accountId, "bank-fees");
  assert.equal(suggestFeedCategory("United Airlines", "United flight", rules, []).accountId, "travel");
});

test("actor is the signed-in caller, fallback only when nobody is known", () => {
  assert.equal(actorName({ name: "Brendan Steele" }), "Brendan Steele");
  assert.equal(actorName(null), "Ron Burgundy");
  assert.equal(actorName({ name: "  " }), "Ron Burgundy");
  assert.equal(isAuditTrailDb("users:audit-trail"), true);
  assert.equal(isAuditTrailDb("users:users"), false);
});

test("cell validation rejects abc in a number and money rounds to cents", () => {
  assert.ok(cellValueError("number", "abc"));
  assert.ok(cellValueError("money", "abc"));
  assert.equal(cellValueError("number", "7"), null);
  assert.equal(normalizeCellValue("money", 123.44999999999999), 123.45);
  assert.equal(normalizeCellValue("money", 999.9899999999999), 999.99);
  assert.equal(normalizeCellValue("number", "7"), 7);
  assert.equal(normalizeCellValue("money", ""), "");
});

test("relation self-link is rejected in marker and bare forms", () => {
  assert.ok(relationSelfLinkError("@sb:databases:document-templates:r1", "r1"));
  assert.ok(relationSelfLinkError("r1", "r1"));
  assert.ok(relationSelfLinkError(["@co:co1", "@co:co2"], "co2"));
  assert.equal(relationSelfLinkError("@co:co1", "co2"), null);
  assert.equal(relationSelfLinkError("", "co2"), null);
});

test("formula columns compute safely without eval", () => {
  assert.equal(evaluateFormula("{Amount} * {Quantity}", { Amount: 12.5, Quantity: 4 }), 50);
  assert.equal(evaluateFormula("({A} + {B}) / 2", { A: 10, B: 20 }), 15);
  assert.equal(evaluateFormula("{A} / 0", { A: 10 }), null);
  assert.equal(evaluateFormula("process.exit(1)", {}), null);
  assert.equal(isValidFormula("{Amount} * 2"), true);
});

test("capacity percentages match the hours", () => {
  assert.equal(capacityPercent(27, 40), 68);
  assert.equal(capacityPercent(32, 40), 80);
  assert.equal(capacityPercent(38, 40), 95);
  assert.equal(capacityPercent(35, 40), 88);
  assert.equal(capacityPercent(10, 0), null);
});

test("multi-currency: placeholder rate 1 does not convert, real rates total in base", () => {
  assert.equal(isPlaceholderRate("JPY", 1, "USD"), true);
  assert.equal(isPlaceholderRate("USD", 1, "USD"), false);
  assert.equal(convertToBase(15000, "JPY", 1, "USD"), null);
  assert.equal(convertToBase(15000, "JPY", 150, "USD"), 100);
  const total = convertedTotal(
    [
      { amount: 100, currency: "USD", rate: 1 },
      { amount: 15000, currency: "JPY", rate: 150 },
      { amount: 50, currency: "AUD", rate: 1 },
    ],
    "USD"
  );
  assert.deepEqual(total, { total: 200, converted: 2, unconverted: 1 });
});

test("website dashboard counts scheduled and in-review as themselves, not drafts", () => {
  const counts = countWebsiteStatuses([
    { status: "Draft" },
    { status: "Scheduled" },
    { status: "In review" },
    { status: "Published" },
  ]);
  assert.deepEqual(counts, { total: 4, draft: 1, published: 1, scheduled: 1, inReview: 1, other: 0 });
});

test("preview token never rides along in list data", () => {
  const page = withoutPreviewToken({ id: "p1", title: "Home", previewToken: "secret" });
  assert.deepEqual(page, { id: "p1", title: "Home" });
});

test("duplicate publish fields collapse to one publish date", () => {
  const row = dedupePublishFields({ Post: "X", Published: "2026-12-01", "Publish date": "", "Publish at": "2026-12-02" });
  assert.equal(row["Publish date"], "2026-12-02");
  assert.equal("Published" in row, false);
  assert.equal("Publish at" in row, false);
});

test("media thumbnails and one site name source", () => {
  assert.equal(mediaThumbnailUrl({ file: "/api/uploads/hero.jpg" }), "/api/uploads/hero.jpg");
  assert.equal(mediaThumbnailUrl({ file: "/api/uploads/spec.pdf" }), "");
  assert.equal(resolveSiteName({ name: "Main site" }, "Burgundy Workshop"), "Main site");
  assert.equal(resolveSiteName(null, "Consulting site"), "Consulting site");
});

test("redirect validation names both fields and refuses self redirects", () => {
  assert.equal(redirectValidationError("", ""), "From and To must be paths starting with /");
  assert.equal(redirectValidationError("/old", "new"), "From and To must be paths starting with /");
  assert.ok(redirectValidationError("/old", "/old"));
  assert.equal(redirectValidationError("/old", "/new"), null);
  assert.equal(redirectValidationError("/old", "https://example.com/new"), null);
});

test("stripe status has one label for card and table", () => {
  assert.equal(stripeStatusLabel("test-ready"), "Test mode ready");
  assert.equal(stripeStatusLabel("live-ready"), "Live mode ready");
  assert.equal(stripeStatusLabel("not-configured"), "Not configured");
});

test("profitability counts invoices per job and per client, including company-less job invoices", () => {
  const jobs = [["j1", "Kitchen", "@co:co1", "Open"]];
  const invoices = [
    ["i1", "INV-1", "@co:co1", "", 1000, 0, 1000, "2026-12-20", "Sent", "", "", "", "", "@sb:projects:jobs:j1"],
    ["i2", "INV-2", "", "", 500, 0, 500, "2026-12-20", "Sent", "", "", "", "", "@sb:projects:jobs:j1"],
    ["i3", "INV-3", "@co:co1", "", 250, 0, 250, "2026-12-20", "Sent", "", "", "", "", ""],
  ];
  const args = {
    jobs,
    time: [],
    expenses: [],
    invoices,
    users: [],
    companyName: () => "Acme",
    companyEntity: () => "Entity 1",
    activeEntity: "Entity 1",
    visible: () => true,
  };
  const profit = computeJobProfit(args);
  assert.equal(profit[0].invoiceCount, 2);
  assert.equal(profit[0].revenue, 1500);
  const clients = computeClientProfit({
    jobs: profit,
    invoices,
    companyName: () => "Acme",
    companyEntity: () => "Entity 1",
    activeEntity: "Entity 1",
    companyVisible: () => true,
  });
  assert.equal(clients[0].invoiceCount, 2);
  const unattributed = computeUnattributed({
    invoices,
    expenses: [],
    companyEntity: () => "Entity 1",
    activeEntity: "Entity 1",
    visible: () => true,
  });
  assert.equal(unattributed.invoices.count, 1);
});

test("usage bytes format and build version label", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  const version = readBuildVersion(root);
  assert.ok(version.version.length > 0);
  assert.ok(buildVersionLabel(version).startsWith("v" + version.version));
});

test("audit and visibility pages have loading, error, and empty states", () => {
  const audit = read("src/app/audit/page.tsx");
  assert.ok(audit.includes("No audit entries match"));
  assert.ok(audit.includes("Retry"));
  const visibility = read("src/app/settings/visibility/page.tsx");
  assert.ok(visibility.includes("Loading visibility settings"));
  assert.ok(visibility.includes("No visibility settings loaded yet"));
  const usage = read("src/app/usage/page.tsx");
  assert.ok(usage.includes("This install"));
  assert.ok(usage.includes("readInstallUsage"));
});
