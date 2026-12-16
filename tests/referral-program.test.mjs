import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const lib = await import("../src/lib/referrals.ts");

test("referral: 20 percent of each hosted plan, monthly", () => {
  assert.equal(lib.commissionCentsForPlan("small-business"), 10000);
  assert.equal(lib.commissionCentsForPlan("medium"), 29980);
  assert.equal(lib.commissionCentsForPlan("enterprise"), 119980);
  assert.equal(lib.commissionCentsForPlan("enterprise", 800000), 160000);
});

test("referral: commission accrues every month the customer stays", () => {
  assert.deepEqual(lib.commissionPeriods("2027-06-15", "2027-09"), ["2027-06", "2027-07", "2027-08", "2027-09"]);
  assert.deepEqual(lib.commissionPeriods("2027-06-15", "2027-12", "2027-08-02"), ["2027-06", "2027-07", "2027-08"]);
});

test("referral: page draft copy and ledger migration exist, no payout rail", () => {
  const site = readFileSync("src/lib/website/actus-site.ts", "utf8");
  assert.match(site, /referral-program/);
  assert.match(site, /20 percent of their monthly plan, every month they stay/);
  const mig = readFileSync("supabase/migrations/0033_referral_program.sql", "utf8");
  for (const t of ["referral_partners", "referrals", "referral_commissions"]) assert.match(mig, new RegExp(t));
  assert.doesNotMatch(mig, /payout|stripe|transfer/i);
});
