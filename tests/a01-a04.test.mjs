// A priorities 01-04 (Dec 20, 2026): preview safety, Doctor and
// release gates, permission matrix, exact shell route matrix.
// Fixture and source evidence only: no live or demo data, no
// database, no provider account.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
// path.relative yields backslash separators on Windows; every
// comparison below (allowlist keys, route strings) uses forward
// slashes, so normalize before comparing.
const toPosix = (p) => p.split(path.sep).join("/");
const { previewMutationDecision } = await import("../src/lib/preview-policy.js");
const doctorGate = await import("../src/lib/doctor-gate.ts");
const releaseGate = await import("../src/lib/release-gate.ts");
const matrix = await import("../src/lib/permission-matrix.ts");
const inventory = await import("../src/lib/route-inventory.ts");

function walk(dir, suffix) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return walk(full, suffix);
    return e.name.endsWith(suffix) ? [full] : [];
  });
}

/* ---------------- 01 preview safety ---------------- */

test("01: handoff acceptance and every staff mutation are blocked in preview", () => {
  const blocked = [
    ["POST", "/api/business-roles", JSON.stringify({ action: "accept-transfer", transferId: "t1", sopAcknowledged: true })],
    ["POST", "/api/business-roles", JSON.stringify({ action: "apply-departure", userId: "u2" })],
    ["POST", "/api/business-roles", JSON.stringify({ action: "create-role", name: "Lead" })],
    ["POST", "/api/records/batch", "{}"],
    ["POST", "/api/uploads", "opaque-form-data"],
    ["POST", "/api/expenses", "{}"],
    ["POST", "/api/leave", "{}"],
    ["POST", "/api/reviews", "{}"],
    ["POST", "/api/stripe/checkout", "{}"],
    ["POST", "/api/stripe/sync", "{}"],
    ["POST", "/api/brand-kit", "{}"],
    ["POST", "/api/csv", "{}"],
    ["POST", "/api/data-repair", JSON.stringify({ preview: false, previewToken: "x" })],
    ["POST", "/api/data-repair", JSON.stringify({ restoreChangesetId: "c1" })],
    ["POST", "/api/website/publish", "{}"],
    ["POST", "/api/social/publish/r1", undefined],
    ["POST", "/api/process-runs", "{}"],
    ["POST", "/api/work-queue", JSON.stringify({ action: "set-home", home: "my-day" })],
    ["POST", "/api/automations/tick", undefined],
    ["POST", "/api/ai/chat", "{}"],
    ["DELETE", "/api/ai/skills/s1", undefined],
    ["PUT", "https://storage.example.invalid/signed", "bytes"],
    ["PATCH", "/api/website/media", "{}"],
    ["POST", "/api/backup/restore", "{}"],
    ["POST", "/api/accounting/reports", JSON.stringify({ action: "set-location-grants" })],
    ["POST", "/api/transcription?entity=Entity%201", "audio"],
  ];
  for (const [method, url, body] of blocked) {
    assert.equal(previewMutationDecision({ method, url, body }).blocked, true, `${method} ${url}`);
  }
});

test("01: read-only computations, identity, and public token surfaces still work", () => {
  const allowed = [
    ["GET", "/api/state", undefined],
    ["POST", "/api/business-roles", JSON.stringify({ action: "departure-preview", userId: "u2" })],
    ["POST", "/api/data-repair", JSON.stringify({ preview: true })],
    ["POST", "/api/data-repair", JSON.stringify({ listChangesets: true })],
    ["POST", "/api/data-repair", JSON.stringify({ restorePreview: "c1" })],
    ["POST", "/api/csv/preview", "{}"],
    ["POST", "/api/automations/preview", "{}"],
    ["POST", "/api/website/block-data", "{}"],
    ["POST", "/api/saved-searches", JSON.stringify({ action: "run-report", id: "r1" })],
    ["POST", "/api/auth/logout", "{}"],
    ["POST", "/api/auth/switch", "{}"],
    ["POST", "/api/entity/active", JSON.stringify({ entity: "Entity 2" })],
    ["POST", "/api/esign/sign", "{}"],
    ["POST", "/api/website/forms/f1/submit", "form"],
  ];
  for (const [method, url, body] of allowed) {
    assert.equal(previewMutationDecision({ method, url, body }).blocked, false, `${method} ${url}`);
  }
});

