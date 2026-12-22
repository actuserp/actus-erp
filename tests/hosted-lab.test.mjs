// H01-H08 hosted lab, local synthetic only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = p => fs.readFileSync(path.join(root, p), "utf8");
const H = await import("../src/lib/hosted-lab.ts");
const backup = await import("../src/lib/backup.ts");

test("H01 self-hosted zero platform calls, hosted mismatch fails closed", async () => {
  const self = H.resolveInstallationConfig({});
  assert.equal(self.ok, true); assert.equal(self.config.mode, "self-hosted");
  const a = H.hostedAdapter("self-hosted");
  await a.readEntitlement(); await a.enqueueUsage({}); await a.reportRelease("x");
  assert.equal(a.calls(), 0);
  const bad = H.resolveInstallationConfig({ ACTUS_HOSTED: "1" });
  assert.equal(bad.ok, false); assert.match(bad.diagnostic, /mode=hosted/);
  assert.doesNotMatch(bad.diagnostic, /secret|password/i);
  const ent = H.signEntitlement({ instanceId: "inst-north", plan: "small-business", state: "active", expiresAt: "2027-01-01T00:00:00Z" }, "lab-key");
  assert.equal(H.verifyEntitlement(ent, "lab-key", new Date("2026-12-16")).privilegedAllowed, true);
  const expired = H.verifyEntitlement(ent, "lab-key", new Date("2027-02-01"));
  assert.equal(expired.exportAllowed, true); assert.equal(expired.privilegedAllowed, false);
});

test("H02 provisioning resumable, no duplicates, dry run no external changes", () => {
  assert.deepEqual(H.provisionDryRun({ requestId: "r1", ownerEmail: "o@example.com" }).externalChanges, []);
  let inst = H.createInstallation({ requestId: "north", ownerEmail: "owner@north.example" });
  inst = H.advanceProvisioning(inst, { actor: "lab", failAt: "storage" });
  assert.equal(inst.phase, "storage"); assert.ok(inst.providerRefs.database);
  const refs = { ...inst.providerRefs };
  inst = H.advanceProvisioning(inst, { actor: "lab" });
  assert.equal(inst.state, "active");
  assert.equal(inst.providerRefs.database, refs.database);
  assert.equal(H.ownerInvite(inst, "other@example.com").ownerOnly, false);
  assert.equal(H.promoteRelease(inst, "new", false).promoted, false);
});

test("H03 North South isolation same entity tags, support grant scope revoke expiry", () => {
  const records = [
    { installationId: "north", entity: "Entity 1", location: "Fort Mill", id: "ORD-1", title: "North" },
    { installationId: "south", entity: "Entity 1", location: "Fort Mill", id: "ORD-1", title: "South" },
  ];
  assert.deepEqual(H.scopedRecords(records, { installationId: "north", entities: ["Entity 1"] }).map(r => r.title), ["North"]);
  const grant = H.createSupportGrant({ installationId: "north", approver: "admin@north.example", supportIdentity: "support@actus.example", reason: "case", caseId: "C1", resources: ["health"], actions: ["read"], approvedAt: "2026-12-16T12:00:00Z" });
  assert.equal(H.checkSupportAccess(null, { installationId: "north", resource: "health", action: "read", at: "2026-12-16T12:05:00Z", supportIdentity: "support@actus.example" }).allowed, false);
  assert.equal(H.checkSupportAccess(grant, { installationId: "north", resource: "health", action: "read", at: "2026-12-16T12:05:00Z", supportIdentity: "support@actus.example" }).allowed, true);
  assert.equal(H.checkSupportAccess(grant, { installationId: "north", resource: "invoices", action: "read", at: "2026-12-16T12:05:00Z", supportIdentity: "support@actus.example" }).discloseExistence, false);
  assert.equal(H.checkSupportAccess({ ...grant, revokedAt: "2026-12-16T12:06:00Z" }, { installationId: "north", resource: "health", action: "read", at: "2026-12-16T12:07:00Z", supportIdentity: "support@actus.example" }).allowed, false);
  assert.equal(H.checkSupportAccess(grant, { installationId: "north", resource: "health", action: "read", at: "2026-12-16T12:31:00Z", supportIdentity: "support@actus.example" }).allowed, false);
  assert.equal(H.operatorConsoleView(H.createInstallation({ requestId: "n", ownerEmail: "o@e.com" })).customerRecords, undefined);
});

