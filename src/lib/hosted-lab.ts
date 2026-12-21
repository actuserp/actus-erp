// Hosted lab H01-H08 (Dec 16, 2026). Local synthetic only.
// One codebase, two editions. Self-hosted makes zero platform calls.
// Hosted pilot model: separate installation per unrelated customer,
// platform stores only lifecycle, billing, aggregate usage, support
// metadata. No purchases, public deploy, real charges, or live data
// in this module. All functions are deterministic and testable.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isHostedDeployment } from "./deployment";
import { HOSTED_PLANS, type HostedPlan } from "./referrals";

export const HOSTED_LAB_ONLY = true;
export const SUPPORT_GRANT_DEFAULT_MINUTES = 30;
export const REFERRAL_PAYOUTS_ENABLED = false;
export const PLAN_PRICES_CENTS: Record<HostedPlan, number> = {
  "small-business": HOSTED_PLANS["small-business"].monthlyCents,
  medium: HOSTED_PLANS.medium.monthlyCents,
  enterprise: HOSTED_PLANS.enterprise.monthlyCents,
};

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const fingerprint = (s: string) => hash(s).slice(0, 12);

// H01 deployment modes -------------------------------------------------
export type DeploymentMode = "self-hosted" | "hosted-lab" | "hosted";
export type InstallationConfig = {
  mode: DeploymentMode; instanceId: string; environment: "local" | "lab" | "production";
  origin: string; platformEndpoint: string; releaseDigest: string; schemaLevel: number;
};
export function resolveInstallationConfig(env: Record<string, string | undefined> = process.env): { ok: boolean; config: InstallationConfig; errors: string[]; diagnostic: string } {
  const hosted = isHostedDeployment(env as NodeJS.ProcessEnv);
  const lab = env.ACTUS_HOSTED_LAB === "1" || env.ACTUS_HOSTED_LAB === "true";
  const mode: DeploymentMode = lab ? "hosted-lab" : hosted ? "hosted" : "self-hosted";
  const config: InstallationConfig = {
    mode,
    instanceId: env.ACTUS_INSTANCE_ID ?? (mode === "self-hosted" ? "self-hosted-local" : ""),
    environment: mode === "hosted" ? "production" : mode === "hosted-lab" ? "lab" : "local",
    origin: env.ACTUS_ORIGIN ?? "http://localhost:3000",
    platformEndpoint: env.ACTUS_PLATFORM_ENDPOINT ?? "",
    releaseDigest: env.ACTUS_RELEASE_DIGEST ?? "",
    schemaLevel: Number(env.ACTUS_SCHEMA_LEVEL ?? 41),
  };
  const errors: string[] = [];
  if (mode !== "self-hosted") {
    if (!/^[a-z0-9][a-z0-9-]{7,}$/.test(config.instanceId)) errors.push("hosted instance id missing or invalid");
    if (!config.releaseDigest) errors.push("hosted release manifest digest missing");
    if (!config.platformEndpoint) errors.push("hosted platform endpoint missing");
    if (mode === "hosted-lab" && config.environment === "production") errors.push("lab must not declare production");
    if (/actus-erp|bpic|murphy/i.test(config.instanceId)) errors.push("instance id must be random, not a business name");
  }
  if (config.origin && !/^https?:\/\//.test(config.origin)) errors.push("origin must be http(s)");
  const diagnostic = `mode=${mode} instance=${fingerprint(config.instanceId || "none")} schema=${config.schemaLevel} errors=${errors.length}`;
  return { ok: errors.length === 0, config, errors, diagnostic };
}
export type Entitlement = { instanceId: string; plan: HostedPlan | "founders"; state: string; expiresAt: string; signature: string };
export function signEntitlement(e: Omit<Entitlement, "signature">, key: string): Entitlement {
  const body = [e.instanceId, e.plan, e.state, e.expiresAt].join("|");
  return { ...e, signature: createHmac("sha256", key).update(body).digest("hex") };
}
export function verifyEntitlement(e: Entitlement, key: string, now = new Date()): { ok: boolean; reason: string; exportAllowed: boolean; privilegedAllowed: boolean } {
  const expected = signEntitlement(e, key).signature;
  const okSig = e.signature.length === expected.length && timingSafeEqual(Buffer.from(e.signature), Buffer.from(expected));
  if (!okSig) return { ok: false, reason: "bad signature", exportAllowed: true, privilegedAllowed: false };
  if (new Date(e.expiresAt).getTime() < now.getTime()) return { ok: false, reason: "snapshot expired, outage policy: export stays open, new privileged actions pause", exportAllowed: true, privilegedAllowed: false };
  return { ok: true, reason: "valid", exportAllowed: true, privilegedAllowed: e.state === "active" || e.state === "trialing" };
}
export function hostedAdapter(mode: DeploymentMode) {
  let calls = 0;
  const call = async <T>(v: T) => { if (mode !== "self-hosted") calls += 1; return v; };
  return {
    calls: () => calls,
    readEntitlement: () => call(null as Entitlement | null),
    enqueueUsage: (_e: unknown) => call({ queued: mode !== "self-hosted" }),
    checkSupportGrant: (_id: string) => call(false),
    reportRelease: (_d: string) => call({ reported: mode !== "self-hosted" }),
  };
}
export function doctorHostedCheck(env: Record<string, string | undefined> = process.env, lastBackupAgeHours: number | null = null) {
  const r = resolveInstallationConfig(env);
  return { ok: r.ok && (lastBackupAgeHours === null || lastBackupAgeHours <= 24), detail: `${r.diagnostic} backupAge=${lastBackupAgeHours ?? "unknown"}h`, errors: r.errors };
}

// H02 provisioning -----------------------------------------------------
export const LIFECYCLE = ["requested", "provisioning", "checking", "ready", "active", "suspended", "exporting", "closed"] as const;
export type Lifecycle = typeof LIFECYCLE[number];
export type Installation = { id: string; requestId: string; state: Lifecycle; phase: string; region: string; releaseDigest: string; schemaLevel: number; providerRefs: Record<string, string>; ownerEmail: string; history: { at: string; actor: string; from: string; to: string; reason: string }[]; synthetic: true };
export function provisionDryRun(input: { requestId: string; region?: string; ownerEmail: string }) {
  return { synthetic: true, externalChanges: [] as string[], proposed: ["app project (synthetic)", "database project (synthetic)", "auth population (synthetic)", "file store (synthetic)"], monthlyCostEstimateCents: 0, region: input.region ?? "local-lab", origin: "http://localhost:3000", firstOwner: input.ownerEmail, requiresSeparateApply: true };
}
export function createInstallation(input: { requestId: string; ownerEmail: string; region?: string; releaseDigest?: string }): Installation {
  return { id: `inst-${hash(input.requestId).slice(0, 16)}`, requestId: input.requestId, state: "requested", phase: "requested", region: input.region ?? "local-lab", releaseDigest: input.releaseDigest ?? "lab-digest", schemaLevel: 41, providerRefs: {}, ownerEmail: input.ownerEmail, history: [], synthetic: true };
}
export function advanceProvisioning(inst: Installation, opts: { actor: string; failAt?: string; at?: string }): Installation {
  const phases = ["database", "auth", "storage", "migrations", "owner-bootstrap", "health", "first-backup"];
  const next = structuredClone(inst);
  if (next.state === "requested") transition(next, "provisioning", opts);
  for (const phase of phases) {
    if (next.providerRefs[phase]) continue; // resume: never duplicate
    if (opts.failAt === phase) { next.phase = phase; next.history.push({ at: opts.at ?? "2026-12-16T00:00:00Z", actor: opts.actor, from: next.state, to: next.state, reason: `failed at ${phase}, resumable` }); return next; }
    next.providerRefs[phase] = `${phase}-${fingerprint(next.id + phase)}`;
    next.phase = phase;
  }
  transition(next, "checking", opts); transition(next, "ready", opts); transition(next, "active", opts);
  return next;
}
function transition(inst: Installation, to: Lifecycle, opts: { actor: string; at?: string }) {
  inst.history.push({ at: opts.at ?? "2026-12-16T00:00:00Z", actor: opts.actor, from: inst.state, to, reason: "synthetic lab" });
  inst.state = to;
}
export function ownerInvite(inst: Installation, email: string, now = new Date()) {
  const token = hash(inst.id + email + now.toISOString()).slice(0, 32);
  return { tokenHash: hash(token), email, expiresAt: new Date(now.getTime() + 86400000).toISOString(), singleUse: true, ownerOnly: email === inst.ownerEmail };
}
export function promoteRelease(inst: Installation, digest: string, smokeOk: boolean) {
  if (!smokeOk) return { promoted: false, current: inst.releaseDigest, rollback: inst.releaseDigest, reason: "smoke failed, last compatible kept" };
  return { promoted: true, current: digest, rollback: inst.releaseDigest, reason: "one lab first, queue prevents fleet-wide upgrade" };
}

// H03 isolation + support ---------------------------------------------
export type LabRecord = { installationId: string; entity: string; location: string; id: string; title: string };
export function scopedRecords(records: LabRecord[], scope: { installationId: string; entities: string[]; locations?: string[] }) {
  return records.filter(r => r.installationId === scope.installationId && scope.entities.includes(r.entity) && (!scope.locations?.length || scope.locations.includes(r.location)));
}
export function operatorConsoleView(inst: Installation, usage: Record<string, number> = {}) {
  return { installation: fingerprint(inst.id), state: inst.state, release: inst.releaseDigest, schema: inst.schemaLevel, usage, backupAgeHours: null as number | null, customerRecords: undefined };
}
export type SupportGrant = { id: string; installationId: string; approver: string; supportIdentity: string; reason: string; caseId: string; resources: string[]; actions: string[]; approvedAt: string; expiresAt: string; revokedAt: string };
export function createSupportGrant(input: Omit<SupportGrant, "id" | "expiresAt" | "revokedAt"> & { minutes?: number }): SupportGrant {
  const mins = Math.max(1, Math.min(input.minutes ?? SUPPORT_GRANT_DEFAULT_MINUTES, SUPPORT_GRANT_DEFAULT_MINUTES));
  return { ...input, id: `grant-${hash(input.installationId + input.caseId + input.approvedAt).slice(0, 12)}`, expiresAt: new Date(new Date(input.approvedAt).getTime() + mins * 60000).toISOString(), revokedAt: "" };
}
export function checkSupportAccess(grant: SupportGrant | null, req: { installationId: string; resource: string; action: string; at: string; supportIdentity: string }) {
  const deny = (reason: string) => ({ allowed: false, reason, discloseExistence: false, audit: { at: req.at, resource: req.resource, action: req.action, result: "denied" } });
  if (!grant) return deny("no customer-approved grant");
  if (grant.revokedAt) return deny("revoked");
  const at = Date.parse(req.at), start = Date.parse(grant.approvedAt), expiry = Date.parse(grant.expiresAt);
  if (!Number.isFinite(at) || !Number.isFinite(start) || !Number.isFinite(expiry)) return deny("invalid timestamp");
  if (expiry - start > SUPPORT_GRANT_DEFAULT_MINUTES * 60000 || expiry <= start) return deny("grant window exceeds 30 minutes");
  if (at < start) return deny("not yet approved");
  if (at >= expiry) return deny("expired");
  if (grant.installationId !== req.installationId || grant.supportIdentity !== req.supportIdentity) return deny("scope mismatch");
  if (!grant.resources.includes(req.resource) || !grant.actions.includes(req.action)) return deny("out of scope");
  if (/credential|export|impersonat/i.test(req.resource + req.action)) return deny("excluded action");
  return { allowed: true, reason: "customer approved, in scope, in time", discloseExistence: false, audit: { at: req.at, resource: req.resource, action: req.action, result: "allowed" } };
}

// H04 backup / recover / leave ----------------------------------------
export const BACKUP_COVERAGE = ["application tables", "auth identity mapping", "object bytes + manifest checksums", "templates", "settings", "roles", "widget versions", "active runs", "accounting", "audit", "credential references (reconnect, never values)"] as const;
export function restoreRehearsal(input: { source: string; target: string; objects: { name: string; checksum: string; present: boolean; restoredBytes?: Uint8Array; size?: number }[]; passphraseOk: boolean; startedAt: string; finishedAt: string; otherInstallationChanged: boolean; duplicateDeliveries?: number }) {
  const missing = input.objects.filter(o => !o.present).map(o => o.name);
  const invalid = input.objects.filter(o => o.present && (
    !o.restoredBytes || !o.checksum || !o.name.trim() ||
    (o.size !== undefined && o.size !== o.restoredBytes.byteLength) ||
    createHash("sha256").update(o.restoredBytes).digest("hex") !== o.checksum.toLowerCase()
  )).map(o => o.name);
  const minutes = Math.round((new Date(input.finishedAt).getTime() - new Date(input.startedAt).getTime()) / 60000);
  const ok = input.passphraseOk && missing.length === 0 && invalid.length === 0 &&
    input.objects.length > 0 && new Set(input.objects.map(o => o.name)).size === input.objects.length &&
    Number.isFinite(minutes) && minutes >= 0 && !input.otherInstallationChanged &&
    !!input.source.trim() && !!input.target.trim() && input.source.trim() !== input.target.trim() &&
    input.duplicateDeliveries === 0;
  return { ok, partial: !ok, missing, invalid, recoveryMinutes: minutes, rpoHoursTarget: 24, rtoHoursTarget: 4, sideEffectsDisabled: ["email", "billing", "posting", "bank sync", "scheduled actions"], duplicateOutboxPrevented: input.duplicateDeliveries === 0, label: ok ? "successful" : "partial, not successful" };
}
export function offboardingPreview(inst: Installation) {
  return { installation: fingerprint(inst.id), exportIncludes: ["records", "files", "indexes", "audit history"], revoke: ["integration grants", "support grants", "platform entitlement"], deletion: "separately authorized only", retentionHold: "documented before deletion", subscriptionLedgerSeparate: true };
}

// H05 subscriptions sandbox -------------------------------------------
export type BillingEvent = { provider: "sandbox"; accountId?: string; refundId?: string; cumulativeRefund?: boolean; eventId: string; type: string; subscriptionId: string; installationId: string; plan: HostedPlan; invoiceId: string; amountCents: number; at: string };
export function applyBillingEvents(events: BillingEvent[]) {
  const seen = new Set<string>(); const invoices = new Set<string>();
  const refunded = new Map<string, number>();
  let state = "none"; let plan: HostedPlan | null = null; const ledger: { invoiceId: string; amountCents: number; kind: string }[] = []; const entitlements: string[] = [];
  const sorted = [...events].sort((a, b) => a.at.localeCompare(b.at));
  for (const e of sorted) {
    const scope = [e.provider, e.accountId ?? "", e.installationId];
    const delivery = JSON.stringify([...scope, e.eventId]);
    if (seen.has(delivery)) continue;
    seen.add(delivery);
    const invoice = JSON.stringify([...scope, e.invoiceId]);
    const isRefund = e.type === "charge.refunded";
    const posting = JSON.stringify([invoice, e.type, isRefund ? e.refundId || e.eventId : ""]);
    if (invoices.has(posting)) continue;
    const prev = state;
    if (e.type === "checkout.completed" || e.type === "invoice.paid") state = "active";
    else if (e.type === "invoice.payment_failed") state = "past_due_grace";
    else if (e.type === "customer.subscription.deleted") state = "canceled_export_open";
    else if (e.type === "charge.refunded") state = "refunded_review";
    else if (e.type === "charge.dispute.created") state = "disputed_review";
    plan = e.plan;
    if (e.type === "invoice.paid" || isRefund) {
      invoices.add(posting);
      const previous = refunded.get(invoice) ?? 0;
      const refund = Math.max(0, Math.abs(e.amountCents) - (e.cumulativeRefund ? previous : 0));
      if (isRefund) refunded.set(invoice, previous + refund);
      if (!isRefund || refund) ledger.push({ invoiceId: e.invoiceId, amountCents: isRefund ? -refund : e.amountCents, kind: e.type });
    }
    if (state !== prev) entitlements.push(`${prev}->${state}`);
  }
  return { state, plan, monthlyCents: plan ? PLAN_PRICES_CENTS[plan] : 0, ledger, entitlements, dataDeleted: false, tenantLedgerPosted: false, sandboxOnly: true };
}

// H06 metering ---------------------------------------------------------
export type UsageEvent = { installationId: string; metric: string; quantity: number; unit: string; period: string; source: string; eventKey: string; correctionOf?: string };
export function aggregateUsage(events: UsageEvent[], allowances: Record<string, number> = {}) {
  const seen = new Set<string>(); const totals: Record<string, number> = {}; const alerts: string[] = []; const alerted = new Set<string>();
  for (const e of events) {
    const key = `${e.installationId}:${e.metric}:${e.period}`;
    const dedupe = `${key}:${e.eventKey}`;
    if (!e.eventKey || seen.has(dedupe)) continue; seen.add(dedupe);
    totals[key] = (totals[key] ?? 0) + e.quantity;
    const allow = allowances[e.metric];
    if (allow) for (const pct of [70, 90, 100]) {
      const akey = `${key}:${pct}`;
      if (totals[key] >= allow * pct / 100 && !alerted.has(akey)) { alerted.add(akey); alerts.push(`${e.metric} crossed ${pct}% in ${e.period}, investigate, no silent upgrade`); }
    }
  }
  return { totals, alerts, seatsOrLocationsMetered: false, estimatesLabeled: true };
}
export function contributionCents(revenueCents: number, infraCents: number, supportCents: number, referralCents: number) {
  return revenueCents - infraCents - supportCents - referralCents;
}

// H07 referral ledger --------------------------------------------------
export function referralAccrual(input: { subscriptionId: string; invoiceId: string; invoiceLine: string; paidCents: number; termsVersion: string; selfReferral?: boolean }) {
  if (input.selfReferral) return { accruedCents: 0, key: "", status: "rejected_self_referral", payoutPossible: false };
  const key = hash([input.subscriptionId, input.invoiceId, input.invoiceLine, input.termsVersion].join("|"));
  return { accruedCents: Math.round(input.paidCents * 0.2), key, status: "pending", basis: "20% of eligible paid recurring revenue, rounded to cent", payoutPossible: REFERRAL_PAYOUTS_ENABLED };
}
export function referralStatement(entries: { status: string; cents: number }[]) {
  const sum = (s: string) => entries.filter(e => e.status === s).reduce((a, e) => a + e.cents, 0);
  return { pending: sum("pending"), approved: sum("approved"), reversed: sum("reversed"), paid: sum("paid"), payoutPossible: false, customerOperationsExposed: false };
}

// H08 pilot decision ---------------------------------------------------
/** The rehearsal receipts a paid pilot gate must see, however the
 *  checklist booleans read: isolation and recovery actually run
 *  across two distinct installations, bound to one release, fresh,
 *  and untampered (validated with the item 32 receipts below). */
export type PilotRehearsalEvidence = {
  receipts: PilotEvidenceReceipt[];
  releaseDigest: string;
  installationPair: string;
  now: string;
  maxAgeDays?: number;
};
export function pilotDecision(
  evidence: Record<string, boolean>,
  costs: { perInstallationCents: number | null },
  rehearsal?: PilotRehearsalEvidence | null
) {
  const required = ["onboarding", "staffingTransfer", "constraintIntervention", "privateWidget", "teamApproval", "subscriptionCycle", "scopedSupport", "partialOutage", "upgrade", "singleCustomerRestore", "export", "simulatedCancellation", "secondPersonRecovery", "termsReviewed", "privacyReviewed"];
  const rehearsalMissing: string[] = [];
  if (!rehearsal) {
    // Fail closed: asserted booleans alone never open the gate.
    rehearsalMissing.push("two-installation isolation and recovery rehearsal evidence");
  } else {
    rehearsalMissing.push(...receiptRequirements(rehearsal).blockers);
  }
  const missing = [...required.filter(k => evidence[k] !== true), ...rehearsalMissing];
  const cost = costs.perInstallationCents;
  const go = missing.length === 0 && cost !== null && Number.isSafeInteger(cost) && cost >= 0;
  return { decision: go ? "ready for Brendan explicit go/no-go" : "no-go, keep private lab", missing, rehearsalMissing, costPerInstallationCents: costs.perInstallationCents, invitingPayingCustomers: false, note: "May 20 is a decision date. Brendan explicit decision required before inviting paying customers." };
}
export function syntheticLabSummary() {
  const north = advanceProvisioning(createInstallation({ requestId: "north-lab", ownerEmail: "owner@north.example" }), { actor: "lab" });
  const south = advanceProvisioning(createInstallation({ requestId: "south-lab", ownerEmail: "owner@south.example" }), { actor: "lab" });
  return { synthetic: true, installations: [operatorConsoleView(north), operatorConsoleView(south)], plans: PLAN_PRICES_CENTS, payoutsEnabled: false, realCharges: false, publicDeploy: false };
}

// A-plan hosted guards 11-17 and 32 (Dec 20, 2026). Code guards only:
// no paid resource, provider call, or customer invitation happens here.

/** 13: support access is fail-closed on the audit log. The receipt is
 * appended before access is granted; a throwing or refusing sink
 * denies even an otherwise valid grant. Receipts carry no reason,
 * case text, or customer content. */
export async function authorizeSupportAccess(
  grant: SupportGrant | null,
  req: { installationId: string; resource: string; action: string; at: string; supportIdentity: string },
  appendLog: (receipt: Record<string, string>) => Promise<boolean> | boolean
) {
  const decision = checkSupportAccess(grant, req);
  const receipt = {
    at: req.at,
    installation: fingerprint(req.installationId),
    support: fingerprint(req.supportIdentity),
    resource: req.resource,
    action: req.action,
    result: decision.allowed ? "allowed" : "denied",
    grant: grant ? fingerprint(grant.id) : "none",
  };
  let logged = false;
  try { logged = (await appendLog(receipt)) === true; } catch { logged = false; }
  if (!logged) return { allowed: false, reason: "support log unavailable, access denied", logged: false, receipt };
  return { allowed: decision.allowed, reason: decision.reason, logged: true, receipt };
}

/** 11: two installations must share no provider binding, domain, or
 * credential fingerprint. Shared values are reported by fingerprint
 * only, never by value. */
export function validateInstallationBindings(
  installations: { id: string; providerRefs: Record<string, string>; domain?: string; credentialFingerprints?: string[] }[]
) {
  const seen = new Map<string, string>();
  const conflicts: { kind: string; fingerprint: string; installations: string[] }[] = [];
  const claim = (kind: string, value: string, id: string) => {
    value = value.trim();
    if (!value) return;
    const key = `${kind}:${value}`;
    const prior = seen.get(key);
    if (prior && prior !== id) conflicts.push({ kind, fingerprint: fingerprint(value), installations: [prior, id] });
    else seen.set(key, id);
  };
  const ids = new Set<string>();
  for (const inst of installations) {
    if (ids.has(inst.id)) conflicts.push({ kind: "installation-id", fingerprint: fingerprint(inst.id), installations: [inst.id, inst.id] });
    ids.add(inst.id);
    for (const [phase, ref] of Object.entries(inst.providerRefs)) claim(`provider:${phase}`, ref, inst.id);
    claim("domain", (inst.domain ?? "").trim().toLowerCase().replace(/\.$/, ""), inst.id);
    for (const fp of inst.credentialFingerprints ?? []) claim("credential", fp, inst.id);
  }
  const incomplete = installations.length < 2 || installations.some(i =>
    !i.id.trim() || !i.domain?.trim() || !i.providerRefs.database?.trim() ||
    !i.providerRefs.storage?.trim() || !i.credentialFingerprints?.length ||
    i.credentialFingerprints.some(fp => !fp.trim()));
  return { ok: !incomplete && conflicts.length === 0, conflicts, incomplete };
}

/** 12: a backup manifest digest binds names, sizes, and object
 * digests in sorted order, so a swapped or truncated object changes
 * the manifest even when the file list looks the same. */
export function backupManifestDigest(objects: { name: string; size: number; sha256: string }[]): string {
  const lines = [...objects]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((o) => `${o.name}|${o.size}|${o.sha256.toLowerCase()}`);
  return hash(lines.join("\n"));
}
export function verifyBackupManifest(
  objects: { name: string; size: number; sha256: string }[],
  expectedDigest: string
) {
  const names = objects.map((o) => o.name);
  const wellFormed = objects.length > 0 && new Set(names).size === names.length &&
    objects.every((o) => o.name.trim() && Number.isSafeInteger(o.size) && o.size >= 0 && /^[0-9a-f]{64}$/i.test(o.sha256));
  const digest = backupManifestDigest(objects);
  return { ok: wellFormed && digest === expectedDigest.toLowerCase(), digest, objects: objects.length };
}

/** 14: threshold alerts from installation-scoped metrics. Payloads
 * and customer content are never copied into an alert. */
export function evaluateHostedAlerts(input: {
  installationId: string;
  at: string;
  now?: string;
  metrics: { backupAgeHours?: number | null; outboxAgeMinutes?: number | null; errorRatePct?: number | null; failedLogins?: number | null; storageFailures?: number | null; billingLagHours?: number | null };
  thresholds?: Partial<Record<string, number>>;
}) {
  const limits: Record<string, number> = {
    backupAgeHours: 24, outboxAgeMinutes: 15, errorRatePct: 5,
    failedLogins: 20, storageFailures: 1, billingLagHours: 24,
    ...(input.thresholds ?? {}),
  };
  const alerts: { metric: string; value: number; limit: number; installation: string; at: string; runbook: string }[] = [];
  for (const [metric, value] of Object.entries(input.metrics)) {
    if (value == null || !Number.isFinite(value)) continue;
    const limit = limits[metric];
    if (limit !== undefined && value > limit) {
      alerts.push({ metric, value, limit, installation: fingerprint(input.installationId), at: input.at, runbook: `hosted-${metric}` });
    }
  }
  const missing = Object.keys(limits).filter(key => {
    const value = input.metrics[key as keyof typeof input.metrics];
    return value == null || !Number.isFinite(value) || value < 0 ||
      !Number.isFinite(limits[key]) || limits[key] < 0;
  });
  const sample = Date.parse(input.at);
  const age = Date.parse(input.now ?? new Date().toISOString()) - sample;
  const stale = !Number.isFinite(age) || age < 0 || age > 5 * 60_000;
  const status = alerts.length ? "unhealthy" : stale || missing.length || !input.installationId.trim() ? "unknown" : "healthy";
  return { alerts, missing, stale, status, healthy: status === "healthy" };
}

/** 15: canary promotion and rollback decision. A failed canary, a
 * destructive migration inside the rollback window, or a missing
 * restore point each block promotion; rollback repoints to the prior
 * artifact and never deletes queued work. */
export function releaseRolloutDecision(input: {
  currentDigest: string; candidateDigest: string; canarySmokeOk: boolean;
  restorePointVerified: boolean; destructiveMigration: boolean; rollbackWindowOpen: boolean;
}) {
  const blockers: string[] = [];
  if (!input.candidateDigest || input.candidateDigest === input.currentDigest) blockers.push("candidate digest missing or unchanged");
  if (!input.canarySmokeOk) blockers.push("canary smoke failed");
  if (!input.restorePointVerified) blockers.push("no verified restore point");
  if (input.destructiveMigration && input.rollbackWindowOpen) blockers.push("destructive migration inside rollback window");
  const promote = blockers.length === 0;
  return {
    promote,
    activeDigest: promote ? input.candidateDigest : input.currentDigest,
    rollbackDigest: input.currentDigest,
    blockers,
    queuedWorkPreserved: true,
    fleetWide: false,
  };
}

/** 16: billing state to entitlement. Grace and cancellation keep
 * export open and data intact; only active or trialing unlocks
 * privileged hosted actions. */
export function entitlementForBillingState(state: string) {
  const active = state === "active" || state === "trialing";
  return {
    privilegedAllowed: active,
    readOnly: state === "past_due_grace" || state === "canceled_export_open" || state === "refunded_review" || state === "disputed_review",
    exportAllowed: true,
    dataDeleted: false,
    tenantLedgerPosted: false,
  };
}

/** 17: referral reversal on refund, capped at the original accrual,
 * payouts still off. A full refund reverses the full accrual. */
export function referralReversalCents(input: { accruedCents: number; paidCents: number; refundedCents: number }) {
  if (input.paidCents <= 0 || input.accruedCents <= 0) return { reversedCents: 0, payoutPossible: false };
  const share = Math.min(1, Math.max(0, input.refundedCents) / input.paidCents);
  return { reversedCents: Math.min(input.accruedCents, Math.round(input.accruedCents * share)), payoutPossible: false };
}

/** 32: pilot evidence is dated receipts bound to one release, one
 * installation pair, one operator, and artifact hashes. Each receipt
 * carries a digest over its own fields; a removed, stale, mismatched,
 * or tampered receipt returns the decision to blocked. Asserted
 * booleans alone never pass. */
export const PILOT_EVIDENCE_KINDS = [
  "isolation", "recovery", "support-log", "alerts", "rollback",
  "billing-reconciliation", "export", "onboarding",
] as const;
export type PilotEvidenceReceipt = {
  kind: string; releaseDigest: string; installationPair: string;
  operator: string; artifactHash: string; at: string; digest: string;
};
export function pilotEvidenceDigest(r: Omit<PilotEvidenceReceipt, "digest">): string {
  return hash([r.kind, r.releaseDigest, r.installationPair, r.operator, r.artifactHash, r.at].join("|"));
}
/** A rehearsal pair must name two distinct installations
 *  ("north+south"); one installation, the same one twice, or a
 *  blank side is not two-installation evidence. */
export function parseInstallationPair(pair: string): [string, string] | null {
  const parts = pair.split("+").map((p) => p.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1] || parts[0] === parts[1]) return null;
  return [parts[0], parts[1]];
}
function validPilotReceipts(input: PilotRehearsalEvidence) {
  const now = Date.parse(input.now);
  const maxAgeMs = (input.maxAgeDays ?? 30) * 86400000;
  const pairOk = parseInstallationPair(input.installationPair) !== null;
  const valid = new Map<string, PilotEvidenceReceipt>();
  const rejected: string[] = [];
  for (const r of input.receipts) {
    const at = Date.parse(r.at);
    const ok = pairOk && (PILOT_EVIDENCE_KINDS as readonly string[]).includes(r.kind) &&
      r.releaseDigest === input.releaseDigest &&
      r.installationPair === input.installationPair &&
      !!r.operator.trim() && /^[0-9a-f]{16,}$/i.test(r.artifactHash) &&
      Number.isFinite(at) && Number.isFinite(now) && at <= now && now - at <= maxAgeMs &&
      r.digest === pilotEvidenceDigest(r);
    if (ok && !valid.has(r.kind)) valid.set(r.kind, r);
    else rejected.push(r.kind || "unknown");
  }
  return { valid, rejected, pairOk };
}
function receiptRequirements(input: PilotRehearsalEvidence) {
  const { valid, rejected, pairOk } = validPilotReceipts(input);
  const missing = PILOT_EVIDENCE_KINDS.filter(k => !valid.has(k));
  const blockers = missing.map(k => "missing evidence: " + k);
  if (!pairOk) blockers.push("installation pair must name two distinct installations");
  if (!input.releaseDigest.trim()) blockers.push("release digest missing");
  if (rejected.length) blockers.push("invalid or duplicate evidence");
  const isolation = valid.get("isolation");
  const recovery = valid.get("recovery");
  if (isolation && recovery && isolation.artifactHash.toLowerCase() === recovery.artifactHash.toLowerCase()) {
    blockers.push("isolation and recovery rehearsals must be separate artifacts");
  }
  return { valid, rejected, missing, blockers };
}
export function pilotEvidenceDecision(input: {
  receipts: PilotEvidenceReceipt[];
  releaseDigest: string;
  installationPair: string;
  now: string;
  maxAgeDays?: number;
  perInstallationCents: number | null;
  ownerApproved: boolean;
  costsRecorded: boolean;
  privacyReviewed: boolean;
  termsReviewed: boolean;
}) {
  const {valid, rejected, missing, blockers} = receiptRequirements(input);
  if (input.perInstallationCents === null || !Number.isSafeInteger(input.perInstallationCents) || input.perInstallationCents < 0) blockers.push("measured cost missing");
  if (input.costsRecorded !== true) blockers.push("costs not recorded");
  if (input.privacyReviewed !== true) blockers.push("privacy not reviewed");
  if (input.termsReviewed !== true) blockers.push("terms not reviewed");
  if (input.ownerApproved !== true) blockers.push("owner approval missing");
  const ready = blockers.length === 0;
  return {
    decision: ready ? "ready for a limited paid pilot" : "blocked, keep private lab",
    ready,
    missing,
    rejected,
    blockers,
    evidenceDigest: hash([...valid.values()].map((r) => r.digest).sort().join("|")),
    invitingPayingCustomers: false,
  };
}