test("01: crm-app has no direct fetch outside previewFetch", () => {
  const crm = read("src/app/erp/crm-app.js");
  const raw = crm.match(/(?<![\w.])fetch\(/g) || [];
  assert.equal(raw.length, 1, "only previewFetch itself may call fetch");
  assert.ok(crm.includes("function previewFetch(url, init)"));
  assert.ok(crm.includes('from "../../lib/preview-policy.js"'));
  // Handoff: disabled in preview, checked at click, in the SOP
  // callback, and at the businessRolesPost boundary.
  assert.ok(crm.includes('data-accept-handoff="\' + i + \'"\' + (isPreviewing() ? " disabled" : "")'));
  assert.ok(crm.includes("function staleHandoffDialog()"));
  assert.ok(crm.includes('body.action !== "departure-preview"'));
  assert.ok(crm.includes("closeModal(); /* A01: dialogs belong to the business they opened in */"));
});

test("01: preview-guard resolves to the TS wrapper; no JS/TS basename collision", async () => {
  // Regression: preview-guard.js beside preview-guard.ts made the
  // extensionless "@/lib/preview-guard" import resolve to the JS
  // classifier, which has no guardedFetch, so staff pages got
  // undefined at runtime behind a build warning. The classifier is
  // preview-policy.js; only the TS wrapper owns the preview-guard
  // basename.
  assert.ok(fs.existsSync(path.join(root, "src/lib/preview-policy.js")));
  assert.ok(fs.existsSync(path.join(root, "src/lib/preview-guard.ts")));
  assert.ok(!fs.existsSync(path.join(root, "src/lib/preview-guard.js")), "preview-guard.js must not shadow preview-guard.ts");
  const wrapper = read("src/lib/preview-guard.ts");
  assert.ok(wrapper.includes('from "./preview-policy.js"'));
  const guard = await import("../src/lib/preview-guard.ts");
  assert.equal(typeof guard.guardedFetch, "function", "guardedFetch must resolve from preview-guard");
  assert.equal(typeof guard.previewMutationDecision, "function");
  // No src/lib basename may exist as both plain JS and TS: an
  // extensionless import of such a name is ambiguous.
  const byBase = new Map();
  for (const name of fs.readdirSync(path.join(root, "src/lib"))) {
    const m = /^(.*)\.(js|mjs|ts|tsx)$/.exec(name);
    if (!m) continue;
    const kinds = byBase.get(m[1]) ?? new Set();
    kinds.add(m[2] === "ts" || m[2] === "tsx" ? "ts" : "js");
    byBase.set(m[1], kinds);
  }
  for (const [base, kinds] of byBase) {
    assert.equal(kinds.size, 1, `src/lib/${base} exists as both JS and TS`);
  }
  // Windows path normalization used by the allowlist/route checks.
  assert.equal(toPosix(["src", "app", "erp", "CrmApp.tsx"].join(path.sep)), "src/app/erp/CrmApp.tsx");
});

test("01: staff tsx surfaces route through guardedFetch; raw fetch is allowlisted", () => {
  const allowlist = new Map([
    ["src/app/erp/CrmApp.tsx", "GET state/maps boot"],
    ["src/components/StandaloneShell.tsx", "GET state/maps boot"],
    ["src/app/erp/auth.ts", "identity endpoints"],
    ["src/app/invite/[token]/page.tsx", "public invite token"],
    ["src/app/sign/[token]/page.tsx", "public signing token"],
    ["src/app/portal/page.tsx", "public portal token GET"],
    ["src/app/proposals/[id]/page.tsx", "shared proposal surface"],
    ["src/components/WaitlistForm.tsx", "public waitlist"],
    ["src/components/website/block-components.tsx", "public form/newsletter"],
    ["src/components/website/QueryListing.tsx", "public query GET"],
    ["src/components/website/puck-config.tsx", "media list GET"],
  ]);
  for (const dir of ["src/app", "src/components"]) {
    for (const file of walk(path.join(root, dir), ".tsx")) {
      const rel = toPosix(path.relative(root, file));
      const src = fs.readFileSync(file, "utf8");
      const raw = src.match(/(?<![\w.])fetch\(/g) || [];
      if (raw.length) assert.ok(allowlist.has(rel), `${rel} has ${raw.length} raw fetch call(s)`);
    }
  }
});

/* ---------------- 02 Doctor and release gates ---------------- */

test("02: doctor gate binds named hash and a fresh recorded backup", () => {
  const { doctorPreviewHash, evaluateDoctorBackupGate, doctorApplyRefusal } = doctorGate;
  assert.equal(doctorPreviewHash("abcdef0123456789"), "doctor-abcdef012345");
  const fresh = evaluateDoctorBackupGate({ name: "actus-backup.json", when: "2026-12-19" }, "2026-12-20");
  assert.equal(fresh.satisfied, true);
  for (const latest of [
    null,
    { name: "old.json", when: "2026-12-01" },
    { name: "future.json", when: "2027-01-01" },
    { name: "bad.json", when: "not-a-date" },
  ]) {
    assert.equal(evaluateDoctorBackupGate(latest, "2026-12-20").satisfied, false, JSON.stringify(latest));
  }
  const token = "abcdef0123456789";
  assert.equal(
    doctorApplyRefusal({ previewToken: token, previewHash: doctorPreviewHash(token), backupConfirmed: true, gate: fresh }),
    null
  );
  assert.match(doctorApplyRefusal({ previewToken: token, previewHash: "doctor-stale", backupConfirmed: true, gate: fresh }), /hash/);
  assert.match(doctorApplyRefusal({ previewToken: token, previewHash: doctorPreviewHash(token), backupConfirmed: false, gate: fresh }), /backup/);
  const route = read("src/app/api/data-repair/route.ts");
  assert.ok(route.includes("doctorApplyRefusal") && route.includes("backupGate") && route.includes("previewHash"));
  const health = read("src/app/health/page.tsx");
  assert.ok(health.includes("previewHash: repair.previewHash") && health.includes("backupConfirmed: true"));
});

test("02: release gate refuses private seed, stale version, drift, and open review", () => {
  assert.equal(releaseGate.evaluateArchiveInventory(["src/app/page.tsx", "seed-data/seed.json"]).ok, true);
  assert.equal(releaseGate.evaluateArchiveInventory(["seed-data-private/businesses.json"]).ok, false);
  assert.equal(releaseGate.evaluateArchiveInventory([".env.local"]).ok, false);
  assert.equal(releaseGate.evaluateVersionBinding({ expectedSha: "fe129e1" + "a".repeat(33), versionCommit: "fe129e1" }).ok, true);
  assert.equal(releaseGate.evaluateVersionBinding({ expectedSha: "fe129e1" + "a".repeat(33), versionCommit: "21f1444" }).ok, false);
  assert.equal(releaseGate.evaluateVersionBinding({ expectedSha: null, versionCommit: "fe129e1" }).ok, false);

  const snapshot = {
    projectIds: ["p1", "p2", "p3", "p4", "p5", "p6"],
    taskIds: Array.from({ length: 50 }, (_, i) => "t" + (i + 1)),
    customColumnKeys: ["projects:tasks|assignee"],
    customValueDigest: "a".repeat(64),
    viewKeys: ["projects:tasks|board"],
    draftBlockDigest: "b".repeat(64),
    anchors: {
      trialDebitCents: 24113850,
      trialCreditCents: 24113850,
      decemberNetCents: 7319900,
      balanceSheetCents: 13348900,
    },
  };
  assert.equal(releaseGate.evaluateFixtureGate(snapshot, structuredClone(snapshot)).ok, true);
  for (const key of ["customValueDigest", "draftBlockDigest", "projectIds", "viewKeys", "customColumnKeys"]) {
    const incomplete = structuredClone(snapshot);
    delete incomplete[key];
    assert.equal(releaseGate.evaluateFixtureGate(incomplete, incomplete).ok, false);
  }
  const sha = "a".repeat(40);
  for (const count of ["", "0", false, null, undefined, 1]) {
    assert.equal(releaseGate.evaluateReviewState({headSha:sha, reviewedSha:sha, terminal:true, unresolvedFindings:count}).ok, false);
  }
  assert.equal(releaseGate.evaluateReviewState({headSha:sha, reviewedSha:sha.slice(0,7), terminal:true, unresolvedFindings:0}).ok, false);
  const drifted = structuredClone(snapshot);
  drifted.taskIds[0] = "t-other";
  assert.equal(releaseGate.evaluateFixtureGate(snapshot, drifted).ok, false);
  const moved = structuredClone(snapshot);
  moved.anchors.decemberNetCents += 1;
  assert.equal(releaseGate.evaluateFixtureGate(snapshot, moved).ok, false);

  assert.equal(
    releaseGate.evaluateReviewState({ headSha: "fe129e1" + "a".repeat(33), reviewedSha: "fe129e1" + "a".repeat(33), terminal: true, unresolvedFindings: 0 }).ok,
    true
  );
  assert.equal(
    releaseGate.evaluateReviewState({ headSha: "fe129e1" + "a".repeat(33), reviewedSha: "fe129e1" + "a".repeat(33), terminal: true, unresolvedFindings: 1 }).ok,
    false
  );
  assert.ok(fs.existsSync(path.join(root, "scripts/release-gate.mjs")));
  const gateScript = read("scripts/release-gate.mjs");
  // The release SHA stays authoritative over review evidence, and
  // the generated version binding is read after --full commands.
  assert.ok(gateScript.includes("evaluateReviewState({ ...review, headSha: sha })"));
  assert.ok(
    gateScript.indexOf("evaluateVersionBinding") > gateScript.indexOf('["test", ["test"]]'),
    "version binding must be evaluated after the full build steps"
  );
  assert.ok(read("package.json").includes("--skipLibCheck false"), "typecheck must run full library checks");
  // Windows: npm is a .cmd shim spawnSync cannot launch, so the gate
  // runs npm-cli.js through this Node binary and reports spawn errors.
  assert.ok(gateScript.includes("npm-cli.js") && gateScript.includes("process.execPath"), "release gate must spawn npm via its resolved CLI path");
  assert.ok(!gateScript.includes('spawnSync("npm"'), "release gate must not spawn the npm shim directly");
  assert.ok(gateScript.includes("run.error"), "release gate must report spawn errors, not a bare exited null");
  // CI must run the strict typecheck script (skipLibCheck false), not
  // bare tsc against tsconfig's skipLibCheck: true, and must fail the
  // build on missing-export warnings Next only warns about.
  // Enforced inside npm test / npm run build, which CI already runs,
  // because workflow files cannot be edited through the API.
  const runner = read("scripts/run-tests.mjs");
  assert.ok(runner.includes('"--skipLibCheck", "false"'), "npm test must run strict typecheck");
  const buildScript = read("scripts/build.mjs");
  assert.ok(buildScript.includes("Attempted import error") && buildScript.includes("is not exported from"), "build must fail on missing-export warnings");
  assert.ok(read("package.json").includes("node scripts/build.mjs"), "npm run build must use the guarded build");
});

/* ---------------- 03 permission matrix ---------------- */

test("03: matrix decides every role across list, write, export, admin, background", () => {
  const decide = (role, action, resource, extra = {}) =>
    matrix.decidePermission({ role, action, resource, entityAllowed: true, ...extra }).allowed;
  for (const role of ["Admin", "Owner"]) {
    assert.equal(decide(role, "delete", "accounting"), true, role);
    assert.equal(decide(role, "admin", "backup"), true, role);
  }
  assert.equal(decide("Manager", "delete", "records"), true);
  assert.equal(decide("Manager", "export", "reports"), true);
  assert.equal(decide("Manager", "admin", "backup"), false);
  assert.equal(decide("Staff", "create", "records"), true);
  assert.equal(decide("Staff", "update", "attachments"), true);
  assert.equal(decide("Staff", "update", "widget-bridge"), true);
  assert.equal(decide("Staff", "delete", "records"), false);
  assert.equal(decide("Staff", "update", "accounting"), false);
  assert.equal(decide("Finance", "update", "accounting"), true);
  assert.equal(decide("Staff", "export", "reports"), false);
  for (const role of ["Viewer", "Contractor"]) {
    assert.equal(decide(role, "list", "records"), true, role);
    assert.equal(decide(role, "detail", "search"), true, role);
    assert.equal(decide(role, "create", "records"), false, role);
    assert.equal(decide(role, "export", "records"), false, role);
    assert.equal(decide(role, "list", "ai"), false, role);
    assert.equal(decide(role, "list", "mcp"), false, role);
  }
  assert.equal(decide("", "list", "records"), false);
  assert.equal(decide("Admin", "background", "scheduled"), false);
  assert.equal(decide("System", "background", "scheduled"), true);
  // Business, location, and column narrowing deny even an Admin
  // matrix cell when the server-resolved scope says no.
  assert.equal(decide("Admin", "list", "records", { entityAllowed: false }), false);
  assert.equal(decide("Manager", "list", "reports", { locationAllowed: false }), false);
  assert.equal(decide("Staff", "update", "records", { columnAllowed: false }), false);
});

test("03: decision log is redacted", () => {
  const input = { role: "Viewer", action: "export", resource: "reports", entityAllowed: true };
  const log = matrix.permissionDecisionLog(input, matrix.decidePermission(input), "2026-12-20T00:00:00Z");
  assert.deepEqual(Object.keys(log).sort(), ["action", "allowed", "at", "entityAllowed", "reason", "resource", "role"]);
});

test("03: every API route classifies; mutating session routes carry an auth marker or named exception", () => {
  const markers = [
    "getSessionUser", "requireBusinessSession", "requirePermission",
    "requireWebsiteAdminAuth", "requireWebsiteAuth", "requireWebsiteEditor",
    "resolveActingUser", "esignCaller", "getSessionUserFromHeaders",
  ];
  // Middleware-session-only handlers with direct-handler fixture
  // tests or public-checkout semantics. Each is a named gap for the
  // next slice, not an unclassified route.
  const exceptions = new Set([
    "/api/bank-feed/accept", "/api/bank-feed/dismiss-match", "/api/bank-feed/import",
    "/api/bank-feed/match", "/api/bank-feed/rules",
    "/api/columns/hidden", "/api/columns/order",
    "/api/databases", "/api/databases/delete",
    "/api/expenses", "/api/leave", "/api/rows/reorder",
    "/api/website/post-sections", "/api/website/store",
  ]);
  const routeFiles = walk(path.join(root, "src/app/api"), "route.ts");
  assert.ok(routeFiles.length > 150, "route inventory should cover the whole API");
  for (const file of routeFiles) {
    const rel = path.relative(path.join(root, "src/app"), path.dirname(file));
    const route = "/" + toPosix(rel);
    const policy = matrix.classifyApiRoute(route);
    assert.ok(policy.surface && policy.resource && policy.purpose, route);
    const src = fs.readFileSync(file, "utf8");
    const methods = [...src.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)/g)].map((m) => m[1]);
    const mutating = methods.some((m) => m !== "GET");
    if (mutating && policy.surface === "session" && !exceptions.has(route)) {
      assert.ok(markers.some((m) => src.includes(m)), `${route} mutates with no handler auth marker`);
    }
  }
  // Guarded gap routes from this slice.
  for (const f of [
    "src/app/api/accounting/reverse/route.ts",
    "src/app/api/ai/skills/[id]/route.ts",
    "src/app/api/plaid/sync/route.ts",
    "src/app/api/automations/run/route.ts",
  ]) {
    const src = read(f);
    assert.ok(src.includes("decidePermission") || src.includes("requirePermission"), f);
  }
});

