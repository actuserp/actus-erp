// A-plan priorities 18-31 plus hosted code guards 11-17/32
// (Dec 20, 2026). Fixture data only, no paid plans, no provider
// calls, no live or demo data. Each test names its priority.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const H = await import("../src/lib/hosted-lab.ts");
const drive = await import("../src/lib/drive.ts");
const selfHost = await import("../src/lib/self-hosted-rehearsal.ts");
const onboarding = await import("../src/lib/company-onboarding.ts");
const tabs = await import("../src/lib/workspace-tabs.ts");
const widget = await import("../src/lib/widget-contract.ts");
const ai = await import("../src/lib/ai-actions.ts");
const seo = await import("../src/lib/website/seo.ts");
const visitor = await import("../src/lib/website/visitor-action.ts");
const workQueue = await import("../src/lib/work-queue.ts");
const purchasing = await import("../src/lib/purchasing-ledger.ts");
const bank = await import("../src/lib/bank-feed.ts");
const payroll = await import("../src/lib/payroll-batch.ts");
const esign = await import("../src/lib/esign.ts");
const outbox = await import("../src/lib/event-outbox.ts");
const catalog = await import("../src/lib/capability-catalog.ts");

const sha = (s) => createHash("sha256").update(s).digest("hex");

// ---- Hosted 11-17, 32 -------------------------------------------------

test("13 support grant: exact expiry, future start, malformed date, 30 minute cap deny", () => {
  const grant = H.createSupportGrant({
    installationId: "inst-north", approver: "owner", supportIdentity: "support-a",
    reason: "case", caseId: "c1", resources: ["health"], actions: ["read"],
    approvedAt: "2026-12-20T10:00:00Z", minutes: 120,
  });
  assert.equal(grant.expiresAt, "2026-12-20T10:30:00.000Z");
  const req = { installationId: "inst-north", resource: "health", action: "read", supportIdentity: "support-a" };
  assert.equal(H.checkSupportAccess(grant, { ...req, at: "2026-12-20T10:00:00Z" }).allowed, true);
  assert.equal(H.checkSupportAccess(grant, { ...req, at: "2026-12-20T10:30:00Z" }).allowed, false);
  assert.equal(H.checkSupportAccess(grant, { ...req, at: "2026-12-20T09:59:00Z" }).allowed, false);
  assert.equal(H.checkSupportAccess(grant, { ...req, at: "not-a-date" }).allowed, false);
  assert.equal(H.checkSupportAccess({ ...grant, expiresAt: "garbage" }, { ...req, at: "2026-12-20T10:05:00Z" }).allowed, false);
  assert.equal(H.checkSupportAccess({ ...grant, revokedAt: "2026-12-20T10:05:00Z" }, { ...req, at: "2026-12-20T10:06:00Z" }).allowed, false);
  assert.equal(H.checkSupportAccess(grant, { ...req, at: "2026-12-20T10:05:00Z", resource: "export" }).allowed, false);
});

test("13 support log fail-closed: throwing or refusing sink denies a valid grant", async () => {
  const grant = H.createSupportGrant({
    installationId: "inst-north", approver: "owner", supportIdentity: "support-a",
    reason: "case", caseId: "c1", resources: ["health"], actions: ["read"],
    approvedAt: "2026-12-20T10:00:00Z",
  });
  const req = { installationId: "inst-north", resource: "health", action: "read", at: "2026-12-20T10:05:00Z", supportIdentity: "support-a" };
  const receipts = [];
  const ok = await H.authorizeSupportAccess(grant, req, async (r) => { receipts.push(r); return true; });
  assert.equal(ok.allowed, true);
  assert.equal(receipts.length, 1);
  assert.doesNotMatch(JSON.stringify(receipts[0]), /inst-north|support-a|case/);
  const refused = await H.authorizeSupportAccess(grant, req, async () => false);
  assert.equal(refused.allowed, false);
  const thrown = await H.authorizeSupportAccess(grant, req, async () => { throw new Error("sink down"); });
  assert.equal(thrown.allowed, false);
  assert.match(thrown.reason, /log unavailable/);
});

test("11 installation bindings: shared provider ref, domain, or credential conflicts", () => {
  const north = { id: "inst-north", providerRefs: { database: "db-1", storage: "st-1" }, domain: "north.example", credentialFingerprints: ["fp-a"] };
  const south = { id: "inst-south", providerRefs: { database: "db-2", storage: "st-2" }, domain: "south.example", credentialFingerprints: ["fp-b"] };
  assert.equal(H.validateInstallationBindings([north, south]).ok, true);
  assert.equal(H.validateInstallationBindings([{id:"n",providerRefs:{}},{id:"s",providerRefs:{}}]).ok,false);
  const shared = H.validateInstallationBindings([north, { ...south, providerRefs: { database: "db-1" } }]);
  assert.equal(shared.ok, false);
  assert.equal(shared.conflicts[0].kind, "provider:database");
  assert.doesNotMatch(JSON.stringify(shared), /db-1/);
  assert.equal(H.validateInstallationBindings([north, { ...south, domain: "NORTH.example" }]).ok, false);
  assert.equal(H.validateInstallationBindings([north, { ...south, credentialFingerprints: ["fp-a"] }]).ok, false);
});

test("12 backup manifest digest binds names, sizes, and object digests", () => {
  const objects = [
    { name: "db.dump", size: 10, sha256: sha("db") },
    { name: "files/a.txt", size: 3, sha256: sha("abc") },
  ];
  const digest = H.backupManifestDigest(objects);
  assert.equal(H.verifyBackupManifest([...objects].reverse(), digest).ok, true);
  assert.equal(H.verifyBackupManifest([{ ...objects[0], size: 11 }, objects[1]], digest).ok, false);
  assert.equal(H.verifyBackupManifest([objects[0]], digest).ok, false);
  assert.equal(H.verifyBackupManifest([], H.backupManifestDigest([])).ok, false);
});

test("14 hosted alerts fire over threshold with no customer content", () => {
  const r = H.evaluateHostedAlerts({
    installationId: "inst-north", at: "2026-12-20T10:00:00Z",
    metrics: { backupAgeHours: 30, outboxAgeMinutes: 5, errorRatePct: 9, failedLogins: 3 },
  });
  assert.deepEqual(r.alerts.map((a) => a.metric).sort(), ["backupAgeHours", "errorRatePct"]);
  assert.doesNotMatch(JSON.stringify(r), /inst-north/);
  assert.equal(H.evaluateHostedAlerts({ installationId: "x", at: "t", metrics: { backupAgeHours: 2 } }).healthy, false);
  const at = "2026-12-21T10:00:00Z";
  const sample = { installationId:"n", at, now:at, metrics:{backupAgeHours:1, outboxAgeMinutes:0, errorRatePct:0, failedLogins:0, storageFailures:0, billingLagHours:0} };
  assert.equal(H.evaluateHostedAlerts(sample).healthy,true);
  for (const metrics of [{}, {...sample.metrics,backupAgeHours:null}]) {
    assert.equal(H.evaluateHostedAlerts({...sample,metrics}).status, "unknown");
  }
  assert.equal(H.evaluateHostedAlerts({...sample,now:"2026-12-21T10:06:00Z"}).status,"unknown");
});

test("15 rollout: failed canary, destructive migration, missing restore point block", () => {
  const base = { currentDigest: "aaa", candidateDigest: "bbb", canarySmokeOk: true, restorePointVerified: true, destructiveMigration: false, rollbackWindowOpen: true };
  assert.equal(H.releaseRolloutDecision(base).promote, true);
  const failed = H.releaseRolloutDecision({ ...base, canarySmokeOk: false });
  assert.equal(failed.promote, false);
  assert.equal(failed.activeDigest, "aaa");
  assert.equal(failed.queuedWorkPreserved, true);
  assert.equal(H.releaseRolloutDecision({ ...base, destructiveMigration: true }).promote, false);
  assert.equal(H.releaseRolloutDecision({ ...base, destructiveMigration: true, rollbackWindowOpen: false }).promote, true);
  assert.equal(H.releaseRolloutDecision({ ...base, restorePointVerified: false }).promote, false);
});

test("16/17 entitlement states keep export open; referral reversal caps at accrual", () => {
  assert.equal(H.entitlementForBillingState("active").privilegedAllowed, true);
  const grace = H.entitlementForBillingState("past_due_grace");
  assert.deepEqual([grace.privilegedAllowed, grace.readOnly, grace.exportAllowed, grace.dataDeleted], [false, true, true, false]);
  assert.equal(H.entitlementForBillingState("canceled_export_open").exportAllowed, true);
  // $500 paid at 20 percent accrues $100; a full refund reverses $100.
  const accrual = H.referralAccrual({ subscriptionId: "s1", invoiceId: "i1", invoiceLine: "l1", paidCents: 50000, termsVersion: "v1" });
  assert.equal(accrual.accruedCents, 10000);
  assert.equal(H.referralReversalCents({ accruedCents: accrual.accruedCents, paidCents: 50000, refundedCents: 50000 }).reversedCents, 10000);
  assert.equal(H.referralReversalCents({ accruedCents: 10000, paidCents: 50000, refundedCents: 25000 }).reversedCents, 5000);
  assert.equal(H.referralReversalCents({ accruedCents: 10000, paidCents: 50000, refundedCents: 999999 }).reversedCents, 10000);
});

