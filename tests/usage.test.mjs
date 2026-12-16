// Usage tab tests (Dec 10, 2026).
//
// No-database tests (always run): the ACTUS_HOSTED env parsing, and
// source assertions on the Usage page, the account menu entry, the
// HTTP smoke list, and .env.example. The page itself is a server
// component that reads the env var per request; there is no API route
// and no database behind it, so nothing here needs Postgres.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const { HOSTED_ENV_VAR, isHostedDeployment } = await import("../src/lib/deployment.ts");

const usagePageSrc = fs.readFileSync(path.join(root, "src/app/usage/page.tsx"), "utf8");
const crmAppSrc = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const smokeSrc = fs.readFileSync(path.join(root, "scripts/check-smoke.mjs"), "utf8");
const envExampleSrc = fs.readFileSync(path.join(root, ".env.example"), "utf8");

// Run fn with process.env replaced by vars (keys absent from vars are
// removed, then restored), so one test cannot leak env into another.
function withEnv(vars, fn) {
  const saved = {};
  const keys = new Set([...Object.keys(vars), HOSTED_ENV_VAR]);
  for (const key of keys) saved[key] = process.env[key];
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const key of keys) delete process.env[key];
    for (const [key, value] of Object.entries(saved)) {
      if (value !== undefined) process.env[key] = value;
    }
  }
}

test("isHostedDeployment is false when ACTUS_HOSTED is unset (self-hosted is the default)", () => {
  withEnv({}, () => assert.equal(isHostedDeployment(), false));
});

test("isHostedDeployment accepts exactly 1 and true", () => {
  withEnv({ ACTUS_HOSTED: "1" }, () => assert.equal(isHostedDeployment(), true));
  withEnv({ ACTUS_HOSTED: "true" }, () => assert.equal(isHostedDeployment(), true));
  withEnv({ ACTUS_HOSTED: "TRUE" }, () => assert.equal(isHostedDeployment(), true));
  withEnv({ ACTUS_HOSTED: "  True  " }, () => assert.equal(isHostedDeployment(), true));
});

test("isHostedDeployment fails closed to self-hosted on anything else", () => {
  for (const value of ["0", "false", "", "yes", "on", "hosted", "2"]) {
    withEnv({ ACTUS_HOSTED: value }, () => assert.equal(isHostedDeployment(), false, `ACTUS_HOSTED=${value}`));
  }
});

test("Usage page lists all six meters that will appear", () => {
  for (const meter of ["Website transfer", "Edge requests", "Database size", "File storage", "API calls", "Bank connections"]) {
    assert.ok(usagePageSrc.includes(meter), `missing meter: ${meter}`);
  }
  assert.ok(usagePageSrc.includes("Hosted lab metering"), "the hosted panel must name the synthetic lab metering");
  assert.ok(usagePageSrc.includes("no hosted meter here is a bill"), "lab meters must not read as billing");
  assert.ok(usagePageSrc.includes("included limit"), "each meter must be shown against the tier limit");
  assert.ok(usagePageSrc.includes("next tier"), "the panel must say what triggers the next tier");
});

test("Usage page shows the four tiers, monthly only, with no annual pricing", () => {
  for (const price of ["$0", "$500", "$1,499", "$5,999"]) {
    assert.ok(usagePageSrc.includes(price), `missing tier price: ${price}`);
  }
  for (const name of ["Founders", "Hosted Small Business", "Medium", "Enterprise"]) {
    assert.ok(usagePageSrc.includes(name), `missing tier: ${name}`);
  }
  assert.ok(!/annual/i.test(usagePageSrc), "no annual pricing anywhere on the Usage page");
  assert.ok(usagePageSrc.includes("monthly only"), "prices must be marked monthly only");
});

test("Usage page shows the Small Business included limits and scales Medium and Enterprise without inventing numbers", () => {
  for (const limit of ["100 GB website transfer", "2 million edge requests", "8 GB database", "10 GB file storage", "1 million API calls", "2 bank connections"]) {
    assert.ok(usagePageSrc.includes(limit), `missing Small Business limit: ${limit}`);
  }
  assert.ok(usagePageSrc.includes("Included limits scale with the tier"), "Medium and Enterprise must not carry invented limits");
});

test("Usage page self-hosted state links to the BPIC website for support", () => {
  assert.ok(usagePageSrc.includes("https://www.businessprocessimprovementconsultant.com"), "missing BPIC link");
  assert.ok(usagePageSrc.includes("contact Brendan"), "missing support line");
  assert.ok(usagePageSrc.includes("here"), "the word here must be the link");
});

test("Usage page has no em dashes or en dashes in its copy", () => {
  assert.ok(!usagePageSrc.includes("—"), "em dash found in Usage page");
  assert.ok(!usagePageSrc.includes("–"), "en dash found in Usage page");
});

test("Usage page is force-dynamic so the env var is read per request, not baked at build time", () => {
  assert.ok(usagePageSrc.includes('export const dynamic = "force-dynamic"'), "missing force-dynamic");
});

test("Usage is reachable from the app: the account menu has a Usage item that goes to /usage", () => {
  assert.ok(crmAppSrc.includes('popHandlers.acctUsage'), "missing acctUsage handler in the account menu");
  assert.ok(crmAppSrc.includes('window.location.href = "/usage"'), "Usage menu item must navigate to /usage");
  assert.ok(crmAppSrc.includes(">Usage</button>"), "missing Usage button in the account menu");
});

test("Usage is linked from the standalone shell and covered by the HTTP smoke list", () => {
  // Batch 3: the per-page cross-link rows are gone; the shell is the nav now.
  const shellSrc = fs.readFileSync(path.join(root, "src/components/StandaloneShell.tsx"), "utf8");
  assert.ok(shellSrc.includes("externalPage: active"), "usage renders inside the exact ERP shell");
  assert.ok(smokeSrc.includes('"/usage"'), "check-smoke.mjs must render /usage");
});

test(".env.example documents ACTUS_HOSTED with self-hosted as the default", () => {
  assert.ok(envExampleSrc.includes("ACTUS_HOSTED"), "missing ACTUS_HOSTED in .env.example");
  assert.ok(envExampleSrc.includes("self-hosted"), ".env.example must say self-hosted is the default");
});