/* ---------------- 04 shell route matrix ---------------- */

test("04: shell matrix covers every staff route at four widths and seven states", () => {
  const cells = inventory.shellRouteMatrix();
  const staff = inventory.CLASSIFIED_ROUTES.filter((r) => r.surface === "staff");
  assert.equal(cells.length, staff.length * inventory.SHELL_VIEWPORTS.length * inventory.SHELL_STATES.length);
  assert.deepEqual([...inventory.SHELL_VIEWPORTS], [390, 768, 1024, 1440]);
  for (const cell of cells) {
    assert.ok(cell.shellKey, cell.route);
    assert.ok(cell.checks.includes("one-search"));
    assert.ok(cell.checks.includes("no-crm-your-3"));
    assert.ok(cell.checks.includes("entity-rail"));
  }
});

test("04: every page renders its classified shell; no CRM Your 3", () => {
  const pages = walk(path.join(root, "src/app"), "page.tsx").map((file) => {
    const rel = path.relative(path.join(root, "src/app"), path.dirname(file));
    return {
      route: rel === "." ? "/" : "/" + toPosix(rel),
      source: fs.readFileSync(file, "utf8"),
    };
  });
  assert.deepEqual(inventory.shellMatrixProblems(pages), []);
  const crm = read("src/app/erp/crm-app.js");
  assert.ok(!crm.includes("Your 3"), "CRM Your 3 must not return");
  const shell = read("src/app/erp/ErpShell.tsx");
  for (const id of ["entitySwitcher", "moduleNav", "subSidebar", "pageInner", "topSearch", "previewBanner"]) {
    assert.ok(shell.includes(`id="${id}"`), `ErpShell missing ${id}`);
  }
  assert.equal((shell.match(/id="topSearch"/g) || []).length, 1, "exactly one search");
});
