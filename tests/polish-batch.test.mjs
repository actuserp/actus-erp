// Polish batch tests (Dec 12, 2026), branch polish-2026-12-12.
// Covers: MBP sample detection via Fulfillment status, stale overview
// copy normalization, toast dismissal on navigation, audit actor on
// every apiCall, and sitemap URLs under /site.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");

function sliceBetween(startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start !== -1, "missing " + startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(end !== -1, "missing " + endMarker);
  return src.slice(start, end);
}

const esc = (s) => String(s == null ? "" : s);
const moneyFmt = (n) => "$" + Number(n || 0);
const chipFor = () => "";
const personChip = () => "";
const subRelChip = () => "";
const parseRel = () => null;
const cellText = (c) => String(c == null ? "" : c);
const fmtDate = (d) => String(d || "");
const seedRow = () => null;
const rowActionsHtml = () => "";

test("MBP orders: sample marked in Fulfillment status is excluded from revenue", () => {
  // Private seed shape: no Status column, sample rows carry
  // Fulfillment status "Sample" at $100 each (6 rows, $600 total).
  const sd = {
    cols: [["Order"], ["Customer"], ["Plan"], ["Amount", "money"], ["Order date", "date"], ["Fulfillment status"], ["Type"]],
    rows: [],
  };
  const mbpTitleCell = (dbKey, r, labels) => {
    for (const label of labels) {
      const c = sd.cols.findIndex((col) => col[0] === label);
      if (c !== -1 && r[c + 1]) return String(r[c + 1]);
    }
    return String(r[1] || "");
  };
  const section = sliceBetween("function customColIdx(", "function renderSubPage() {");
  const factory = new Function(
    "esc", "moneyFmt", "chipFor", "personChip", "subRelChip", "parseRel", "cellText",
    "fmtDate", "seedRow", "rowActionsHtml", "currentMonthLabel",
    "mbpTitleCell", "mbpOrderCustomer", "MBP_AI_ASSIST_PRICE",
    section + "\nreturn { mbpOrdersData };"
  );
  const { mbpOrdersData } = factory(
    esc, moneyFmt, chipFor, personChip, subRelChip, parseRel, cellText,
    fmtDate, seedRow, rowActionsHtml, () => "December 2026",
    mbpTitleCell, (r) => mbpTitleCell("mbp:orders", r, ["Customer"]), 5
  );
  const rows = [
    ["mor1", "Sample order 1", "Sample Customer", "Queen Vertical", 100, "2026-12-01", "Sample", "Plan"],
    ["mor2", "Sample order 2", "Sample Customer", "Queen Vertical", 100, "2026-12-01", "Sample", "Plan"],
    ["mo9", "MBP-1009", "Alex Rivera", "Queen Vertical", 100, "2026-12-03", "Delivered", "Plan"],
  ];
  const data = mbpOrdersData(sd, rows);
  assert.equal(data.samples, 2, "both Fulfillment-status samples detected");
  assert.equal(data.revenue, 100, "only the real $100 order counts as revenue");
  assert.equal(data.plans, 1);
  assert.equal(data.orders[0].status, "Sample", "sample status shown even with no Status column");
});

test("MBP dashboard sample check reads Fulfillment status too", () => {
  const fn = sliceBetween("function mbpIsSampleOrder(r) {", "function mbpOrders() {");
  assert.ok(fn.includes('"Fulfillment status"'), "checks the seed column label");
  assert.ok(fn.includes('"Status"'), "still checks Status where it exists");
});

test("stale overview copy is rewritten to neutral copy at load", () => {
  const fn = sliceBetween("function freshDesc(desc) {", "MODULES.forEach(function (m) { if (m.desc)");
  const freshDesc = new Function(fn + "\nreturn freshDesc;")();
  assert.equal(
    freshDesc("Demo sample data for a fictional company: deals, contacts, and companies."),
    "Companies, contacts, and deals in one database with table, board, and calendar views."
  );
  assert.equal(
    freshDesc("Demo Company combined financials, one column per entity."),
    "One column per entity plus a total. Intercompany balances are not eliminated."
  );
  assert.equal(freshDesc("Orders from quote to paid."), "Orders from quote to paid.", "current copy unchanged");
  assert.ok(!freshDesc("Demo sample data for a fictional company.").includes("—"), "no em dash");
});

test("toast dismisses on navigation and after 4 seconds", () => {
  assert.ok(src.includes("ms || 4000"), "default toast timeout is 4s, long enough to read (Dec 19, 2026 audit)");
  const handler = sliceBetween('window.addEventListener("hashchange"', "stateFromHash();");
  assert.ok(handler.includes("hideToast();"), "hash navigation dismisses the toast");
});

test("every apiCall carries the signed-in user as audit actor", () => {
  const apiCall = sliceBetween("function apiCall(path, body) {", "function withActor(body)");
  assert.ok(apiCall.includes("body.actor = currentUserName()"), "actor defaults to the signed-in user");
  assert.ok(apiCall.includes("body.actor == null"), "an explicit actor is kept");
  // The fallback name itself is untouched (declined cleanup, Dec 9).
  const audit = fs.readFileSync(path.join(root, "src/lib/audit.ts"), "utf8");
  assert.ok(audit.includes('export const AUDIT_ACTOR = "Ron Burgundy";'));
});

test("sitemap public URLs serve under /site", async () => {
  const { publicUrlFor, PUBLIC_URL_PATTERNS } = await import("../src/lib/website/urls.ts");
  assert.equal(publicUrlFor("hr:job-postings", ["j1", "Service Technician"]), "/site/jobs/service-technician");
  assert.equal(publicUrlFor("purchasing:products-and-stock", ["p1", "Queen Kit"]), "/site/products/queen-kit");
  for (const [key, prefix] of Object.entries(PUBLIC_URL_PATTERNS)) {
    if (prefix) assert.ok(prefix.startsWith("/site/"), key + " prefix serves under /site: " + prefix);
  }
});