test("17 metering dedupe is scoped per installation, alerts fire once", () => {
  const ev = (inst, key, qty) => ({ installationId: inst, metric: "storage-gb", quantity: qty, unit: "gb", period: "2026-12", source: "lab", eventKey: key });
  const r = H.aggregateUsage([ev("north", "e1", 80), ev("north", "e1", 80), ev("south", "e1", 80)], { "storage-gb": 100 });
  assert.equal(r.totals["north:storage-gb:2026-12"], 80);
  assert.equal(r.totals["south:storage-gb:2026-12"], 80);
  assert.equal(r.alerts.filter((a) => a.includes("70%")).length, 2);
  assert.equal(r.seatsOrLocationsMetered, false);
});

test("32 pilot evidence: tampered, stale, mismatched, or missing receipt blocks", () => {
  const mk = (kind, over = {}) => {
    const r = {
      kind, releaseDigest: "rel-1", installationPair: "north+south", operator: "op-2",
      artifactHash: sha(kind), at: "2026-12-19T10:00:00Z", ...over,
    };
    return { ...r, digest: H.pilotEvidenceDigest(r) };
  };
  const receipts = H.PILOT_EVIDENCE_KINDS.map((k) => mk(k));
  const input = {
    receipts, releaseDigest: "rel-1", installationPair: "north+south",
    now: "2026-12-20T10:00:00Z", perInstallationCents: 4200,
    ownerApproved: true, costsRecorded: true, privacyReviewed: true, termsReviewed: true,
  };
  const ready = H.pilotEvidenceDecision(input);
  assert.equal(ready.ready, true);
  assert.equal(ready.invitingPayingCustomers, false);
  assert.match(ready.evidenceDigest, /^[0-9a-f]{64}$/);
  assert.equal(H.pilotEvidenceDecision({ ...input, receipts: receipts.slice(1) }).ready, false);
  const tampered = receipts.map((r) => r.kind === "recovery" ? { ...r, artifactHash: sha("other") } : r);
  assert.equal(H.pilotEvidenceDecision({ ...input, receipts: tampered }).ready, false);
  const stale = receipts.map((r) => mk(r.kind, { at: "2026-10-01T10:00:00Z" }));
  assert.equal(H.pilotEvidenceDecision({ ...input, receipts: stale }).ready, false);
  assert.equal(H.pilotEvidenceDecision({ ...input, releaseDigest: "rel-2" }).ready, false);
  assert.equal(H.pilotEvidenceDecision({ ...input, ownerApproved: false }).ready, false);
  assert.equal(H.pilotEvidenceDecision({ ...input, perInstallationCents: null }).ready, false);
  // One installation, or the same one twice, is not a
  // two-installation rehearsal even with well-formed receipts.
  for (const pair of ["north", "north+north", "north+", ""]) {
    const solo = H.PILOT_EVIDENCE_KINDS.map((k) => mk(k, { installationPair: pair }));
    const d = H.pilotEvidenceDecision({ ...input, receipts: solo, installationPair: pair });
    assert.equal(d.ready, false, pair);
    assert.ok(d.blockers.some((b) => /two distinct installations/.test(b)), pair);
  }
  // Isolation and recovery pointing at one artifact is one
  // rehearsal claimed twice, not two rehearsals.
  const sharedArtifact = receipts.map((r) =>
    r.kind === "recovery" ? mk("recovery", { artifactHash: sha("isolation") }) : r);
  const shared = H.pilotEvidenceDecision({ ...input, receipts: sharedArtifact });
  assert.equal(shared.ready, false);
  assert.ok(shared.blockers.some((b) => /separate artifacts/.test(b)));
});

// ---- 18 Drive ----------------------------------------------------------

test("18 drive digest, quota, share revoke/expiry, orphan reconciliation", () => {
  const bytes = new TextEncoder().encode("version one bytes");
  const digest = drive.driveDigest(bytes);
  assert.equal(drive.verifyDriveVersion({ bytes, expectedDigest: digest, expectedSize: bytes.byteLength }).ok, true);
  assert.equal(drive.verifyDriveVersion({ bytes: new TextEncoder().encode("tampered"), expectedDigest: digest }).ok, false);
  assert.equal(drive.driveQuotaCheck({ usedBytes: 900, incomingBytes: 100, quotaBytes: 1000 }).ok, true);
  assert.equal(drive.driveQuotaCheck({ usedBytes: 950, incomingBytes: 100, quotaBytes: 1000 }).ok, false);
  assert.equal(drive.driveQuotaCheck({ usedBytes: 0, incomingBytes: drive.DRIVE_MAX_FILE_BYTES + 1 }).ok, false);
  const share = { revokedAt: "", expiresAt: "2026-12-21T00:00:00Z" };
  const file = { trashedAt: "", entityId: "Entity 1" };
  assert.equal(drive.driveShareAccess({ share, file, now: "2026-12-20T00:00:00Z" }).allowed, true);
  assert.equal(drive.driveShareAccess({ share, file, now: "2026-12-21T00:00:00Z" }).allowed, false);
  assert.equal(drive.driveShareAccess({ share: { ...share, revokedAt: "2026-12-20T01:00:00Z" }, file, now: "2026-12-20T02:00:00Z" }).allowed, false);
  assert.equal(drive.driveShareAccess({ share, file: { ...file, trashedAt: "2026-12-20T01:00:00Z" }, now: "2026-12-20T02:00:00Z" }).allowed, false);
  assert.equal(drive.driveShareAccess({ share, file, now: "2026-12-20T02:00:00Z", memberEntityIds: ["Entity 2"] }).allowed, false);
  const rec = drive.reconcileDriveObjects({ versionStorageNames: ["a", "b"], storageObjectNames: ["a", "c"] });
  assert.deepEqual([rec.ok, rec.orphans, rec.missing], [false, ["c"], ["b"]]);
  assert.equal(drive.reconcileDriveObjects({ versionStorageNames: ["a"], storageObjectNames: ["a"] }).ok, true);
});

// ---- 19/20 self-host and onboarding ------------------------------------

test("19 release package rejects private seed, env, deps; requires version file", () => {
  const good = [
    { path: "package.json", size: 10, sha256: sha("pkg") },
    { path: "package-lock.json", size: 20, sha256: sha("lock") },
    { path: "src/lib/version.json", size: 5, sha256: sha("ver") },
    { path: ".env.example", size: 5, sha256: sha("env") },
  ];
  const ok = selfHost.verifyReleasePackage(good);
  assert.equal(ok.ok, true);
  assert.equal(ok.privateSeedPaths, 0);
  const bad = selfHost.verifyReleasePackage([...good, { path: "seed-data-private/x.json", size: 1, sha256: sha("x") }]);
  assert.equal(bad.ok, false);
  assert.equal(bad.privateSeedPaths, 1);
  assert.equal(selfHost.verifyReleasePackage([...good, { path: ".env.local", size: 1, sha256: sha("x") }]).ok, false);
  assert.equal(selfHost.verifyReleasePackage(good.slice(1)).ok, false);
  const first = selfHost.firstInstallDecision({ sampleDataOptIn: false, ownerCreated: false });
  assert.deepEqual([first.startsBlank, first.sampleDataLoaded, first.platformRequired], [true, false, false]);
});

test("20 owner activation checklist is resumable; invites are single-use and least-privilege", () => {
  const draft = { ...onboarding.defaultDraft(), businessName: "North Co", businessApplied: true, startApplied: true, startChoice: "clean" };
  const partial = onboarding.ownerActivationChecklist({ draft, ownerCreated: true });
  assert.equal(partial.activated, false);
  assert.equal(partial.nextStep, "currency");
  assert.equal(partial.resumable, true);
  const full = onboarding.ownerActivationChecklist({
    draft, ownerCreated: true, currencySet: true, chartReady: true, rolesReady: true, firstWorkflowDone: true,
  });
  assert.equal(full.activated, true);
  assert.equal(full.progressPct, 100);
  const invite = { email: "a@example.com", entity: "Entity 1", role: "Staff", expiresAt: "2026-12-21T00:00:00Z", acceptedAt: "" };
  const accept = { invite, acceptingEmail: "A@example.com", entity: "Entity 1", now: "2026-12-20T00:00:00Z" };
  assert.equal(onboarding.inviteAcceptanceDecision(accept).ok, true);
  assert.equal(onboarding.inviteAcceptanceDecision({ ...accept, now: "2026-12-21T00:00:00Z" }).ok, false);
  assert.equal(onboarding.inviteAcceptanceDecision({ ...accept, acceptingEmail: "b@example.com" }).ok, false);
  const replay = onboarding.inviteAcceptanceDecision({ ...accept, invite: { ...invite, acceptedAt: "2026-12-20T01:00:00Z" } });
  assert.deepEqual([replay.ok, replay.duplicate], [true, true]);
  assert.equal(onboarding.inviteAcceptanceDecision({ ...accept, invite: { ...invite, role: "Admin" } }).ok, false);
});

// ---- 21 tabs ------------------------------------------------------------

