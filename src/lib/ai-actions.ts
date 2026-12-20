// A01: each AI action is explainable and permissioned (Dec 16, 2026).
//
// Pure decision core shared by the chatbot, the frozen-step skill
// runner, and proposal review. It never calls a provider and never
// sees a key value: callers pass public key references only.
//
// Rules held here:
// - Provider and model resolve from the business settings plus the
//   frozen step override. A configured key that is gone, a model
//   outside the business allowlist, AI switched off, or no approved
//   skill version pauses visibly with a manual alternative. There
//   is no silent fallback to another key, another business, or the
//   live (unapproved) skill text.
// - Every answer or proposed write carries an explanation envelope:
//   provider reference, model, prompt (skill) version, evidence
//   pointers with an as-of time, missing evidence, owner, affected
//   business, requested action, and a before/after diff. Secret
//   shaped text is redacted before it can be stored or shown.
// - Model output cannot create permissions: a proposal decision is
//   rechecked against the reviewer's current business access,
//   expiry, source revision, and edit state at decision time. A
//   replayed decision is refused, never applied twice.
// - Budgets are checked before a call; cost estimates state their
//   assumptions and can never override insufficient constraint
//   evidence.
// - Self-hosted only: the business supplies its own provider. No
//   hosted provider arrangement is made here.

import { redactSecretText } from "./integration-secrets";

export type AiKeyRef = {
  id: string;
  entityId: string;
  provider: string;
  label: string;
  model: string;
};

export type AiActionSettings = {
  entityId: string;
  approvalMode: "ask" | "act";
  defaultApiKeyId: string;
  chatbotApiKeyId: string;
  aiEnabled: boolean;
  mcpWritesEnabled: boolean;
  /** Comma separated allowed models; empty means any connected model. */
  allowedModels: string;
  /** Per business daily request cap; 0 means no cap configured. */
  dailyRequestBudget: number;
};

export type AiPause = {
  paused: true;
  ok: false;
  reason: string;
  /** What a person can do instead, right now, without AI. */
  manualAlternative: string;
  /** An authorized alternative the caller may offer explicitly. */
  authorizedAlternative: string;
};

export type AiSelection =
  | { paused: false; key: AiKeyRef; model: string; source: "step-override" | "chatbot" | "default" | "explicit" }
  | AiPause;

const MANUAL = "Do this step manually and paste the result for review, or connect a provider for this business in the AI tab, APIs.";

function pause(reason: string, authorizedAlternative = ""): AiPause {
  return { paused: true, ok: false, reason, manualAlternative: MANUAL, authorizedAlternative };
}

export function allowedModelList(allowedModels: string): string[] {
  return String(allowedModels || "").split(",").map((m) => m.trim()).filter(Boolean);
}

/**
 * Resolve which connected key and model one AI action may use.
 * `explicitKeyId` is a person picking a key for this one action;
 * `stepKeyId`/`stepModel` come from the frozen published step.
 * Keys from another business are invisible here, so a key id from
 * another business pauses instead of borrowing that business's key.
 */
export function resolveAiSelection(input: {
  entity: string;
  settings: AiActionSettings;
  keys: AiKeyRef[];
  purpose: "chat" | "step";
  explicitKeyId?: string;
  stepKeyId?: string;
  stepModel?: string;
}): AiSelection {
  const { entity, settings } = input;
  if (!settings.aiEnabled) {
    return pause("AI is turned off for this business. The workflow stays available manually.");
  }
  const own = input.keys.filter((k) => k.entityId === entity);
  let wantedId = "";
  let source: "step-override" | "chatbot" | "default" | "explicit" = "default";
  if (input.explicitKeyId) { wantedId = input.explicitKeyId; source = "explicit"; }
  else if (input.stepKeyId) { wantedId = input.stepKeyId; source = "step-override"; }
  else if (input.purpose === "chat" && settings.chatbotApiKeyId) { wantedId = settings.chatbotApiKeyId; source = "chatbot"; }
  else if (settings.defaultApiKeyId) { wantedId = settings.defaultApiKeyId; source = "default"; }

  if (!wantedId) {
    return pause(
      "No AI provider is configured for this business yet.",
      own.length ? "Pick one of this business's connected keys explicitly for this action." : ""
    );
  }
  const key = own.find((k) => k.id === wantedId);
  if (!key) {
    return pause(
      "The configured AI key for this business is unavailable, so this action is paused. No other key was substituted.",
      own.length ? "An authorized person can pick another of this business's connected keys explicitly." : ""
    );
  }
  const model = (input.stepModel || "").trim() || key.model;
  const allowed = allowedModelList(settings.allowedModels);
  if (allowed.length && !allowed.includes(model)) {
    return pause(`Model "${model}" is not on this business's allowed model list, so this action is paused.`);
  }
  return { paused: false, key, model, source };
}

export type AiEvidence = { dbKey: string; recordId: string; title: string };

