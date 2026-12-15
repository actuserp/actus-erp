// Waitlist and onboarding walk (Dec 13, 2026).
//
// Covers the new-user path end to end at the logic level: the
// public waitlist join stores one row per email, company setup is
// open with no sign-in only during the fresh-install window, a
// signed-in Admin resumes it, other roles are refused, draft saves
// keep typed fields and can never re-arm the one-time clean start,
// and the copy rules hold on the surfaces a new user sees.
//
// Live Postgres tests at the end prove migration 0016 on a real
// database when one is reachable, and skip with a named note
// otherwise, the same pattern as the team channels tests.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const access = await import("../src/lib/onboarding-access.ts");
const waitlist = await import("../src/lib/waitlist.ts");
const company = await import("../src/lib/company-onboarding.ts");

// --- Access gate -----------------------------------------------------------

test("access: fresh install with no sign-in account may run setup", () => {
  assert.equal(
    access.decideOnboardingAccess({ completed: false, sessionRole: null, authUsersExist: false }),
    "allow"
  );
  // Service role key not set yet: an unfinished setup stays open so
  // a fresh local install is never locked out of its first run.
  assert.equal(
    access.decideOnboardingAccess({ completed: false, sessionRole: null, authUsersExist: null }),
    "allow"
  );
});

test("access: once a sign-in account exists, signed-out setup needs sign-in", () => {
  assert.equal(
    access.decideOnboardingAccess({ completed: false, sessionRole: null, authUsersExist: true }),
    "sign-in"
  );
});

test("access: completed setup always needs sign-in when signed out", () => {
  for (const authUsersExist of [false, true, null]) {
    assert.equal(
      access.decideOnboardingAccess({ completed: true, sessionRole: null, authUsersExist }),
      "sign-in"
    );
  }
});

test("access: signed-in Admin resumes, other roles are refused", () => {
  for (const completed of [false, true]) {
    assert.equal(
      access.decideOnboardingAccess({ completed, sessionRole: "Admin", authUsersExist: true }),
      "allow"
    );
    assert.equal(
      access.decideOnboardingAccess({ completed, sessionRole: "Staff", authUsersExist: true }),
      "forbidden"
    );
  }
});

test("access: the onboarding API and page both check the gate", () => {
  const route = read("src/app/api/onboarding/route.ts");
  assert.ok(route.includes("decideOnboardingAccess"), "API route does not check access");
  assert.ok(route.includes("checkAccess(request)"), "API route does not gate GET and POST");
  const page = read("src/app/onboarding/page.tsx");
  assert.ok(page.includes("decideOnboardingAccess"), "onboarding page does not check access");
  assert.ok(page.includes("Sign in to open company setup"), "no sign-in prompt on the page");
  assert.ok(page.includes("<StandaloneShell"), "prompt page lost the sidebar");
});

test("access: remove-demos and create-entity need a signed-in admin", () => {
  const route = read("src/app/api/onboarding/route.ts");
  assert.ok(
    route.includes('action === "remove-demos" || action === "create-entity"'),
    "Settings actions are not admin gated"
  );
});

// --- Draft saving ----------------------------------------------------------

test("draft: typed fields survive a skip, back, or finish later", () => {
  const current = company.defaultDraft();
  const patch = access.sanitizeDraftPatch(current, {
    businessName: "Harbor and Thyme",
    verticalId: "v12",
    location: "Fort Mill, SC",
    startChoice: "demo",
    removeDemos: false,
    modulesOff: ["hr"],
    mapPick: "template:starter-1",
    pendingTeamName: "Sam Rivera",
    pendingTeamEmail: "sam@example.com",
  });
  assert.equal(patch.businessName, "Harbor and Thyme");
  assert.equal(patch.startChoice, "demo");
  assert.equal(patch.removeDemos, false);
  assert.deepEqual(patch.modulesOff, ["hr"]);
  assert.equal(patch.mapPick, "template:starter-1");
  assert.equal(patch.pendingTeamName, "Sam Rivera");
});