test("21 tab revision race loses cleanly, undo restores as new revision, personal wins locally", () => {
  assert.deepEqual(tabs.tabRevisionGuard({ expectedRevision: 3, currentRevision: 3 }), { ok: true, nextRevision: 4 });
  const race = tabs.tabRevisionGuard({ expectedRevision: 3, currentRevision: 4 });
  assert.equal(race.ok, false);
  assert.equal(race.currentRevision, 4);
  const history = [
    { tabId: "t1", revision: 1, label: "Returns", hidden: false, position: 1, parentId: "" },
    { tabId: "t1", revision: 2, label: "Returns v2", hidden: true, position: 1, parentId: "" },
  ];
  const undo = tabs.planTabUndo({ history, currentRevision: 3 });
  assert.equal(undo.ok, true);
  assert.equal(undo.restore.revision, 2);
  assert.equal(undo.nextRevision, 4);
  assert.equal(tabs.planTabUndo({ history: [], currentRevision: 1 }).ok, false);
  const vis = tabs.resolveTabVisibility({ businessHidden: false, personalHidden: true, businessLabel: "Returns", personalLabel: "My returns" });
  assert.deepEqual([vis.hidden, vis.label, vis.businessDefaultIntact], [true, "My returns", true]);
  assert.equal(tabs.tabCopyDecision({ sourceId: "t1", mode: "duplicate", trashed: false }).keepId, false);
  assert.equal(tabs.tabCopyDecision({ sourceId: "t1", mode: "restore", trashed: true }).keepId, true);
  assert.equal(tabs.tabCopyDecision({ sourceId: "t1", mode: "restore", trashed: false }).ok, false);
});

// ---- 22 widgets ----------------------------------------------------------

test("22 widget sandbox denies network and unsupported ops; writes are role and share gated; rollback keeps state", () => {
  const manifest = {
    manifestVersion: 2,
    slug: "delayed-receipts",
    permissions: ["supplier-invoices:read", "approval:request"],
    dataSources: [{ id: "receipts", kind: "supplier-invoices", operation: "aggregate", groupBy: "due" }],
    actions: [{ id: "ask", kind: "approval:request" }],
  };
  const policy = widget.widgetSandboxPolicy(manifest);
  assert.equal(policy.externalNetwork, false);
  assert.deepEqual(policy.bridgeMethods, ["approval:request"]);
  const bad = widget.widgetSandboxPolicy({ ...manifest, actions: [{ id: "x", kind: "shell:exec" }] });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.unsupported, ["shell:exec"]);
  const auth = { manifest, actionId: "ask", ownerEmail: "owner@example.com", actorEmail: "owner@example.com", shared: false };
  assert.equal(widget.authorizeWidgetAction({ ...auth, role: "Staff" }).allowed, true);
  assert.equal(widget.authorizeWidgetAction({ ...auth, role: "Viewer" }).allowed, false);
  assert.equal(widget.authorizeWidgetAction({ ...auth, role: "Contractor" }).allowed, false);
  assert.equal(widget.authorizeWidgetAction({ ...auth, role: "Staff", actorEmail: "other@example.com" }).allowed, false);
  assert.equal(widget.authorizeWidgetAction({ ...auth, role: "Staff", actorEmail: "other@example.com", shared: true }).allowed, true);
  assert.equal(widget.authorizeWidgetAction({ ...auth, role: "Admin", killed: true }).allowed, false);
  assert.equal(widget.authorizeWidgetAction({ ...auth, role: "Admin", actionId: "nope" }).allowed, false);
  const rollback = widget.planWidgetRollback({
    versions: [{ version: 1, digest: "d1" }, { version: 2, digest: "d2" }],
    currentVersion: 2, targetVersion: 1, stateKeys: ["threshold"],
  });
  assert.deepEqual([rollback.ok, rollback.toVersion, rollback.preservedStateKeys], [true, 1, ["threshold"]]);
});

// ---- 23 AI / MCP ----------------------------------------------------------

test("23 AI execution reauthorizes revocation, scope, skill version, and budget", () => {
  const base = {
    entity: "Entity 1", actorEntities: ["Entity 1"], now: "2026-12-20T10:00:00Z",
    requestsUsedToday: 1, dailyRequestBudget: 10,
  };
  assert.equal(ai.authorizeAiExecution(base).allowed, true);
  assert.equal(ai.authorizeAiExecution({ ...base, actorRevoked: true }).code, "revoked");
  assert.equal(ai.authorizeAiExecution({ ...base, tokenRevoked: true }).code, "token-revoked");
  assert.equal(ai.authorizeAiExecution({ ...base, tokenExpiresAt: "2026-12-20T10:00:00Z" }).code, "expired");
  assert.equal(ai.authorizeAiExecution({ ...base, requiredScope: "pages", tokenScopes: ["read"] }).code, "scope");
  assert.equal(ai.authorizeAiExecution({ ...base, skillVersion: "v2", boundSkillVersion: "v1" }).code, "skill-version");
  assert.equal(ai.authorizeAiExecution({ ...base, requestsUsedToday: 10 }).code, "budget");
  assert.equal(ai.authorizeAiExecution({ ...base, estimatedTokens: 5000, tokenBudget: 1000 }).code, "budget");
  assert.equal(ai.authorizeAiExecution({ ...base, actorEntities: ["Entity 2"] }).code, "cross-business");
  assert.deepEqual(ai.aiDecisionReplayGuard({ decisionKey: "d1", appliedKeys: ["d1"] }).duplicate, true);
  assert.equal(ai.aiDecisionReplayGuard({ decisionKey: "d2", appliedKeys: ["d1"] }).apply, true);
});

// ---- 24/25 website --------------------------------------------------------

test("24/25 canonical stays on declared host; drafts noindex; lead double-submit is one lead", () => {
  const own = seo.resolveCanonicalUrl({ origin: "https://example.com", path: "/features", published: true });
  assert.deepEqual([own.canonical, own.robots, own.inSitemap], ["https://example.com/features", "index, follow", true]);
  const cross = seo.resolveCanonicalUrl({ savedCanonical: "https://other.example/features", origin: "https://example.com", path: "/features", published: true });
  assert.equal(cross.canonical, "https://example.com/features");
  assert.equal(cross.replacedSavedCanonical, true);
  const tracked = seo.resolveCanonicalUrl({ savedCanonical: "/features?utm=x", origin: "https://example.com", path: "/features", published: true });
  assert.equal(tracked.canonical, "https://example.com/features");
  const draft = seo.resolveCanonicalUrl({ origin: "https://example.com", path: "/draft", published: false });
  assert.deepEqual([draft.robots, draft.inSitemap], ["noindex, nofollow", false]);

  const first = visitor.leadSubmissionDecision({
    formId: "contact", entity: "Entity 1", idempotencyKey: "submit-1",
    email: "Lead@Example.com", consent: true, source: "search", existing: [],
  });
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);
  const second = visitor.leadSubmissionDecision({
    formId: "contact", entity: "Entity 1", idempotencyKey: "submit-1",
    email: "lead@example.com", consent: true, source: "ads",
    existing: [{ id: first.leadId, entity: "Entity 1", email: "lead@example.com", source: "search", idempotencyKey: "submit-1" }],
  });
  assert.deepEqual([second.duplicate, second.leadId, second.source], [true, first.leadId, "search"]);
  const otherBusiness = visitor.leadSubmissionDecision({
    formId: "contact", entity: "Entity 2", idempotencyKey: "submit-1",
    email: "lead@example.com", consent: true, source: "search",
    existing: [{ id: first.leadId, entity: "Entity 1", email: "lead@example.com", source: "search", idempotencyKey: "submit-1" }],
  });
  assert.equal(otherBusiness.duplicate, false);
  assert.equal(visitor.leadSubmissionDecision({ formId: "c", entity: "E", email: "nope", consent: false, source: "", existing: [] }).ok, false);
});

// ---- 26 My Day --------------------------------------------------------------

test("26 My Day dedupes across sources, resolved drops out, quiet hours defer alerts", () => {
  const item = (over) => ({
    workItemId: "job-1", title: "Overdue job", owner: "Sam", dueAt: "2026-12-19T09:00:00Z",
    urgency: 50, source: "my-day", nextAction: "Call client", deepLink: "/erp?job=1", ...over,
  });
  const r = workQueue.dedupeMyDayItems([
    item({}),
    item({ source: "urgent", urgency: 80, nextAction: "Escalate" }),
    item({ source: "mention", urgency: 60 }),
    item({ workItemId: "job-2", resolved: true }),
  ]);
  assert.equal(r.count, 1);
  assert.equal(r.duplicatesRemoved, 2);
  assert.deepEqual(r.items[0].sources.sort(), ["mention", "my-day", "urgent"]);
  assert.equal(r.items[0].nextAction, "Escalate");
  assert.deepEqual(workQueue.myDayAlertDecision({ isMember: true, localHour: 23, urgency: 50 }),
    { showItem: true, sendAlert: false, reason: "quiet hours, alert deferred" });
  assert.equal(workQueue.myDayAlertDecision({ isMember: true, localHour: 23, urgency: 95 }).sendAlert, true);
  assert.equal(workQueue.myDayAlertDecision({ isMember: false, localHour: 10, urgency: 95 }).showItem, false);
});

// ---- 27 purchasing ------------------------------------------------------------

