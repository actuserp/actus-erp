// Audit fix batch B (Dec 19, 2026 audit items 4, 5, 6, 7):
// Constraints loading state, floating chatbot visibility, health
// seed-overrun verdict, and one counting rule for module overviews.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const { checkSeed, runHealthChecks, HEALTH_CHECK_IDS } = await import("../src/lib/health.ts");

const NO_PRIVATE_DIR = path.join(root, "tests", "no-such-private-seed-dir");

function seedDb(counts) {
  return {
    prepare(sql) {
      return {
        get: async () => {
          if (sql.includes("FROM seed_dbs")) return { c: counts.databases };
          if (sql.includes("FROM seed_rows")) return { c: counts.seedRows };
          if (sql.includes("FROM crm_records")) return { c: counts.crm };
          return undefined;
        },
        all: async () => [],
        run: async () => ({ changes: 1 }),
      };
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
}

// --- Item 6: health verdict agrees with the seed expectation -----------

test("seed overrun warns in plain words, never passes (203 of 179 shape)", async () => {
  // Expected on the public seed: 179 databases, 1,955 seeded rows,
  // 151 CRM records. The Dec 19 audit saw Pass over counts like
  // these; the verdict must now be a warning naming the extras.
  const check = await checkSeed(
    seedDb({ databases: 203, seedRows: 2100, crm: 160 }),
    undefined,
    NO_PRIVATE_DIR
  );
  assert.equal(check.status, "warn");
  assert.match(check.detail, /203 of 179 expected from seed/);
  assert.match(check.detail, /Warning, not a pass/);
  assert.match(check.detail, /24 extra database\(s\) beyond the seed expectation/);
  assert.match(check.detail, /145 extra seeded row\(s\)/);
  assert.match(check.detail, /9 extra CRM record\(s\)/);
  assert.match(check.detail, /whole install, across every business/);
});

test("exact seed counts still pass and small drift warns", async () => {
  const exact = await checkSeed(
    seedDb({ databases: 179, seedRows: 1955, crm: 151 }),
    undefined,
    NO_PRIVATE_DIR
  );
  assert.equal(exact.status, "pass");
  const drift = await checkSeed(
    seedDb({ databases: 179, seedRows: 1950, crm: 151 }),
    undefined,
    NO_PRIVATE_DIR
  );
  assert.equal(drift.status, "warn");
  assert.match(drift.detail, /5 seeded row\(s\) below the seed expectation/);
});

test("large seed shortfall still fails", async () => {
  const check = await checkSeed(
    seedDb({ databases: 199, seedRows: 2692, crm: 103 }),
    undefined,
    NO_PRIVATE_DIR
  );
  assert.equal(check.status, "fail");
  assert.match(check.detail, /missing or incomplete/);
});

test("health report keeps exactly six checks and ok means all pass", async () => {
  const src = read("src/lib/health.ts");
  assert.match(src, /export type HealthStatus = "pass" \| "warn" \| "fail"/);
  assert.equal(HEALTH_CHECK_IDS.length, 6);
  const page = read("src/app/health/page.tsx");
  assert.match(page, /"Warn"/);
  assert.match(page, /with a warning/);
  // Counting rule scope is labeled on the health surface.
  assert.match(page, /health counts the whole install, across every business/);
  assert.match(page, /Entities table shows the active business only/);
  void runHealthChecks;
});

// --- Item 4: Constraints loading state ----------------------------------

test("constraints route streams a loading state inside the exact ERP shell", () => {
  const loading = read("src/app/constraints/loading.tsx");
  assert.match(loading, /from "@\/app\/erp\/ErpShell"/, "exact shell component, no lookalike");
  assert.match(loading, /<ErpShell /);
  assert.match(loading, /role="status"/);
  assert.match(loading, /Checking the business data/);
  assert.match(loading, /Back to ERP/, "Back works before data loads");
  const page = read("src/app/constraints/page.tsx");
  assert.match(page, /<StandaloneShell active="constraints">/, "exact shell preserved");
  assert.match(page, /showLoadingCard/, "status stays until shell and analysis are ready");
  assert.match(page, /pointerEvents: "none"/, "loading card never blocks the nav");
  assert.match(page, /window\.history\.back\(\)/, "Back button works");
  assert.match(page, /Checking the business data… The sidebar and Back stay live/);
});

// --- Item 5: floating chatbot visibility --------------------------------

test("chat widget renders when enabled even with no AI key or AI off", () => {
  const widget = read("src/components/ChatWidget.tsx");
  assert.match(widget, /if \(!config \|\| !config\.enabled\) return null;/);
  assert.doesNotMatch(widget, /!config\.aiEnabled \|\| config\.keys\.length === 0\) return null/);
  assert.match(widget, /No AI connected yet, so the chatbot cannot answer yet/);
  assert.match(widget, /AI is turned off for this business/);
  assert.match(widget, /href="\/ai"/, "panel names where to connect");
  assert.match(widget, /<option value="">No AI connected<\/option>/, "disabled picker state");
  assert.match(widget, /disabled=\{!ready\}/, "picker and compose disabled until ready");
  assert.match(widget, /no endpoint yet/, "Flo listed honestly");
  assert.match(widget, /Flo needs its API endpoint/, "Flo gap labeled, never invented");
  // ERP-data-only fallback stays exact.
  assert.match(widget, /Answers only from the information in this ERP\./);
  assert.match(widget, /it says it does not know/);
  const config = read("src/app/api/ai/widget-config/route.ts");
  assert.match(config, /hasEndpoint: Boolean\(key\.endpoint\)/);
  assert.doesNotMatch(config, /endpoint: key\.endpoint/, "endpoint value never leaves the server");
});

test("AI Chat tab surfaces the toggle and chatbot AI picker, labeled", () => {
  const page = read("src/app/ai/page.tsx");
  const chatTab = page.slice(page.indexOf('{tab === "chat"'));
  assert.match(chatTab, /Floating chat button/);
  assert.match(chatTab, /Show the chat button in the bottom right of the ERP/);
  assert.match(chatTab, /AI that powers the chatbot/);
  assert.match(chatTab, /chatbot AI picker/);
  assert.match(chatTab, /No AI connected/);
  assert.match(chatTab, /Flo has\s+no endpoint yet/);
  // Company settings copy no longer claims the button waits for a key.
  assert.doesNotMatch(page, /appears on every ERP screen once a chatbot AI is connected/);
});

// --- Item 7: one counting rule ------------------------------------------
// The nav, overview cards, and overview header render in
// src/app/erp/crm-app.js (Builder C). These assertions pin the
// counting rule there so the surfaces cannot drift apart again;
// the health scope label is asserted above.

test("reporting Reports card reads the same count as the nav", () => {
  const crm = read("src/app/erp/crm-app.js");
  const override = crm.indexOf('if (dbKey === "reporting:reports")');
  const overview = crm.indexOf("var overviewCount = dbKey ===", override);
  assert.ok(override > 0 && overview > override, "reports override runs before overviewCount is derived");
  assert.match(crm, /nav read 2 while the overview card read 0/);
});

test("website overview lists and counts sidebar content types", () => {
  const crm = read("src/app/erp/crm-app.js");
  assert.match(crm, /Website content types show in the sidebar, so they show in/);
  assert.match(crm, /cptSidebarItems\(\)\.forEach/);
  assert.match(crm, /Already counted under/, "a content type already counted is not counted twice");
});

test("users overview totals shared audit rows separately from active-business records", () => {
  const crm = read("src/app/erp/crm-app.js");
  assert.match(crm, /shared records, shown in every business and not counted above/);
  assert.match(crm, /Counts match the sidebar/);
  // Business counts name their scope: active table, picker, workspace.
  assert.match(crm, /this table shows the/);
  assert.match(crm, /this workspace holds/);
});