export type AiExplanation = {
  provider: string;
  providerKeyId: string;
  providerKeyLabel: string;
  model: string;
  promptVersion: string;
  entity: string;
  owner: string;
  requestedAction: string;
  evidence: AiEvidence[];
  asOf: string;
  missingEvidence: string[];
  grounded: boolean;
  diff: { before: string; after: string; changedLines: number };
  budget: { requestsUsedToday: number; dailyRequestBudget: number; latencyMs: number | null; inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
};

export function redactAiText(value: string): string {
  // Provider key shapes on top of the shared secret redactor.
  return redactSecretText(String(value ?? ""))
    .replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{12,}\b/g, "[redacted]")
    .replace(/\bsk-ant-[A-Za-z0-9_-]{12,}\b/g, "[redacted]");
}

export function diffSummary(before: string, after: string): { before: string; after: string; changedLines: number } {
  const b = redactAiText(before);
  const a = redactAiText(after);
  const bl = b.split("\n");
  const al = a.split("\n");
  let changed = 0;
  for (let i = 0; i < Math.max(bl.length, al.length); i++) if (bl[i] !== al[i]) changed++;
  return { before: b, after: a, changedLines: changed };
}

export function buildAiExplanation(input: {
  provider: string; providerKeyId?: string; providerKeyLabel?: string; model: string;
  promptVersion: string; entity: string; owner: string; requestedAction: string;
  evidence: AiEvidence[]; asOf: string; missingEvidence?: string[];
  before: string; after: string;
  requestsUsedToday?: number; dailyRequestBudget?: number;
  latencyMs?: number | null; inputTokens?: number | null; outputTokens?: number | null; costUsd?: number | null;
}): AiExplanation {
  const missing = [...(input.missingEvidence ?? [])];
  if (!input.evidence.length && !missing.length) missing.push("No source records matched, so there is no evidence to cite.");
  return {
    provider: input.provider,
    providerKeyId: input.providerKeyId ?? "",
    providerKeyLabel: input.providerKeyLabel ?? "",
    model: input.model,
    promptVersion: input.promptVersion,
    entity: input.entity,
    owner: input.owner,
    requestedAction: input.requestedAction,
    evidence: input.evidence.map((e) => ({ dbKey: e.dbKey, recordId: e.recordId, title: redactAiText(e.title) })),
    asOf: input.asOf,
    missingEvidence: missing,
    grounded: input.evidence.length > 0,
    diff: diffSummary(input.before, input.after),
    budget: {
      requestsUsedToday: input.requestsUsedToday ?? 0,
      dailyRequestBudget: input.dailyRequestBudget ?? 0,
      latencyMs: input.latencyMs ?? null,
      inputTokens: input.inputTokens ?? null,
      outputTokens: input.outputTokens ?? null,
      costUsd: input.costUsd ?? null,
    },
  };
}

/** Cost estimate with stated assumptions. It is information only:
 *  it cannot override insufficient constraint evidence. */
export function estimateAiCost(input: {
  inputTokens: number; outputTokens: number;
  inputRatePerMillionUsd?: number; outputRatePerMillionUsd?: number;
  constraintEvidenceSufficient: boolean;
}): { costUsd: number | null; assumptions: string[]; canOverrideConstraintEvidence: false; blockedByConstraintEvidence: boolean } {
  const assumptions = [
    `Estimated from ${input.inputTokens} input tokens and ${input.outputTokens} output tokens.`,
    input.inputRatePerMillionUsd == null || input.outputRatePerMillionUsd == null
      ? "No provider rates are configured for this business, so no dollar estimate is shown."
      : `Rates: $${input.inputRatePerMillionUsd} per million input tokens, $${input.outputRatePerMillionUsd} per million output tokens, as configured by this business.`,
    "Actual provider billing may differ. This estimate never overrides constraint evidence.",
  ];
  const costUsd = input.inputRatePerMillionUsd == null || input.outputRatePerMillionUsd == null
    ? null
    : (input.inputTokens * input.inputRatePerMillionUsd + input.outputTokens * input.outputRatePerMillionUsd) / 1_000_000;
  return {
    costUsd,
    assumptions,
    canOverrideConstraintEvidence: false,
    blockedByConstraintEvidence: !input.constraintEvidenceSufficient,
  };
}

export function checkAiBudget(input: {
  requestsUsedToday: number; dailyRequestBudget: number;
  estimatedTokens?: number; tokenBudget?: number;
}): { ok: true } | AiPause {
  if (input.dailyRequestBudget > 0 && input.requestsUsedToday >= input.dailyRequestBudget) {
    return pause(`This business reached its daily AI request budget (${input.dailyRequestBudget}). The workflow stays available manually.`);
  }
  if (input.tokenBudget && input.tokenBudget > 0 && (input.estimatedTokens ?? 0) > input.tokenBudget) {
    return pause("This request is larger than the configured token budget, so it was not sent.");
  }
  return { ok: true };
}