test("27 purchasing ledger: PDF scenario reconciles to the cent, duplicates and negative stock blocked", () => {
  const po = { id: "po-1", itemId: "widget", locationId: "main", quantity: 10, unitCostCents: 1000, approved: true };
  let movements = [];
  const r1 = purchasing.receiveStock({ po, movements, receiptKey: "rcpt-1", quantity: 6, at: "2026-12-20T09:00:00Z" });
  movements = [...movements, r1.movement];
  assert.equal(r1.movement.purchaseOrderId, "po-1");
  assert.equal(r1.remainingToReceive, 4);
  const replay = purchasing.receiveStock({ po, movements, receiptKey: "rcpt-1", quantity: 6, at: "2026-12-20T09:01:00Z" });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.receivedTotal, 6);
  const r2 = purchasing.receiveStock({ po, movements, receiptKey: "rcpt-2", quantity: 4, at: "2026-12-20T10:00:00Z" });
  movements = [...movements, r2.movement];
  assert.throws(() => purchasing.receiveStock({ po, movements, receiptKey: "rcpt-3", quantity: 1, at: "t" }), /exceed/);
  const consumed = purchasing.issueStock({ movements, kind: "consumption", itemId: "widget", locationId: "main", quantity: 7, unitCostCents: 1000, reference: "job-9", at: "t" });
  movements = [...movements, consumed.movement];
  assert.equal(consumed.costCents, 7000);
  const returned = purchasing.issueStock({ movements, kind: "vendor-return", itemId: "widget", locationId: "main", quantity: 1, unitCostCents: 1000, reference: "bill-3", at: "t" });
  movements = [...movements, returned.movement];
  assert.equal(returned.costCents, 1000);
  const rec = purchasing.reconcilePurchasing({ po, movements });
  assert.deepEqual(
    [rec.onHandQuantity, rec.onHandValueCents, rec.productionCostCents, rec.vendorCreditCents, rec.payableCents, rec.balanced],
    [2, 2000, 7000, 1000, 9000, true]
  );
  assert.throws(
    () => purchasing.issueStock({ movements, kind: "consumption", itemId: "widget", locationId: "main", quantity: 3, unitCostCents: 1000, reference: "job-10", at: "t" }),
    /negative/
  );
  assert.throws(() => purchasing.receiveStock({ po: { ...po, approved: false }, movements: [], receiptKey: "x", quantity: 1, at: "t" }), /not approved/);
  const reversal = purchasing.reverseMovement({ movements, movementId: returned.movement.id, at: "t" });
  const after = purchasing.reconcilePurchasing({ po, movements: [...movements, reversal] });
  assert.equal(after.onHandQuantity, 3);
  assert.equal(after.balanced, true);
  assert.throws(() => purchasing.reverseMovement({ movements: [...movements, reversal], movementId: returned.movement.id, at: "t" }), /already reversed/);
});

test("PR65 received quantities scope to the PO; on-hand stays item/location pool", () => {
  const po1 = { id: "po-1", itemId: "widget", locationId: "main", quantity: 10, unitCostCents: 1000, approved: true };
  const po2 = { id: "po-2", itemId: "widget", locationId: "main", quantity: 10, unitCostCents: 1200, approved: true };
  let movements = [];

  const full1 = purchasing.receiveStock({ po: po1, movements, receiptKey: "po1-rcpt-1", quantity: 10, at: "t" });
  movements = [...movements, full1.movement];
  assert.equal(full1.movement.purchaseOrderId, "po-1");
  assert.equal(full1.remainingToReceive, 0);

  // Same item, same location, different PO: po-1 being fully
  // received must not block or count against po-2.
  const part2 = purchasing.receiveStock({ po: po2, movements, receiptKey: "po2-rcpt-1", quantity: 6, at: "t" });
  movements = [...movements, part2.movement];
  assert.equal(part2.movement.purchaseOrderId, "po-2");
  assert.equal(part2.receivedTotal, 6);
  assert.equal(part2.remainingToReceive, 4);
  assert.throws(
    () => purchasing.receiveStock({ po: po2, movements, receiptKey: "po2-rcpt-2", quantity: 5, at: "t" }),
    /exceed the ordered 10 \(6 already received\)/
  );
  // A receipt key from po-1 presented for po-2 is a conflict.
  assert.throws(
    () => purchasing.receiveStock({ po: po2, movements, receiptKey: "po1-rcpt-1", quantity: 1, at: "t" }),
    /different purchase order/
  );

  // On-hand is the pool across both POs, at each PO's unit cost.
  assert.deepEqual(purchasing.stockOnHand(movements, "widget", "main"),
    { quantity: 16, valueCents: 10 * 1000 + 6 * 1200 });

  // Reconciliation received value is per PO; on-hand stays pool.
  const returned = purchasing.issueStock({
    movements, kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, unitCostCents: 1000, reference: "bill-po1", purchaseOrderId: "po-1", at: "t",
  });
  movements = [...movements, returned.movement];
  assert.equal(returned.movement.purchaseOrderId, "po-1");
  const rec1 = purchasing.reconcilePurchasing({ po: po1, movements });
  assert.deepEqual(
    [rec1.receivedQuantity, rec1.remainingToReceive, rec1.receivedCents, rec1.vendorCreditCents, rec1.payableCents],
    [10, 0, 10000, 1000, 9000]
  );
  const rec2 = purchasing.reconcilePurchasing({ po: po2, movements });
  assert.deepEqual(
    [rec2.receivedQuantity, rec2.remainingToReceive, rec2.receivedCents, rec2.vendorCreditCents, rec2.payableCents],
    [6, 4, 7200, 0, 7200]
  );
  assert.deepEqual([rec1.onHandQuantity, rec2.onHandQuantity], [15, 15]);
  assert.equal(rec1.balanced, true);
  assert.equal(rec2.balanced, true);

  // Issuing checks the pool: all 15 remaining can issue even
  // though no single PO received 15.
  const consumed = purchasing.issueStock({
    movements, kind: "consumption", itemId: "widget", locationId: "main",
    quantity: 15, unitCostCents: 1000, reference: "job-pool", at: "t",
  });
  assert.equal(consumed.remaining.quantity, 0);

  // Reversing po-2's receipt carries its PO and frees only po-2.
  const reversal = purchasing.reverseMovement({ movements, movementId: part2.movement.id, at: "t" });
  assert.equal(reversal.purchaseOrderId, "po-2");
  const afterReversal = [...movements, reversal];
  const rec2After = purchasing.reconcilePurchasing({ po: po2, movements: afterReversal });
  assert.deepEqual(
    [rec2After.receivedQuantity, rec2After.remainingToReceive, rec2After.payableCents],
    [0, 10, 0]
  );
  assert.equal(purchasing.reconcilePurchasing({ po: po1, movements: afterReversal }).receivedQuantity, 10);
  const receiveAgain = purchasing.receiveStock({
    po: po2, movements: afterReversal, receiptKey: "po2-rcpt-3", quantity: 10, at: "t",
  });
  assert.equal(receiveAgain.receivedTotal, 10);

  // A legacy receipt with no PO recorded counts toward on-hand
  // but toward no PO's received quantity, and a PO with no id is
  // refused instead of scoping receipts to item and location.
  const legacy = [{
    id: "mov-legacy", kind: "receipt", itemId: "widget", locationId: "main",
    quantity: 10, unitCostCents: 1000, reference: "legacy-rcpt", at: "t",
  }];
  assert.equal(purchasing.stockOnHand(legacy, "widget", "main").quantity, 10);
  assert.equal(purchasing.receiveStock({ po: po1, movements: legacy, receiptKey: "new-rcpt", quantity: 10, at: "t" }).receivedTotal, 10);
  assert.throws(
    () => purchasing.receiveStock({ po: { ...po1, id: "" }, movements: [], receiptKey: "x", quantity: 1, at: "t" }),
    /needs its id/
  );
});