test("draft: a save can never re-arm the one-time start or clear latched flags", () => {
  const current = {
    ...company.defaultDraft(),
    startApplied: true,
    startChoice: "clean",
    businessApplied: true,
    presetApplied: true,
    stripeSaved: true,
  };
  const patch = access.sanitizeDraftPatch(current, {
    startApplied: false,
    startChoice: "demo",
    businessApplied: false,
    presetApplied: false,
    stripeSaved: false,
    completed: false,
    evil: "x",
  });
  assert.equal(patch.startApplied, true);
  assert.equal(patch.businessApplied, true);
  assert.equal(patch.presetApplied, true);
  assert.equal(patch.stripeSaved, true);
  assert.equal(patch.startChoice, undefined, "applied start choice must stand");
  assert.equal("completed" in patch, false);
  assert.equal("evil" in patch, false);
});

test("draft: step is clamped to the nine wizard steps", () => {
  assert.equal(access.clampOnboardingStep(5, 1), 5);
  assert.equal(access.clampOnboardingStep(99, 3), 3);
  assert.equal(access.clampOnboardingStep(0, 3), 3);
  assert.equal(access.clampOnboardingStep("4", 2), 2);
  assert.equal(access.clampOnboardingStep(undefined, 9), 9);
});

test("wizard: skip, back, chips, and finish later all save typed fields", () => {
  const wizard = read("src/app/onboarding/Wizard.tsx");
  assert.ok(wizard.includes("function typedDraft()"), "no typed draft helper");
  assert.ok(wizard.includes('post("save-draft", { step: next, draft: typedDraft() })'));
  assert.ok(wizard.includes('post("defer", { step, draft: typedDraft() })'));
  assert.ok(!wizard.includes("setStep(") || wizard.includes("setStep(next)"), "back buttons must save");
  assert.ok(!/onClick=\{\(\) => setStep\(\d\)\}/.test(wizard), "a back button still skips saving");
  // Every step keeps a Skip control.
  const skips = wizard.match(/>Skip</g) || [];
  assert.ok(skips.length >= 8, `expected a Skip on each step, found ${skips.length}`);
});

test("finish: re-running finish changes nothing and starter workspace is ensured", () => {
  const route = read("src/app/api/onboarding/route.ts");
  assert.ok(route.includes("if (state.completed)"), "finish is not guarded after completion");
  assert.ok(
    route.includes('state.draft.startApplied && state.draft.startChoice === "demo"'),
    "finish must only remove demo data the start step loaded"
  );
  assert.ok(route.includes("ensureStarterWorkspace(db, WORKING_ENTITY)"), "no starter workspace on finish");
});

// --- Waitlist --------------------------------------------------------------

function fakeWaitlistDb() {
  const rows = new Map();
  return {
    rows,
    async exec() {},
    prepare(sql) {
      return {
        async run(id, email, source) {
          if (rows.has(email)) return { changes: 0 };
          rows.set(email, { id, email, source, created_at: "2026-12-13T00:00:00Z" });
          return { changes: 1 };
        },
        async all() {
          return [...rows.values()].sort((a, b) => a.email.localeCompare(b.email));
        },
      };
    },
  };
}

test("waitlist: join stores once, repeat join keeps one row", async () => {
  const db = fakeWaitlistDb();
  const first = await waitlist.addWaitlistSignup(db, "  Sam@Example.COM ");
  assert.deepEqual(first, { email: "sam@example.com", created: true });
  const again = await waitlist.addWaitlistSignup(db, "sam@example.com");
  assert.deepEqual(again, { email: "sam@example.com", created: false });
  const list = await waitlist.listWaitlistSignups(db);
  assert.equal(list.length, 1);
  assert.equal(list[0].email, "sam@example.com");
});

test("waitlist: invalid emails are refused with a plain message", async () => {
  const db = fakeWaitlistDb();
  for (const bad of ["", "nope", "a@b", "a b@c.com", null, 42]) {
    await assert.rejects(() => waitlist.addWaitlistSignup(db, bad), /valid email/);
  }
  assert.equal(db.rows.size, 0);
});

test("waitlist: form posts to the API and the list is admin only", () => {
  const form = read("src/components/WaitlistForm.tsx");
  assert.ok(form.includes('fetch("/api/waitlist"'), "form does not store the signup");
  assert.ok(!form.includes("not stored"), "form still tells visitors nothing was stored");
  const route = read("src/app/api/waitlist/route.ts");
  assert.ok(route.includes('session.role !== "Admin"'), "waitlist list is not admin gated");
  const middleware = read("src/middleware.ts");
  assert.ok(
    middleware.includes('path === "/api/waitlist" && method === "POST"'),
    "public join is not exempt in middleware"
  );
  const page = read("src/app/waitlist/page.tsx");
  assert.ok(page.includes("<StandaloneShell"), "waitlist admin page lost the sidebar");
  assert.ok(page.includes("Admins only"), "no role refusal on the waitlist page");
});