test("H04 restore rehearsal partial never successful, offboarding separate deletion", () => {
  const object = {name:"a.pdf", checksum:"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", present:true, size:3, restoredBytes:Buffer.from("abc")};
  const sample = {source:"north", target:"north-replacement", objects:[object], passphraseOk:true, startedAt:"2026-12-16T12:00:00Z", finishedAt:"2026-12-16T13:00:00Z", otherInstallationChanged:false, duplicateDeliveries:0};
  const ok = H.restoreRehearsal(sample);
  for (const change of [{checksum:""}, {restoredBytes:undefined}, {restoredBytes:Buffer.from("bad")}, {size:2}]) {
    assert.equal(H.restoreRehearsal({...sample,objects:[{...object,...change}]}).ok,false);
  }
  assert.equal(H.restoreRehearsal({...sample,duplicateDeliveries:1}).ok,false);
  assert.equal(ok.ok, true); assert.equal(ok.recoveryMinutes, 60);
  const bad = H.restoreRehearsal({ source: "north", target: "north-replacement", objects: [{ name: "a.pdf", checksum: "x", present: false }], passphraseOk: false, startedAt: "2026-12-16T12:00:00Z", finishedAt: "2026-12-16T13:00:00Z", otherInstallationChanged: false });
  assert.equal(bad.label, "partial, not successful");
  assert.match(H.offboardingPreview(H.createInstallation({ requestId: "n", ownerEmail: "o@e.com" })).deletion, /separately authorized/);
});

test("H05 sandbox subscription dedupe out of order, no tenant ledger, no delete", () => {
  const ev = (eventId, type, at, amountCents = 50000) => ({ provider: "sandbox", eventId, type, subscriptionId: "sub1", installationId: "north", plan: "small-business", invoiceId: "inv1", amountCents, at });
  const r = H.applyBillingEvents([ev("e2", "invoice.paid", "2026-12-16T12:01:00Z"), ev("e1", "checkout.completed", "2026-12-16T12:00:00Z"), ev("e2", "invoice.paid", "2026-12-16T12:01:00Z"), ev("e3", "invoice.payment_failed", "2026-12-16T12:02:00Z")]);
  const paid = ev("one","invoice.paid","2026-12-16T12:00:00Z");
  const first = {...ev("two","charge.refunded","2026-12-16T12:01:00Z",12500), refundId:"r1"};
  const second = {...ev("three","charge.refunded","2026-12-16T12:02:00Z",5000), refundId:"r2"};
  for (const last of [second, {...second,cumulativeRefund:true,amountCents:17500}]) {
    const result = H.applyBillingEvents([last, first, paid, first, {...first,eventId:"retry"}]);
    assert.deepEqual(result.ledger.map(row=>row.amountCents), [50000,-12500,-5000]);
    assert.equal(result.ledger.reduce((sum,row)=>sum+row.amountCents,0),32500);
  }
  assert.equal(r.state, "past_due_grace"); assert.equal(r.ledger.length, 1); assert.equal(r.monthlyCents, 50000);
  assert.equal(r.dataDeleted, false); assert.equal(r.tenantLedgerPosted, false);
});

test("H06 metering dedupe corrections thresholds once, no seat meter", () => {
  const e = (eventKey, quantity) => ({ installationId: "north", metric: "storage_bytes", quantity, unit: "bytes", period: "2026-12", source: "lab", eventKey });
  const r = H.aggregateUsage([e("a", 80), e("a", 80), e("b", 30), { ...e("c", -10), correctionOf: "a" }], { storage_bytes: 100 });
  assert.equal(r.totals["north:storage_bytes:2026-12"], 100);
  assert.equal(r.alerts.filter(x => x.includes("70%")).length, 1);
  assert.equal(r.seatsOrLocationsMetered, false);
  assert.equal(H.contributionCents(50000, 5000, 2000, 10000), 33000);
});

test("H07 referral 20 percent idempotent key, reversal statement, payout disabled", () => {
  const a = H.referralAccrual({ subscriptionId: "sub1", invoiceId: "inv1", invoiceLine: "line1", paidCents: 50000, termsVersion: "v1" });
  const b = H.referralAccrual({ subscriptionId: "sub1", invoiceId: "inv1", invoiceLine: "line1", paidCents: 50000, termsVersion: "v1" });
  assert.equal(a.accruedCents, 10000); assert.equal(a.key, b.key); assert.equal(a.payoutPossible, false);
  assert.equal(H.referralAccrual({ subscriptionId: "s", invoiceId: "i", invoiceLine: "l", paidCents: 50000, termsVersion: "v1", selfReferral: true }).accruedCents, 0);
  const st = H.referralStatement([{ status: "pending", cents: 10000 }, { status: "reversed", cents: -10000 }]);
  assert.equal(st.pending, 10000); assert.equal(st.paid, 0); assert.equal(st.payoutPossible, false);
});