test("PR65 receipt reversal is refused when consumed or returned stock leaves the pool short", () => {
  const po = { id: "po-1", itemId: "widget", locationId: "main", quantity: 20, unitCostCents: 1000, approved: true };
  let movements = [];
  const r1 = purchasing.receiveStock({ po, movements, receiptKey: "rev-rcpt-1", quantity: 10, at: "t" });
  movements = [...movements, r1.movement];
  const consumed = purchasing.issueStock({
    movements, kind: "consumption", itemId: "widget", locationId: "main",
    quantity: 7, unitCostCents: 1000, reference: "job-rev", at: "t",
  });
  movements = [...movements, consumed.movement];
  const returned = purchasing.issueStock({
    movements, kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, unitCostCents: 1000, reference: "bill-rev", at: "t",
  });
  movements = [...movements, returned.movement];
  assert.equal(purchasing.stockOnHand(movements, "widget", "main").quantity, 2);

  // Only 2 of the 10 received units are still on the shelf, so
  // un-receiving all 10 would drive the pool to negative 8.
  assert.throws(
    () => purchasing.reverseMovement({ movements, movementId: r1.movement.id, at: "t" }),
    /Only 2 on hand at this location; reversing this receipt of 10 would drive stock negative/
  );
  assert.throws(
    () => purchasing.reverseMovement({ movements, movementId: r1.movement.id, at: "t" }),
    /already been consumed or returned/
  );
  // The refused reversal changed nothing.
  assert.equal(purchasing.stockOnHand(movements, "widget", "main").quantity, 2);
  assert.equal(purchasing.reconcilePurchasing({ po, movements }).receivedQuantity, 10);

  // Reversing the vendor return puts a unit back and is always
  // allowed, but 3 on hand still cannot cover the receipt of 10.
  const returnReversal = purchasing.reverseMovement({ movements, movementId: returned.movement.id, at: "t" });
  movements = [...movements, returnReversal];
  assert.equal(purchasing.stockOnHand(movements, "widget", "main").quantity, 3);
  assert.throws(
    () => purchasing.reverseMovement({ movements, movementId: r1.movement.id, at: "t" }),
    /would drive stock negative/
  );

  // Once enough stock is back on hand to cover it exactly, the
  // receipt reversal goes through and frees the PO quantity.
  const r2 = purchasing.receiveStock({ po, movements, receiptKey: "rev-rcpt-2", quantity: 7, at: "t" });
  movements = [...movements, r2.movement];
  assert.equal(purchasing.stockOnHand(movements, "widget", "main").quantity, 10);
  const reversal = purchasing.reverseMovement({ movements, movementId: r1.movement.id, at: "t" });
  movements = [...movements, reversal];
  assert.equal(purchasing.stockOnHand(movements, "widget", "main").quantity, 0);
  assert.equal(purchasing.reconcilePurchasing({ po, movements }).receivedQuantity, 7);

  // The pool is item and location across POs, not the receipt's
  // own PO: stock received on a second PO covers reversing the
  // first PO's receipt even after the first receipt was consumed.
  const po2 = { id: "po-2", itemId: "widget", locationId: "main", quantity: 10, unitCostCents: 1200, approved: true };
  let pool = [];
  const first = purchasing.receiveStock({ po, movements: pool, receiptKey: "pool-rcpt-1", quantity: 10, at: "t" });
  pool = [...pool, first.movement];
  const used = purchasing.issueStock({
    movements: pool, kind: "consumption", itemId: "widget", locationId: "main",
    quantity: 10, unitCostCents: 1000, reference: "job-pool-rev", at: "t",
  });
  pool = [...pool, used.movement];
  assert.throws(
    () => purchasing.reverseMovement({ movements: pool, movementId: first.movement.id, at: "t" }),
    /Only 0 on hand/
  );
  const second = purchasing.receiveStock({ po: po2, movements: pool, receiptKey: "pool-rcpt-2", quantity: 10, at: "t" });
  pool = [...pool, second.movement];
  const poolReversal = purchasing.reverseMovement({ movements: pool, movementId: first.movement.id, at: "t" });
  pool = [...pool, poolReversal];
  // The pool carried po-2's 12000 when po-1's 10000 receipt was
  // reversed out of it, so the exhausting reversal clears zero
  // units to zero value and records the 2000 surplus instead of
  // leaving it on the empty shelf.
  assert.equal(poolReversal.valueCents, 12000);
  assert.equal(poolReversal.valuationDifferenceCents, -2000);
  assert.deepEqual(purchasing.stockOnHand(pool, "widget", "main"), { quantity: 0, valueCents: 0 });
  assert.equal(purchasing.reconcilePurchasing({ po, movements: pool }).receivedQuantity, 0);
  assert.equal(purchasing.reconcilePurchasing({ po: po2, movements: pool }).receivedQuantity, 10);

  // A reversal is never itself a reversal target: reversing the
  // reversal of a consumption would add stock twice.
  assert.throws(
    () => purchasing.reverseMovement({ movements: [...pool, poolReversal], movementId: poolReversal.id, at: "t" }),
    /A reversal cannot itself be reversed/
  );
});

test("27 issue value is derived, never caller-supplied; exhausting clears carrying value to zero", () => {
  // The reported case: receive 1 at $1, issue it with a caller
  // cost of $2.50. The caller figure is ignored, so zero units
  // are valued at exactly zero, not negative $1.50.
  const po = { id: "po-1", itemId: "widget", locationId: "main", quantity: 1, unitCostCents: 100, approved: true };
  let movements = [purchasing.receiveStock({ po, movements: [], receiptKey: "one", quantity: 1, at: "t" }).movement];
  const issued = purchasing.issueStock({
    movements, kind: "consumption", itemId: "widget", locationId: "main",
    quantity: 1, unitCostCents: 250, reference: "job-one", at: "t",
  });
  assert.equal(issued.costCents, 100);
  assert.equal(issued.movement.unitCostCents, 100);
  assert.equal(issued.movement.valueCents, 100);
  assert.deepEqual(issued.remaining, { quantity: 0, valueCents: 0 });
  movements = [...movements, issued.movement];
  assert.deepEqual(purchasing.stockOnHand(movements, "widget", "main"), { quantity: 0, valueCents: 0 });
  const rec = purchasing.reconcilePurchasing({ po, movements });
  assert.deepEqual([rec.onHandQuantity, rec.onHandValueCents, rec.productionCostCents, rec.balanced], [0, 0, 100, true]);

  // Weighted average with a rounding residual: 3 units carrying
  // 100 cents. Issuing 1 moves 33, the last 2 clear the other 67,
  // and production totals the 100 received. No caller cost at all
  // is fine; it is not an input to valuation.
  const poA = { id: "po-a", itemId: "gadget", locationId: "main", quantity: 1, unitCostCents: 34, approved: true };
  const poB = { id: "po-b", itemId: "gadget", locationId: "main", quantity: 2, unitCostCents: 33, approved: true };
  let pool = [purchasing.receiveStock({ po: poA, movements: [], receiptKey: "a", quantity: 1, at: "t" }).movement];
  pool = [...pool, purchasing.receiveStock({ po: poB, movements: pool, receiptKey: "b", quantity: 2, at: "t" }).movement];
  assert.deepEqual(purchasing.stockOnHand(pool, "gadget", "main"), { quantity: 3, valueCents: 100 });
  const first = purchasing.issueStock({
    movements: pool, kind: "consumption", itemId: "gadget", locationId: "main",
    quantity: 1, unitCostCents: 9999, reference: "job-a", at: "t",
  });
  assert.equal(first.costCents, 33);
  assert.deepEqual(first.remaining, { quantity: 2, valueCents: 67 });
  pool = [...pool, first.movement];
  const rest = purchasing.issueStock({
    movements: pool, kind: "consumption", itemId: "gadget", locationId: "main",
    quantity: 2, reference: "job-b", at: "t",
  });
  assert.equal(rest.costCents, 67);
  assert.deepEqual(rest.remaining, { quantity: 0, valueCents: 0 });
  pool = [...pool, rest.movement];
  assert.deepEqual(purchasing.stockOnHand(pool, "gadget", "main"), { quantity: 0, valueCents: 0 });
  assert.equal(first.costCents + rest.costCents, 100);

  // A vendor return attributed to one PO derives that PO's receipt
  // cost, not the pool average (1100) and not the caller's 2500.
  const po1 = { id: "po-1", itemId: "widget", locationId: "main", quantity: 10, unitCostCents: 1000, approved: true };
  const po2 = { id: "po-2", itemId: "widget", locationId: "main", quantity: 10, unitCostCents: 1200, approved: true };
  let shelf = [purchasing.receiveStock({ po: po1, movements: [], receiptKey: "s1", quantity: 10, at: "t" }).movement];
  shelf = [...shelf, purchasing.receiveStock({ po: po2, movements: shelf, receiptKey: "s2", quantity: 10, at: "t" }).movement];
  const returned = purchasing.issueStock({
    movements: shelf, kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, unitCostCents: 2500, reference: "bill-1", purchaseOrderId: "po-1", at: "t",
  });
  assert.equal(returned.costCents, 1000);
  assert.deepEqual(returned.remaining, { quantity: 19, valueCents: 21000 });
  // Attributed to a PO with no receipts here, or beyond what that
  // PO received, the return is refused instead of guessed.
  assert.throws(
    () => purchasing.issueStock({
      movements: shelf, kind: "vendor-return", itemId: "widget", locationId: "main",
      quantity: 1, reference: "bill-2", purchaseOrderId: "po-unknown", at: "t",
    }),
    /no receipts for purchase order po-unknown/
  );
  assert.throws(
    () => purchasing.issueStock({
      movements: [...shelf, returned.movement], kind: "vendor-return", itemId: "widget", locationId: "main",
      quantity: 10, reference: "bill-3", purchaseOrderId: "po-1", at: "t",
    }),
    /exceed the 10 received on purchase order po-1/
  );
  // Even exhausting the whole shelf does not let an unknown PO
  // take the credit.
  assert.throws(
    () => purchasing.issueStock({
      movements: shelf, kind: "vendor-return", itemId: "widget", locationId: "main",
      quantity: 20, reference: "bill-4", purchaseOrderId: "po-unknown", at: "t",
    }),
    /no receipts for purchase order po-unknown/
  );
  // Reversing a derived issue restores its exact recorded total.
  const reversal = purchasing.reverseMovement({ movements: [...pool], movementId: rest.movement.id, at: "t" });
  assert.equal(reversal.valueCents, 67);
  assert.deepEqual(
    purchasing.stockOnHand([...pool, reversal], "gadget", "main"),
    { quantity: 2, valueCents: 67 }
  );
});

