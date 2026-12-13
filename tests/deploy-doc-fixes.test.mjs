// Stranger self-deploy fixes (Dec 13, 2026).
//
// Covers the small code blockers the deploy doc refresh found: the
// shipped vercel.json cron schedules deploy clean on the Hobby plan
// (each job at most once a day), the automations tick answers GET for
// Vercel Cron behind the same secret guard, the sign-in screen copy
// holds on a deployed copy, the onboarding marker persists in the
// database with a fresh-install shape check, and the doctor ships a
// fresh-install expectations file. The live halves (a real Vercel
// deploy, a real Supabase project) stay with the stranger test.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("vercel.json crons are Hobby-compatible: both ticks, each at most once a day", () => {
  const vercel = JSON.parse(read("vercel.json"));
  assert.ok(Array.isArray(vercel.crons), "vercel.json must carry a crons list");
  for (const tickPath of ["/api/social/tick", "/api/automations/tick"]) {
    const entry = vercel.crons.find((c) => c.path === tickPath);
    assert.ok(entry, "vercel.json must carry a cron entry for " + tickPath);
    // Hobby allows each cron job at most once a day: one fixed minute
    // and hour, every day. A step or range in any field runs more
    // often and fails the deployment.
    assert.match(
      entry.schedule,
      /^\d{1,2} \d{1,2} \* \* \*$/,
      tickPath + " schedule must run at most once a day, got " + entry.schedule
    );
  }
});

test("deploy doc documents the daily default and the paid-plan opt-in", () => {
  const deploy = read("docs/deploy.md");
  assert.match(deploy, /Hobby-compatible/);
  assert.match(deploy, /\*\/5 \* \* \* \*/, "the five minute opt-in schedule is named");
  assert.match(deploy, /GET \/api\/automations\/tick/);
  assert.doesNotMatch(deploy, /external scheduler calls it/);
});

test("automations tick answers GET behind the same secret guard as POST", async () => {
  const src = read("src/app/api/automations/tick/route.ts");
  assert.match(src, /export async function GET/, "Vercel Cron triggers GET");
  assert.match(src, /export async function POST/, "POST stays for a manual run");
  assert.match(src, /cronAuthorized\(request\)/, "both methods share the guard");

  // Unauthorized GETs answer 401 without touching the database, so
  // this runs with no Postgres reachable.
  const { GET } = await import("../src/app/api/automations/tick/route.ts");
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-cron-secret";
  try {
    const noHeader = await GET(new Request("http://localhost/api/automations/tick"));
    assert.equal(noHeader.status, 401);
    const wrong = await GET(
      new Request("http://localhost/api/automations/tick", {
        headers: { Authorization: "Bearer wrong-secret" },
      })
    );
    assert.equal(wrong.status, 401);
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  }
});

test("sign-in screen copy holds on a deployed copy", () => {
  const src = read("src/app/erp/AuthScreen.tsx");
  assert.doesNotMatch(src, /runs on this computer/);
  assert.doesNotMatch(src, /never sent anywhere/);
  assert.match(src, /your own database/);
  assert.match(src, /Supabase project/);
});

test("onboarding marker persists in the database meta table", () => {
  const src = read("src/lib/company-onboarding.ts");
  assert.match(src, /ONBOARDING_META_KEY = "company-onboarding"/);
  assert.match(src, /INSERT INTO meta \(key, value\)/);
  assert.match(src, /readOnboardingDb/);
  // The local file marker still migrates in, so a completed local
  // install never sees the wizard again after the move.
  assert.match(src, /readOnboardingFile\(\)/);
  const route = read("src/app/api/onboarding/route.ts");
  assert.match(route, /writeOnboardingState/, "wizard saves go through the database marker");
  assert.doesNotMatch(route, /writeOnboardingFile/);
});

test("fresh-install shape check: seeded Demo Company only shows the wizard", async () => {
  const { isFreshPublicInstall, parseOnboardingState } = await import(
    "../src/lib/company-onboarding.ts"
  );
  // Migrated, not yet seeded.
  assert.equal(isFreshPublicInstall([]), true);
  // The public seed: Demo Company, Entity 1, nothing else.
  assert.equal(isFreshPublicInstall([["e1", "Entity 1", "Demo Company"]]), true);
  // An install with history: extra companies, or the company renamed.
  assert.equal(
    isFreshPublicInstall([
      ["e1", "Entity 1", "Demo Company"],
      ["e2", "Entity 2", "Second Company"],
    ]),
    false
  );
  assert.equal(isFreshPublicInstall([["e1", "Entity 1", "Renamed Company"]]), false);
  assert.equal(isFreshPublicInstall([["e8", "Entity 8", "Demo Company"]]), false);

  // Marker parsing: a stored row round-trips, junk reads as no marker.
  const stored = JSON.stringify({
    completed: true,
    grandfathered: false,
    deferred: false,
    completedAt: "2026-12-13",
    step: 9,
    draft: { businessName: "Example Co" },
  });
  const parsed = parseOnboardingState(stored);
  assert.equal(parsed.completed, true);
  assert.equal(parsed.draft.businessName, "Example Co");
  assert.equal(parseOnboardingState("not json"), null);
  assert.equal(parseOnboardingState(null), null);
});

test("doctor fresh-install expectations match the public seed shape", () => {
  const fresh = JSON.parse(read("scripts/doctor-expectations-fresh.json"));
  const maintainer = JSON.parse(read("scripts/doctor-expectations.json"));
  assert.equal(fresh.entityTags.demo, "Entity 1");
  assert.deepEqual(fresh.bankFeeds, { bpic: 0, demo: 0, mbp: 0, untagged: 9 });
  // The books are the same known good anchors on both installs; only
  // the company shape differs.
  assert.deepEqual(fresh.trialBalance, maintainer.trialBalance);
  assert.deepEqual(fresh.profitAndLoss, maintainer.profitAndLoss);
  assert.deepEqual(fresh.balanceSheet, maintainer.balanceSheet);
  assert.deepEqual(fresh.demoCrm, maintainer.demoCrm);
  assert.equal(fresh.trialBalance.debits, 241138.5);
  assert.equal(fresh.profitAndLoss.net, 73199);
  assert.equal(fresh.balanceSheet.assets, 133489);
  // The stranger-facing docs point at the fresh file.
  for (const doc of ["docs/deploy.md", "docs/local-supabase-setup.md", "docs/doctor.md", "README.md"]) {
    assert.match(read(doc), /doctor-expectations-fresh\.json/, doc + " names the fresh file");
  }
});