test("H08 pilot decision no-go without evidence, never invites automatically", () => {
  const d = H.pilotDecision({}, { perInstallationCents: null });
  assert.match(d.decision, /no-go/); assert.equal(d.invitingPayingCustomers, false);
  const full = Object.fromEntries(["onboarding","staffingTransfer","constraintIntervention","privateWidget","teamApproval","subscriptionCycle","scopedSupport","partialOutage","upgrade","singleCustomerRestore","export","simulatedCancellation","secondPersonRecovery","termsReviewed","privacyReviewed"].map(k => [k, true]));
  // Asserted booleans alone never open the paid pilot gate: with
  // no two-installation isolation and recovery rehearsal evidence
  // the decision stays no-go however complete the checklist is.
  const noRehearsal = H.pilotDecision(full, { perInstallationCents: 5000 });
  assert.match(noRehearsal.decision, /no-go/);
  assert.ok(noRehearsal.missing.some(k => /isolation and recovery rehearsal/.test(k)));
  const receipt = (kind, artifactHash, over = {}) => {
    const r = { kind, releaseDigest: "rel-1", installationPair: "north+south", operator: "op-2", artifactHash, at: "2026-12-19T10:00:00Z", ...over };
    return { ...r, digest: H.pilotEvidenceDigest(r) };
  };
  const rehearsal = {
    receipts: [receipt("isolation", "a".repeat(64)), receipt("recovery", "b".repeat(64))],
    releaseDigest: "rel-1", installationPair: "north+south", now: "2026-12-20T10:00:00Z",
  };
  assert.match(H.pilotDecision(full, { perInstallationCents: 5000 }, rehearsal).decision, /no-go/);
  rehearsal.receipts = H.PILOT_EVIDENCE_KINDS.map((kind,i) => receipt(kind, String(i+1).repeat(64)));
  assert.match(H.pilotDecision(full, { perInstallationCents: 5000 }, rehearsal).decision, /Brendan explicit/);
  for (const kind of H.PILOT_EVIDENCE_KINDS) {
    const partial = {...rehearsal, receipts:rehearsal.receipts.filter(r => r.kind !== kind)};
    assert.match(H.pilotDecision(full, {perInstallationCents:5000}, partial).decision, /no-go/);
  }
  // Missing, stale, tampered, single-installation, or
  // same-artifact rehearsal evidence each fail closed.
  assert.match(H.pilotDecision(full, { perInstallationCents: 5000 }, { ...rehearsal, receipts: rehearsal.receipts.slice(0, 1) }).decision, /no-go/);
  assert.match(H.pilotDecision(full, { perInstallationCents: 5000 }, { ...rehearsal, now: "2027-03-01T10:00:00Z" }).decision, /no-go/);
  const tampered = rehearsal.receipts.map(r => r.kind === "recovery" ? { ...r, artifactHash: "c".repeat(64) } : r);
  assert.match(H.pilotDecision(full, { perInstallationCents: 5000 }, { ...rehearsal, receipts: tampered }).decision, /no-go/);
  const solo = { ...rehearsal, installationPair: "north+north",
    receipts: [receipt("isolation", "a".repeat(64), { installationPair: "north+north" }), receipt("recovery", "b".repeat(64), { installationPair: "north+north" })] };
  assert.match(H.pilotDecision(full, { perInstallationCents: 5000 }, solo).decision, /no-go/);
  const oneArtifact = { ...rehearsal, receipts: [receipt("isolation", "a".repeat(64)), receipt("recovery", "a".repeat(64))] };
  assert.match(H.pilotDecision(full, { perInstallationCents: 5000 }, oneArtifact).decision, /no-go/);
});

test("migration, page, backup coverage, projects untouched in seed", () => {
  const mig = read("supabase/migrations/0041_hosted_lab.sql");
  for (const t of ["hosted_installations", "hosted_support_grants", "hosted_billing_events", "hosted_usage_events", "hosted_referral_accruals", "hosted_pilot_decisions"]) {
    assert.match(mig, new RegExp(t)); assert.ok(backup.BACKUP_TABLES[t], t);
  }
  const page = read("src/app/hosted-lab/page.tsx");
  assert.match(page, /Synthetic only/); assert.match(page, /StandaloneShell/);
  assert.doesNotMatch(page, /Future A|per seat pricing/i);
  // Old backup without hosted tables validates as empty hosted tables.
  const tables = {}; for (const name of Object.keys(backup.BACKUP_TABLES)) if (!name.startsWith("hosted_")) tables[name] = [];
  const v = backup.validateBackup({ version: 2, kind: "actus-backup", exportedAt: "2026-12-16T00:00:00Z", tables });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
});