test("27 attributed vendor return preserves PO credit when the pool value differs", () => {
  // The reported case: receive 1 at 100 and 1 at 300 on another
  // PO, consume 1 at the weighted average 200, then return the
  // 300 PO unit, exhausting the pool. Inventory clears to zero
  // units at zero value, but the vendor still credits the full
  // 300: the extra 100 is a valuation difference, not a payable
  // left behind on a fully returned PO.
  const poCheap = { id: "po-cheap", itemId: "widget", locationId: "main", quantity: 1, unitCostCents: 100, approved: true };
  const poDear = { id: "po-dear", itemId: "widget", locationId: "main", quantity: 1, unitCostCents: 300, approved: true };
  let movements = [purchasing.receiveStock({ po: poCheap, movements: [], receiptKey: "cheap-1", quantity: 1, at: "t" }).movement];
  movements = [...movements, purchasing.receiveStock({ po: poDear, movements, receiptKey: "dear-1", quantity: 1, at: "t" }).movement];
  const consumed = purchasing.issueStock({
    movements, kind: "consumption", itemId: "widget", locationId: "main",
    quantity: 1, reference: "job-mixed", at: "t",
  });
  assert.equal(consumed.costCents, 200);
  assert.deepEqual(consumed.remaining, { quantity: 1, valueCents: 200 });
  movements = [...movements, consumed.movement];

  const returned = purchasing.issueStock({
    movements, kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, reference: "bill-dear", purchaseOrderId: "po-dear", at: "t",
  });
  assert.equal(returned.costCents, 200);
  assert.equal(returned.vendorCreditCents, 300);
  assert.equal(returned.valuationDifferenceCents, 100);
  assert.equal(returned.movement.valueCents, 200);
  assert.equal(returned.movement.vendorCreditCents, 300);
  assert.equal(returned.movement.valuationDifferenceCents, 100);
  assert.deepEqual(returned.remaining, { quantity: 0, valueCents: 0 });
  movements = [...movements, returned.movement];
  assert.deepEqual(purchasing.stockOnHand(movements, "widget", "main"), { quantity: 0, valueCents: 0 });
  const recDear = purchasing.reconcilePurchasing({ po: poDear, movements });
  assert.deepEqual(
    [recDear.vendorCreditCents, recDear.valuationDifferenceCents, recDear.payableCents,
     recDear.onHandQuantity, recDear.onHandValueCents, recDear.balanced],
    [300, 100, 0, 0, 0, true]
  );

  // Reversing the return unwinds the full 300 credit and the
  // 100 difference, and puts the 200 carrying value back.
  const reversal = purchasing.reverseMovement({ movements, movementId: returned.movement.id, at: "t" });
  assert.equal(reversal.valueCents, 200);
  assert.equal(reversal.vendorCreditCents, 300);
  assert.equal(reversal.valuationDifferenceCents, 100);
  const afterReversal = [...movements, reversal];
  assert.deepEqual(purchasing.stockOnHand(afterReversal, "widget", "main"), { quantity: 1, valueCents: 200 });
  const recReversed = purchasing.reconcilePurchasing({ po: poDear, movements: afterReversal });
  assert.deepEqual(
    [recReversed.payableCents, recReversed.valuationDifferenceCents, recReversed.balanced],
    [300, 0, true]
  );

  // The mirror image: returning the cheap PO unit last removes
  // 200 of carrying value for a 100 credit, a negative
  // difference, and that PO's payable still clears to zero.
  const returnedCheap = purchasing.issueStock({
    movements: movements.slice(0, 3), kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, reference: "bill-cheap", purchaseOrderId: "po-cheap", at: "t",
  });
  assert.deepEqual(
    [returnedCheap.costCents, returnedCheap.vendorCreditCents, returnedCheap.valuationDifferenceCents],
    [200, 100, -100]
  );
  const recCheap = purchasing.reconcilePurchasing({
    po: poCheap, movements: [...movements.slice(0, 3), returnedCheap.movement],
  });
  assert.deepEqual(
    [recCheap.vendorCreditCents, recCheap.valuationDifferenceCents, recCheap.payableCents, recCheap.balanced],
    [100, -100, 0, true]
  );

  // Partial clamp: 9 at 100 plus 2 at 1000 carry 2900 over 11
  // units. Consuming 9 at the weighted average leaves 2 units
  // carrying 527, so returning one 1000 PO unit cannot remove
  // 1000 of inventory value without driving the remaining unit
  // negative. It removes the 527 on hand, credits the full
  // 1000, and records the 473 difference.
  const poBulk = { id: "po-bulk", itemId: "gadget", locationId: "main", quantity: 9, unitCostCents: 100, approved: true };
  const poPricey = { id: "po-pricey", itemId: "gadget", locationId: "main", quantity: 2, unitCostCents: 1000, approved: true };
  let pool = [purchasing.receiveStock({ po: poBulk, movements: [], receiptKey: "bulk-1", quantity: 9, at: "t" }).movement];
  pool = [...pool, purchasing.receiveStock({ po: poPricey, movements: pool, receiptKey: "pricey-1", quantity: 2, at: "t" }).movement];
  const used = purchasing.issueStock({
    movements: pool, kind: "consumption", itemId: "gadget", locationId: "main",
    quantity: 9, reference: "job-bulk", at: "t",
  });
  assert.deepEqual(used.remaining, { quantity: 2, valueCents: 527 });
  pool = [...pool, used.movement];
  const partial = purchasing.issueStock({
    movements: pool, kind: "vendor-return", itemId: "gadget", locationId: "main",
    quantity: 1, reference: "bill-pricey", purchaseOrderId: "po-pricey", at: "t",
  });
  assert.deepEqual(
    [partial.costCents, partial.vendorCreditCents, partial.valuationDifferenceCents],
    [527, 1000, 473]
  );
  assert.deepEqual(partial.remaining, { quantity: 1, valueCents: 0 });
  pool = [...pool, partial.movement];
  assert.deepEqual(purchasing.stockOnHand(pool, "gadget", "main"), { quantity: 1, valueCents: 0 });
  const recPricey = purchasing.reconcilePurchasing({ po: poPricey, movements: pool });
  assert.deepEqual(
    [recPricey.receivedCents, recPricey.vendorCreditCents, recPricey.valuationDifferenceCents,
     recPricey.payableCents, recPricey.balanced],
    [2000, 1000, 473, 1000, true]
  );
});