export type ProposalDecisionCheck =
  | { ok: true }
  | { ok: false; code: "revoked" | "cross-business" | "replayed" | "expired" | "stale" | "edited"; reason: string };

/**
 * Recheck a proposal decision at decision time. The reviewer must
 * still have access to the proposal's business (a revoked user
 * cannot decide), the proposal must still be pending (a replayed
 * decision never applies twice), unexpired, based on the current
 * source revision, and unedited since review began. An edited
 * proposal needs a fresh review, not a silent approval.
 */
export function checkProposalDecision(input: {
  proposal: { entity: string; status: string; expiresAt: string; beforeText: string; sourceRevision?: string };
  reviewerEntities: string[];
  reviewerRevoked?: boolean;
  now: string;
  currentText?: string;
  currentRevision?: string;
  editedAfterText?: string;
  reviewedAfterText?: string;
}): ProposalDecisionCheck {
  if (input.reviewerRevoked) return { ok: false, code: "revoked", reason: "This reviewer's access was revoked, so they cannot decide this proposal." };
  if (!input.reviewerEntities.includes(input.proposal.entity)) {
    return { ok: false, code: "cross-business", reason: "This proposal belongs to a business the reviewer cannot access." };
  }
  if (input.proposal.status !== "pending") {
    return { ok: false, code: "replayed", reason: `This proposal is already ${input.proposal.status}; a decision is applied once.` };
  }
  if (Date.parse(input.proposal.expiresAt) < Date.parse(input.now)) {
    return { ok: false, code: "expired", reason: "This proposal expired before review. Run the skill again for a fresh draft." };
  }
  if (input.currentRevision !== undefined && input.proposal.sourceRevision !== undefined &&
      input.currentRevision !== input.proposal.sourceRevision) {
    return { ok: false, code: "stale", reason: "The source record changed since this draft was made, so the stale proposal was rejected. Run the skill again." };
  }
  if (input.currentText !== undefined && input.currentText !== input.proposal.beforeText) {
    return { ok: false, code: "stale", reason: "The source changed since this draft was made, so the stale proposal was rejected. Run the skill again." };
  }
  if (input.editedAfterText !== undefined && input.reviewedAfterText !== undefined &&
      input.editedAfterText !== input.reviewedAfterText) {
    return { ok: false, code: "edited", reason: "This proposal was edited after review began, so it needs review again before approval." };
  }
  return { ok: true };
}

// A-plan 23 guards (Dec 20, 2026): reauthorization at execution time.
// A skill or MCP token that was valid at proposal time must still be
// valid, in scope, and inside budget when the change would apply.

export function authorizeAiExecution(input: {
  entity: string;
  actorEntities: string[];
  actorRevoked?: boolean;
  tokenRevoked?: boolean;
  tokenExpiresAt?: string;
  tokenScopes?: string[];
  requiredScope?: string;
  now: string;
  requestsUsedToday: number;
  dailyRequestBudget: number;
  estimatedTokens?: number;
  tokenBudget?: number;
  skillVersion?: string;
  boundSkillVersion?: string;
}) {
  const deny = (code: string, reason: string) => ({ allowed: false as const, code, reason, effectApplied: false });
  if (input.actorRevoked) return deny("revoked", "This person's access was revoked, so the AI action was not applied.");
  if (input.tokenRevoked) return deny("token-revoked", "This token was revoked, so the AI action was not applied.");
  if (!input.actorEntities.includes(input.entity)) return deny("cross-business", "This action belongs to a business the actor cannot access.");
  if (input.tokenExpiresAt) {
    const expiry = Date.parse(input.tokenExpiresAt);
    const now = Date.parse(input.now);
    if (!Number.isFinite(expiry) || !Number.isFinite(now) || now >= expiry) return deny("expired", "This token expired, so the AI action was not applied.");
  }
  if (input.requiredScope && !(input.tokenScopes ?? []).includes(input.requiredScope)) {
    return deny("scope", `This token does not carry the ${input.requiredScope} scope.`);
  }
  if (input.boundSkillVersion && input.skillVersion !== input.boundSkillVersion) {
    return deny("skill-version", "The skill version changed since this step was bound. Review the new version first.");
  }
  const budget = checkAiBudget(input);
  if (!("ok" in budget && budget.ok)) return deny("budget", "reason" in budget ? String(budget.reason) : "AI budget reached.");
  return { allowed: true as const, code: "ok", reason: "reauthorized at execution", effectApplied: false };
}

/** A replayed AI decision applies once: the second identical
 * decision returns the first outcome and changes nothing. */
export function aiDecisionReplayGuard(input: { decisionKey: string; appliedKeys: string[] }) {
  const key = input.decisionKey.trim();
  if (!key) return { apply: false, duplicate: false, reason: "A decision key is required." };
  if (input.appliedKeys.includes(key)) return { apply: false, duplicate: true, reason: "Already applied once." };
  return { apply: true, duplicate: false, reason: "first application" };
}
