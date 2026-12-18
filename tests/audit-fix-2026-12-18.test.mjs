import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const app = read("src/app/erp/crm-app.js");
const site = read("src/lib/website/actus-site.ts");
const editor = read("src/components/website/WebsiteEditor.tsx");
const roles = read("src/lib/business-roles.ts");
const css = read("src/app/erp/crm.css");

test("positioning is customizable for any business", () => {
  assert.match(site, /customizable for any business/);
  assert.doesNotMatch(site, /local service businesses|small and mid-size service businesses and agencies/);
  assert.doesNotMatch(app, /books for service businesses|paid, for service businesses/);
});
test("entities table scoped to active business", () => {
  assert.match(app, /users:entities"\) return String\(row\[1\][^\n]*state\.activeEntity/);
});
test("careers jobs list, site assignment, draft statuses", () => {
  assert.match(editor, /Add Jobs list/);
  assert.match(editor, /makeBlock\("JobsList"/);
  assert.match(app, /Site: activeWebsiteSiteName\(\)/);
  assert.match(app, /hr:job-postings[^\n]*\["Draft", "Open", "Closed"\]/);
  assert.match(app, /hr:employees[^\n]*\["Active", "Inactive", "Departed"\]/);
  assert.match(read("src/app/api/seed-rows/delete/route.ts"), /website:page-versions/);
});
test("departure apply and assignees", () => {
  assert.match(roles, /export async function applyDeparture/);
  assert.match(roles, /employeeMarkedDeparted/);
  assert.match(app, /Apply departure and transfer work/);
  assert.match(app, /SEED\["hr:employees"\]/);
  assert.match(app, /hasAssignee[^\n]*assigned to/);
});
test("filtered empty, panel, toast, starter, registry, zoom, channels", () => {
  assert.match(app, /No records match your search, filter, or view/);
  assert.match(app, /lastPageKey = pageKey;\n\s+if \(typeof closePanel/);
  assert.match(css, /\.toast \{[^}]*left: 50%/);
  assert.match(app, /modeEntityName \+ " now uses/);
  assert.match(app, /ownerTabs/);
  assert.match(app, /MB\.pan\.y = 24 - topY/);
  assert.match(app, /CH\.activeId = res\.channel\.id/);
});