test("27 receipt reversal after weighted-average consumption accounts the shortfall separately", () => {
  // The reported case: receive 1 at 100 and 1 at 300 on another
  // PO, consume 1 at the weighted average 200, then reverse the
  // 300 receipt. The quantity check passes (1 on hand), but
  // removing the full 300 from a pool carrying 200 left zero
  // units at negative 100. The reversal removes only the 200
  // carrying value, the payable still unwinds the whole 300,
  // and the 100 shortfall is a valuation difference.
  const poCheap = { id: "po-cheap", itemId: "widget", locationId: "main", quantity: 1, unitCostCents: 100, approved: true };
  const poDear = { id: "po-dear", itemId: "widget", locationId: "main", quantity: 1, unitCostCents: 300, approved: true };
  const cheapReceipt = purchasing.receiveStock({ po: poCheap, movements: [], receiptKey: "cheap-1", quantity: 1, at: "t" }).movement;
  let movements = [cheapReceipt];
  const dearReceipt = purchasing.receiveStock({ po: poDear, movements, receiptKey: "dear-1", quantity: 1, at: "t" }).movement;
  movements = [...movements, dearReceipt];
  const consumed = purchasing.issueStock({
    movements, kind: "consumption", itemId: "widget", locationId: "main",
    quantity: 1, reference: "job-mixed-rev", at: "t",
  });
  assert.equal(consumed.costCents, 200);
  assert.deepEqual(consumed.remaining, { quantity: 1, valueCents: 200 });
  movements = [...movements, consumed.movement];
  const before = movements;

  const reversal = purchasing.reverseMovement({ movements, movementId: dearReceipt.id, at: "t" });
  assert.equal(reversal.purchaseOrderId, "po-dear");
  assert.equal(reversal.valueCents, 200);
  assert.equal(reversal.unitCostCents, 200);
  assert.equal(reversal.valuationDifferenceCents, 100);
  movements = [...movements, reversal];
  assert.deepEqual(purchasing.stockOnHand(movements, "widget", "main"), { quantity: 0, valueCents: 0 });
  const recDear = purchasing.reconcilePurchasing({ po: poDear, movements });
  assert.deepEqual(
    [recDear.receivedQuantity, recDear.remainingToReceive, recDear.receivedCents,
     recDear.valuationDifferenceCents, recDear.payableCents,
     recDear.onHandQuantity, recDear.onHandValueCents, recDear.balanced],
    [0, 1, 300, 100, 0, 0, 0, true]
  );
  // The difference belongs to the reversed receipt's PO only;
  // the cheap PO's payable is untouched.
  const recCheap = purchasing.reconcilePurchasing({ po: poCheap, movements });
  assert.deepEqual([recCheap.valuationDifferenceCents, recCheap.payableCents, recCheap.balanced], [0, 100, true]);

  // Receiving the dear unit again and returning it credits the
  // 300 once: the reversed receipt's value left the PO's
  // received total in full, so the 100 difference is not
  // credited a second time through the return.
  const dearAgain = purchasing.receiveStock({ po: poDear, movements, receiptKey: "dear-2", quantity: 1, at: "t" });
  assert.equal(dearAgain.receivedTotal, 1);
  movements = [...movements, dearAgain.movement];
  assert.deepEqual(purchasing.stockOnHand(movements, "widget", "main"), { quantity: 1, valueCents: 300 });
  const returnedAgain = purchasing.issueStock({
    movements, kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, reference: "bill-dear-again", purchaseOrderId: "po-dear", at: "t",
  });
  assert.deepEqual(
    [returnedAgain.costCents, returnedAgain.vendorCreditCents, returnedAgain.valuationDifferenceCents],
    [300, 300, 0]
  );
  movements = [...movements, returnedAgain.movement];
  assert.deepEqual(purchasing.stockOnHand(movements, "widget", "main"), { quantity: 0, valueCents: 0 });
  const recDearAgain = purchasing.reconcilePurchasing({ po: poDear, movements });
  assert.deepEqual(
    [recDearAgain.valuationDifferenceCents, recDearAgain.payableCents, recDearAgain.balanced],
    [100, 0, true]
  );

  // The mirror image: reversing the cheap 100 receipt from the
  // same pool removes the 200 carrying value, a negative
  // difference, and zero units still carry exactly zero instead
  // of the 100 surplus the exact reversal left behind.
  const mirrorReversal = purchasing.reverseMovement({ movements: before, movementId: cheapReceipt.id, at: "t" });
  assert.equal(mirrorReversal.valueCents, 200);
  assert.equal(mirrorReversal.unitCostCents, 200);
  assert.equal(mirrorReversal.valuationDifferenceCents, -100);
  const mirrorMovements = [...before, mirrorReversal];
  assert.deepEqual(purchasing.stockOnHand(mirrorMovements, "widget", "main"), { quantity: 0, valueCents: 0 });
  const recCheapMirror = purchasing.reconcilePurchasing({ po: poCheap, movements: mirrorMovements });
  assert.deepEqual(
    [recCheapMirror.receivedQuantity, recCheapMirror.valuationDifferenceCents,
     recCheapMirror.payableCents, recCheapMirror.onHandQuantity,
     recCheapMirror.onHandValueCents, recCheapMirror.balanced],
    [0, -100, 0, 0, 0, true]
  );
  const recDearMirror = purchasing.reconcilePurchasing({ po: poDear, movements: mirrorMovements });
  assert.deepEqual([recDearMirror.valuationDifferenceCents, recDearMirror.payableCents, recDearMirror.balanced], [0, 300, true]);

  // Partial shortfall: 1 at 1000 plus 9 at 100 carry 1900 over
  // 10 units. Consuming 8 at the weighted average leaves 2
  // units carrying 380, so reversing the 1000 receipt cannot
  // remove 1000 without driving the unit left behind negative.
  // It removes the 380 on hand, unwinds the full 1000 payable,
  // and records the 620 difference.
  const poPricey = { id: "po-pricey", itemId: "gadget", locationId: "main", quantity: 1, unitCostCents: 1000, approved: true };
  const poBulk = { id: "po-bulk", itemId: "gadget", locationId: "main", quantity: 9, unitCostCents: 100, approved: true };
  const priceyReceipt = purchasing.receiveStock({ po: poPricey, movements: [], receiptKey: "pricey-1", quantity: 1, at: "t" }).movement;
  let pool = [priceyReceipt];
  pool = [...pool, purchasing.receiveStock({ po: poBulk, movements: pool, receiptKey: "bulk-1", quantity: 9, at: "t" }).movement];
  const used = purchasing.issueStock({
    movements: pool, kind: "consumption", itemId: "gadget", locationId: "main",
    quantity: 8, reference: "job-bulk-rev", at: "t",
  });
  assert.deepEqual(used.remaining, { quantity: 2, valueCents: 380 });
  pool = [...pool, used.movement];
  const partialReversal = purchasing.reverseMovement({ movements: pool, movementId: priceyReceipt.id, at: "t" });
  assert.equal(partialReversal.valueCents, 380);
  assert.equal(partialReversal.valuationDifferenceCents, 620);
  pool = [...pool, partialReversal];
  assert.deepEqual(purchasing.stockOnHand(pool, "gadget", "main"), { quantity: 1, valueCents: 0 });
  const recPricey = purchasing.reconcilePurchasing({ po: poPricey, movements: pool });
  assert.deepEqual(
    [recPricey.receivedQuantity, recPricey.valuationDifferenceCents, recPricey.payableCents, recPricey.balanced],
    [0, 620, 0, true]
  );
});

test("27 partial receipts at different costs: final vendor return allocates the uncredited remainder", () => {
  // The reported rounding case: three partial receipts of one
  // unit each at 34, 33, and 33 cents (100 received on the PO),
  // then three one-unit attributed returns. Re-rounding 100 / 3
  // on every return credits 33 + 33 + 33 and leaves 1 cent of
  // payable on a fully returned PO; the final return must
  // allocate the remaining receipt value instead.
  const po = { id: "po-rounding", itemId: "widget", locationId: "main", quantity: 3, unitCostCents: 34, approved: true };
  let movements = [];
  for (const [index, unitCostCents] of [34, 33, 33].entries()) {
    const receipt = purchasing.receiveStock({
      po: { ...po, unitCostCents }, movements,
      receiptKey: `rounding-rcpt-${index + 1}`, quantity: 1, at: "t",
    });
    assert.equal(receipt.movement.valueCents, unitCostCents);
    movements = [...movements, receipt.movement];
  }
  assert.deepEqual(purchasing.stockOnHand(movements, "widget", "main"),
    { quantity: 3, valueCents: 100 });

  const credits = [];
  const returns = [];
  for (let index = 0; index < 3; index++) {
    const returned = purchasing.issueStock({
      movements, kind: "vendor-return", itemId: "widget", locationId: "main",
      quantity: 1, reference: `rounding-bill-${index + 1}`,
      purchaseOrderId: "po-rounding", at: "t",
    });
    credits.push(returned.vendorCreditCents);
    assert.equal(returned.movement.vendorCreditCents, returned.vendorCreditCents);
    assert.equal(returned.valuationDifferenceCents, 0);
    returns.push(returned);
    movements = [...movements, returned.movement];
  }
  assert.deepEqual(credits, [33, 33, 34]);
  assert.deepEqual(purchasing.stockOnHand(movements, "widget", "main"),
    { quantity: 0, valueCents: 0 });
  const rec = purchasing.reconcilePurchasing({ po, movements });
  assert.deepEqual(
    [rec.receivedCents, rec.vendorCreditCents, rec.payableCents, rec.balanced],
    [100, 100, 0, true]
  );

  // Reversing the final return puts its 34 credit back into the
  // uncredited remainder, so returning that unit again credits
  // 34 again and the payable clears again, not 33 with a cent
  // left behind.
  const reversal = purchasing.reverseMovement({
    movements, movementId: returns[2].movement.id, at: "t",
  });
  movements = [...movements, reversal];
  assert.equal(purchasing.reconcilePurchasing({ po, movements }).payableCents, 34);
  const returnedAgain = purchasing.issueStock({
    movements, kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, reference: "rounding-bill-3-again",
    purchaseOrderId: "po-rounding", at: "t",
  });
  assert.equal(returnedAgain.vendorCreditCents, 34);
  movements = [...movements, returnedAgain.movement];
  const recAgain = purchasing.reconcilePurchasing({ po, movements });
  assert.deepEqual([recAgain.payableCents, recAgain.balanced], [0, true]);

  // A reversed intermediate return also unwinds its credit from
  // the net issued total: 33, reverse it, then the three returns
  // that stand still credit 33 + 33 + 34 net and clear payable.
  let pool = movements.slice(0, 3);
  const first = purchasing.issueStock({
    movements: pool, kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, reference: "rounding-mid-1", purchaseOrderId: "po-rounding", at: "t",
  });
  assert.equal(first.vendorCreditCents, 33);
  pool = [...pool, first.movement];
  const second = purchasing.issueStock({
    movements: pool, kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, reference: "rounding-mid-2", purchaseOrderId: "po-rounding", at: "t",
  });
  assert.equal(second.vendorCreditCents, 33);
  pool = [...pool, second.movement];
  pool = [...pool, purchasing.reverseMovement({ movements: pool, movementId: second.movement.id, at: "t" })];
  assert.equal(purchasing.reconcilePurchasing({ po, movements: pool }).payableCents, 67);
  const third = purchasing.issueStock({
    movements: pool, kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, reference: "rounding-mid-3", purchaseOrderId: "po-rounding", at: "t",
  });
  assert.equal(third.vendorCreditCents, 33);
  pool = [...pool, third.movement];
  const fourth = purchasing.issueStock({
    movements: pool, kind: "vendor-return", itemId: "widget", locationId: "main",
    quantity: 1, reference: "rounding-mid-4", purchaseOrderId: "po-rounding", at: "t",
  });
  assert.equal(fourth.vendorCreditCents, 34);
  pool = [...pool, fourth.movement];
  const recMid = purchasing.reconcilePurchasing({ po, movements: pool });
  assert.deepEqual(
    [recMid.onHandQuantity, recMid.onHandValueCents, recMid.payableCents, recMid.balanced],
    [0, 0, 0, true]
  );
});

// ---- 28 banking / payroll -------------------------------------------------------