test("migration 0016 is idempotent and backs up with the install", () => {
  const sql = read("supabase/migrations/0016_waitlist_signups.sql");
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS waitlist_signups"));
  assert.ok(sql.includes("email TEXT NOT NULL UNIQUE"));
  const backup = read("src/lib/backup.ts");
  assert.ok(backup.includes("waitlist_signups:"), "waitlist table missing from backup");
});

test("sidebar: Company setup and Waitlist are signed-in entries", () => {
  const crm = read("src/app/erp/crm-app.js");
  assert.ok(crm.includes('onboarding: { label: "Company setup"'));
  assert.ok(crm.includes('waitlist: { label: "Waitlist"'));
  assert.ok(crm.includes('window.location.href = "/onboarding"'));
  assert.ok(crm.includes('window.location.href = "/waitlist"'));
});

// --- Copy rules on new-user surfaces ---------------------------------------

test("copy: no em dashes, process trees, business names on new-user surfaces", () => {
  const surfaces = [
    "src/app/page.tsx",
    "src/components/WaitlistForm.tsx",
    "src/app/onboarding/Wizard.tsx",
    "src/app/onboarding/page.tsx",
    "src/app/waitlist/page.tsx",
    "src/app/erp/AuthScreen.tsx",
  ];
  for (const file of surfaces) {
    const src = read(file);
    // User copy only: strip comment lines before checking.
    const copy = src
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    assert.ok(!copy.includes("\u2014"), `${file} has an em dash in copy`);
    assert.ok(!copy.includes("\u2013"), `${file} has an en dash in copy`);
    assert.ok(!/process map/i.test(copy), `${file} says process map in copy`);
  }
  const wizard = read("src/app/onboarding/Wizard.tsx");
  assert.ok(!wizard.includes("{data.workingEntity}"), "wizard shows an entity tag in copy");
  assert.ok(!wizard.includes("{demoEntity.tag}"), "wizard shows a demo entity tag in copy");
  const landing = read("src/app/page.tsx");
  assert.ok(!landing.includes("waitlist opens with the series"), "landing still says the waitlist is closed");
});

// --- Live Postgres ---------------------------------------------------------

const { findLivePostgres, setupMigratedScratchDb } = await import("./test-db.mjs");
const found = await findLivePostgres();
const live = found !== null;
if (!live) {
  console.log("onboarding-walk: no live Postgres reachable; live tests skipped.");
}
const liveTest = live ? test : test.skip;
let scratch = null;
let liveDb = null;
let closeDb = null;
if (live) {
  scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_waitlist", (m) =>
    console.log("onboarding-walk: " + m)
  );
  process.env.DATABASE_URL = scratch.url;
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
}
test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  await found.admin.query(`DROP DATABASE IF EXISTS "${scratch.dbName}"`);
  await found.admin.end();
});

liveTest("live: migration 0016 waitlist join, dedup, and list", async () => {
  const first = await waitlist.addWaitlistSignup(liveDb, "First@Example.com");
  assert.equal(first.created, true);
  const again = await waitlist.addWaitlistSignup(liveDb, "first@example.com");
  assert.equal(again.created, false);
  await waitlist.addWaitlistSignup(liveDb, "second@example.com");
  const list = await waitlist.listWaitlistSignups(liveDb);
  assert.deepEqual(list.map((s) => s.email), ["first@example.com", "second@example.com"]);
});

test("source: /erp redirects into setup only when the setup gate allows it", () => {
  const page = read("src/app/erp/page.tsx");
  assert.ok(page.includes("decideOnboardingAccess"), "erp page does not consult the setup gate");
  assert.ok(page.includes('if (access === "allow")'), "erp page redirects without the gate allowing it");
  const backup = read("src/lib/backup.ts");
  assert.ok(
    backup.includes('table === "waitlist_signups"'),
    "backup counts crash on a database that predates migration 0016"
  );
});