test("28 bank dedupe pending to posted once, closed period and consent guards, masking", () => {
  const pending = { providerId: "txn-1", accountId: "acct-1", date: "2026-12-19", payee: "Coffee", amountCents: -500, state: "pending" };
  const posted = { ...pending, state: "posted", date: "2026-12-20" };
  const refund = { providerId: "txn-2", accountId: "acct-1", date: "2026-12-20", payee: "Coffee", amountCents: 500, state: "posted" };
  const r = bank.dedupeBankTransactions([pending], [posted, posted, refund]);
  assert.deepEqual([r.added, r.updated, r.duplicates, r.transactions.length, r.totalCents], [1, 1, 1, 2, 0]);
  const replay = bank.dedupeBankTransactions(r.transactions, [posted, refund]);
  assert.equal(replay.duplicates, 2);
  assert.equal(bank.bankImportDecision({ date: "2026-11-30", periodClosedThrough: "2026-11-30" }).ok, false);
  assert.equal(bank.bankImportDecision({ date: "2026-12-01", periodClosedThrough: "2026-11-30" }).ok, true);
  assert.equal(bank.bankImportDecision({ date: "2026-12-01", consentExpired: true }).ok, false);
  const masked = bank.maskedBankAccountLabel({ accountNumber: "123456789", bankName: "Bank", canSeeFull: false });
  assert.deepEqual([masked.label, masked.masked], ["Bank ****6789", true]);
  assert.doesNotMatch(masked.label, /12345/);
});

test("28 payroll journal and export reconcile; export carries no full account number", () => {
  const rows = [
    { id: "t1", employeeId: "emp-1", entity: "Entity 1", date: "2026-12-15", hours: 40, rateCentsPerHour: 2500, status: "approved" },
    { id: "t2", employeeId: "emp-1", entity: "Entity 1", date: "2026-12-15", hours: 40, rateCentsPerHour: 2500, status: "approved" },
    { id: "t3", employeeId: "emp-2", entity: "Entity 1", date: "2026-12-15", hours: 10, rateCentsPerHour: 2000, status: "approved" },
  ];
  const classified = payroll.classifyHours(rows, { entity: "Entity 1", periodStart: "2026-12-01", periodEnd: "2026-12-31" });
  assert.equal(classified.duplicates.length, 1);
  const batch = payroll.freezePayrollBatch({
    entity: "Entity 1", periodStart: "2026-12-01", periodEnd: "2026-12-31",
    payable: classified.payable, preparerKey: "prep", deductionsSpecified: true, formatValidated: true,
  });
  assert.equal(batch.grossCents, 120000);
  const rec = payroll.payrollJournalReconcile({ batch, journalDebitCents: 120000, exportTotalCents: 120000 });
  assert.equal(rec.reconciled, true);
  assert.equal(payroll.payrollJournalReconcile({ batch, journalDebitCents: 119999, exportTotalCents: 120000 }).reconciled, false);
  const csv = payroll.payrollTestExportCsv(batch);
  assert.equal(payroll.payrollExportMaskingCheck(csv, ["123456789"]).ok, true);
  assert.equal(payroll.payrollExportMaskingCheck(csv + "123456789\n", ["123456789"]).ok, false);
  const stub = payroll.payrollStub(batch, { employeeId: "emp-1", viewerKey: "emp-1", accountNumber: "123456789" });
  assert.equal(stub.account, "****6789");
  assert.throws(() => payroll.payrollStub(batch, { employeeId: "emp-1", viewerKey: "emp-2" }), /do not have access/);
});

// ---- 29 e-sign -------------------------------------------------------------------

test("29 esign scope, replacement revoke, completion receipt, portal visibility", () => {
  const envelope = {
    entity: "Entity 1", recipientEmail: "signer@example.com", documentVersion: 2,
    status: "Sent", expiresAt: "2026-12-27T00:00:00Z",
  };
  const req = { envelope, entity: "Entity 1", recipientEmail: "Signer@example.com", documentVersion: 2, now: "2026-12-20T00:00:00Z" };
  assert.equal(esign.signingAccessDecision(req).allowed, true);
  assert.equal(esign.signingAccessDecision({ ...req, recipientEmail: "other@example.com" }).allowed, false);
  assert.equal(esign.signingAccessDecision({ ...req, entity: "Entity 2" }).allowed, false);
  assert.equal(esign.signingAccessDecision({ ...req, documentVersion: 1 }).allowed, false);
  assert.equal(esign.signingAccessDecision({ ...req, envelope: { ...envelope, replacedByVersion: 3 } }).allowed, false);
  assert.equal(esign.signingAccessDecision({ ...req, envelope: { ...envelope, revokedAt: "2026-12-20T01:00:00Z" } }).allowed, false);
  assert.equal(esign.signingAccessDecision({ ...req, now: "2026-12-27T00:00:00Z" }).allowed, false);
  assert.equal(esign.signingAccessDecision({ ...req, envelope: { ...envelope, status: "Signed" } }).allowed, false);
  const artifact = new TextEncoder().encode("signed pdf bytes");
  const receipt = esign.esignCompletionReceipt({
    envelopeId: "env-1", signerEmail: "signer@example.com", consentAt: "2026-12-20T10:00:00Z",
    documentVersion: 2, artifactBytes: artifact,
  });
  assert.equal(esign.verifyEsignCompletionReceipt(receipt, { signerEmail: "signer@example.com", consentAt: "2026-12-20T10:00:00Z", artifactBytes: artifact }).ok, true);
  assert.equal(esign.verifyEsignCompletionReceipt(receipt, { signerEmail: "signer@example.com", consentAt: "2026-12-20T10:00:00Z", artifactBytes: new TextEncoder().encode("swapped") }).ok, false);
  const record = { entity: "Entity 1", clientId: "client-1", approvedForPortal: true };
  assert.equal(esign.portalRecordVisible({ record, entity: "Entity 1", clientId: "client-1" }), true);
  assert.equal(esign.portalRecordVisible({ record, entity: "Entity 1", clientId: "client-2" }), false);
  assert.equal(esign.portalRecordVisible({ record: { ...record, privateNote: true }, entity: "Entity 1", clientId: "client-1" }), false);
  assert.equal(esign.portalRecordVisible({ record: { ...record, approvedForPortal: false }, entity: "Entity 1", clientId: "client-1" }), false);
});

// ---- 30 automation -----------------------------------------------------------------

test("30 delivery receipts dedupe, opt-out and revoke block, unknown reconciles, context redacted", () => {
  const base = { receipts: [], destinationKey: "dest-1", optedOut: false, now: "2026-12-20T10:00:00Z", externalSendsEnabled: true };
  assert.equal(outbox.deliveryReceiptDecision(base).send, true);
  assert.equal(outbox.deliveryReceiptDecision({ ...base, externalSendsEnabled: false }).send, false);
  assert.equal(outbox.deliveryReceiptDecision({ ...base, optedOut: true }).send, false);
  assert.equal(outbox.deliveryReceiptDecision({ ...base, connectionRevoked: true }).send, false);
  assert.equal(outbox.deliveryReceiptDecision({ ...base, tokenExpiresAt: "2026-12-20T10:00:00Z" }).send, false);
  const accepted = [{ destinationKey: "dest-1", providerReceiptId: "p1", status: "accepted", at: "t" }];
  const retry = outbox.deliveryReceiptDecision({ ...base, receipts: accepted });
  assert.deepEqual([retry.send, retry.duplicate], [false, true]);
  const unknown = outbox.deliveryReceiptDecision({ ...base, receipts: [{ ...accepted[0], status: "unknown" }] });
  assert.deepEqual([unknown.send, unknown.reconcile], [false, true]);
  const failed = outbox.deliveryReceiptDecision({ ...base, receipts: [{ ...accepted[0], status: "failed" }] });
  assert.equal(failed.send, true);
  const ctx = outbox.redactDeliveryContext({ destination: "person@example.com", error: "timeout after 30s token=abc", provider: "sandbox" });
  assert.equal(ctx.errorClass, "timeout");
  assert.doesNotMatch(JSON.stringify(ctx), /person@example|abc/);
});

// ---- 31 catalog ----------------------------------------------------------------------

test("31 catalog counts only proven modules; packs are configuration only", () => {
  const summary = catalog.catalogProofSummary();
  assert.equal(summary.catalogEntries, 14);
  assert.equal(summary.provenAvailable + summary.preview, 14);
  assert.ok(summary.provenAvailable >= 10);
  const unproven = catalog.capabilityProofStatus({
    moduleId: "x", label: "X", owner: "", launchState: "available", route: "",
    dataFootprint: "", permissionTests: [], uiProof: "", backupCoverage: "",
  });
  assert.deepEqual([unproven.proven, unproven.countsAsDelivered, unproven.label], [false, false, "preview"]);
  assert.equal(catalog.verticalPackCheck({ templateId: "service-business", configKeys: ["modules", "roles"] }).ok, true);
  assert.equal(catalog.verticalPackCheck({ templateId: "agency", configKeys: [], customerRows: [{ id: 1 }] }).ok, false);
  assert.equal(catalog.verticalPackCheck({ templateId: "agency", configKeys: ["apiKey"] }).ok, false);
  assert.equal(catalog.verticalPackCheck({ templateId: "agency", configKeys: [], foreignIds: ["other-1"] }).ok, false);
  for (const pack of catalog.LOADABLE_CONFIGURATIONS) {
    assert.equal(catalog.verticalPackCheck({ templateId: pack.templateId, configKeys: ["modules"] }).ok, true);
  }
});

test("PR65 Drive quota rejection deletes orphaned uploaded objects", () => {
  for (const rel of ["src/app/api/drive/route.ts", "src/app/api/drive/upload/route.ts"]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.equal((src.match(/deleteFromStorage\(storageName\)\.catch/g) || []).length, 2, rel + " cleans new-file and version orphans");
    assert.ok((src.match(/isDriveStorageReferenced\(db, storageName\)/g) || []).length >= 2, rel + " preserves committed objects on duplicate races");
  }
});
