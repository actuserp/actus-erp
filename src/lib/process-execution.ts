// Executable workflows + AI at the step (Batch C, Dec 14, 2026,
// scorecard IDs 13-20, 32, 33, 36). Actus's own implementation of
// the builder experience: human purple, tool orange, AI red step
// cards, the Current state only (alternate designs are BPIC
// diagnostic territory, archived out of Actus by the Doctor
// consolidation in process-tree.ts), cost and time on every card,
// and routed arrows with decisions and merges. On top
// of the drawing sits the runner: a published version is immutable,
// a run binds to one job or order, and every step records queued,
// started, completed, and reopened events so waiting time, handling
// time, and rework are measured, not guessed.

import crypto from "node:crypto";
import type { ActusDb } from "./db";
import { normalizeEntityTag } from "./company-access";
// @ts-ignore -- pure JS shared with the workflow builder (allowJs, no checkJs)
import { orderedTaskNodes } from "./workflow-graph.js";

export { orderedTaskNodes };

export type AssigneeKind = "person" | "tool" | "ai" | "other";
export type ExecutionMode = "human" | "ai-assisted" | "ai-executed" | "automated";
/** Actus publishes and runs the Current state only. The phase field
 *  stays on stored versions so runs bound to older versions keep
 *  working, but no new alternate design can be created, listed, or
 *  chosen through the API. */
export type Phase = "current";
export const PHASES: Phase[] = ["current"];
export const PHASE_LABELS: Record<Phase, string> = {
  current: "Current state",
};
export function isCurrentPhase(value: unknown): value is Phase {
  return value === "current";
}
// BPIC card colors, replicated as the design language.
export const STEP_KIND_COLORS: Record<AssigneeKind, string> = {
  person: "#7c6bd9", tool: "#dd7f2e", ai: "#c73e2c", other: "#62666d",
};

export type ProcessStep = {
  id: string; title: string; details?: string; role?: string;
  assigneeKind?: AssigneeKind; assigneeName?: string;
  /** Stable users:users id of the named assignee (Review B5). The
   *  display name alone never authorizes a step move. */
  assigneeUserId?: string;
  /** Stable id of the named backup person, when one is picked
   *  instead of (or as well as) a backup role queue. */
  backupUserId?: string; backupName?: string;
  executionMode?: ExecutionMode;
  queue?: string; backupRole?: string; responseMinutes?: number;
  /** A09 retry/timeout contract, frozen with the version. A retry
   *  limit caps automatic retries of a failed effect; a timeout
   *  caps how long one attempt may run before it counts failed. */
  retryLimit?: number; timeoutMinutes?: number;
  /** Business role (job) that owns this step, by stable
   *  business_roles id (R01). Separate from the login permission
   *  role: holding the job grants no data permissions. The legacy
   *  free-text role/backupRole stay for steps published before
   *  business roles existed; new steps carry these ids. */
  businessRoleId?: string; backupBusinessRoleId?: string;
  minutesPerRun?: number; reworkMinutesPerRun?: number; waitMinutesPerRun?: number;
  hourlyRate?: number; timesPerMonth?: number;
  toolName?: string; toolCostPerMonth?: number;
  aiInputTokens?: number; aiOutputTokens?: number;
  aiInputRate?: number; aiOutputRate?: number;
  sopId?: string; sopVersion?: string;
  skillId?: string; skillVersion?: number;
  /** A01 per-step provider override, frozen with the published
   *  version: a key reference (never a key value) and model for
   *  this step only. Resolution still checks the business
   *  allowlist and pauses visibly if the key is gone. */
  aiApiKeyId?: string; aiModel?: string;
  linkDbKey?: string; linkRecordId?: string;
  /** True once the owner verified volume, rework, and rates (ID 14). */
  verified?: boolean;
};
export type ProcessNode = { id: string; kind: string; title: string; x?: number; y?: number; stepId?: string; subMapId?: string | null };
export type ProcessEdge = { id: string; from: string; to: string; label?: string; share?: number; fromPort?: string; toPort?: string };
export type ProcessGraph = { nodes: ProcessNode[]; edges: ProcessEdge[]; steps: ProcessStep[] };

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
export function stepKind(step: ProcessStep): AssigneeKind {
  return step.assigneeKind === "tool" || step.assigneeKind === "ai" || step.assigneeKind === "other"
    ? step.assigneeKind : "person";
}
export function stepMode(step: ProcessStep): ExecutionMode {
  if (step.executionMode) return step.executionMode;
  const k = stepKind(step);
  return k === "ai" ? "ai-executed" : k === "tool" ? "automated" : "human";
}
/** A step still on starter defaults is an estimate, never a saving. */
export function stepIsEstimate(step: ProcessStep): boolean {
  return !step.verified;
}
export function stepLaborHoursPerMonth(step: ProcessStep): number {
  if (stepKind(step) !== "person" && stepMode(step) !== "ai-assisted") return 0;
  return ((num(step.minutesPerRun) + num(step.reworkMinutesPerRun)) / 60) * num(step.timesPerMonth);
}
export function stepMonthlyCost(step: ProcessStep): number {
  const kind = stepKind(step);
  if (kind === "tool") return num(step.toolCostPerMonth);
  if (kind === "ai") {
    const inRate = step.aiInputRate ?? 2.5, outRate = step.aiOutputRate ?? 10;
    const perRun = (num(step.aiInputTokens) * inRate + num(step.aiOutputTokens) * outRate) / 1_000_000;
    return perRun * num(step.timesPerMonth) +
      (stepMode(step) === "ai-assisted" ? stepLaborHoursPerMonth(step) * num(step.hourlyRate) : 0);
  }
  return stepLaborHoursPerMonth(step) * num(step.hourlyRate);
}

export type DesignSummary = {
  phase: Phase; label: string; steps: number;
  laborHoursPerMonth: number; costPerMonth: number;
  waitMinutesPerRun: number; handlingMinutesPerRun: number;
  /** Estimated runs a month at 160 hours per person, aggregated by
   *  shared person across the paths a run actually takes (P2). */
  capacityRunsPerMonth: number | null;
  capacityBasis: string;
  bottleneckResource: string | null;
  estimates: number; verified: boolean;
};

/** Human minutes a step takes from a person on one run. */
function stepHumanMinutes(step: ProcessStep): number {
  if (stepKind(step) !== "person" && stepMode(step) !== "ai-assisted") return 0;
  return num(step.minutesPerRun) + num(step.reworkMinutesPerRun);
}
/** The person whose month the step draws on. A named person is one
 *  resource across every step they own; a role-only step draws on
 *  that role; an unnamed step is its own resource, since nothing
 *  says it shares a person with another step. */
function stepResource(step: ProcessStep): string {
  const name = (step.assigneeName ?? "").trim();
  if (name) return name;
  const role = (step.role ?? "").trim();
  if (role) return role;
  return step.title || step.id;
}

/**
 * Expected visits per run for each node (P2). Branch edges split by
 * their share when shares are recorded (normalized), evenly when
 * they are not, and a zero-share branch is never taken, so an unused
 * alternative cannot inflate the chosen path. Mutually exclusive
 * branches therefore contribute their expected minutes, not their
 * sum. Loops are iterated until the visit probability decays.
 */
export function expectedNodeVisits(graph: ProcessGraph): Map<string, number> {
  const nodes = graph.nodes ?? [];
  const visits = new Map<string, number>();
  if (!nodes.length) return visits;
  const ids = new Set(nodes.map((n) => n.id));
  const outgoing = new Map<string, ProcessEdge[]>();
  for (const e of graph.edges ?? []) {
    if (!ids.has(e.from) || !ids.has(e.to)) continue;
    outgoing.set(e.from, [...(outgoing.get(e.from) ?? []), e]);
  }
  const start = nodes.find((n) => n.kind === "start");
  // No Start node: every task is treated as mandatory work on the
  // one path, the steps-only fallback summarizeDesign also uses.
  let frontier = new Map<string, number>();
  if (start) frontier.set(start.id, 1);
  else for (const n of nodes) if (n.kind === "task" || n.kind === "sub-process") frontier.set(n.id, 1);
  for (let round = 0; round < 500 && frontier.size > 0; round++) {
    const next = new Map<string, number>();
    for (const [nodeId, prob] of frontier) {
      if (prob < 1e-9) continue;
      visits.set(nodeId, (visits.get(nodeId) ?? 0) + prob);
      const edges = outgoing.get(nodeId) ?? [];
      if (!edges.length) continue;
      const shares = edges.map((e) => (typeof e.share === "number" && Number.isFinite(e.share) ? Math.max(0, e.share) : null));
      const recorded = shares.filter((x): x is number => x !== null);
      const totalShare = recorded.reduce((a, b) => a + b, 0);
      edges.forEach((e, i) => {
        let p: number;
        if (edges.length === 1) p = 1;
        else if (totalShare > 0) p = (shares[i] ?? 0) / totalShare;
        else p = 1 / edges.length;
        if (p > 0) next.set(e.to, (next.get(e.to) ?? 0) + prob * p);
      });
    }
    frontier = next;
  }
  return visits;
}

/**
 * Estimated capacity in runs per month (P2, Dec 16 review).
 * Minutes are aggregated by resource over the paths a run takes:
 * two mandatory 30-minute steps for Sam draw 60 of Sam's minutes
 * per run, so at 160 hours Sam carries 160 runs, not 320. Two
 * different people at 30 minutes each are a pipeline: each carries
 * 320, so the design carries 320 at steady state. This is an
 * estimate from step times, not measured throughput.
 */
export function designCapacity(graph: ProcessGraph | null | undefined): {
  capacityRunsPerMonth: number | null; bottleneckResource: string | null; basis: string;
} {
  const steps = graph?.steps ?? [];
  const minutesByResource = new Map<string, number>();
  const add = (step: ProcessStep, visits: number) => {
    const mins = stepHumanMinutes(step) * visits;
    if (mins <= 0) return;
    const resource = stepResource(step);
    minutesByResource.set(resource, (minutesByResource.get(resource) ?? 0) + mins);
  };
  if (graph && (graph.nodes ?? []).length > 0) {
    const visits = expectedNodeVisits(graph);
    const byId = new Map(steps.map((s) => [s.id, s]));
    for (const node of graph.nodes) {
      if (node.kind !== "task" && node.kind !== "sub-process") continue;
      const step = node.stepId ? byId.get(node.stepId) : undefined;
      if (step) add(step, visits.get(node.id) ?? 0);
    }
  } else {
    // Steps with no canvas are one mandatory sequence.
    for (const step of steps) add(step, 1);
  }
  if (!minutesByResource.size) {
    return { capacityRunsPerMonth: null, bottleneckResource: null, basis: "No human step time recorded, so capacity is not estimated." };
  }
  let capacity = Infinity;
  let bottleneck: string | null = null;
  let bottleneckMinutes = 0;
  for (const [resource, mins] of minutesByResource) {
    const cap = Math.floor((160 * 60) / mins);
    if (cap < capacity) { capacity = cap; bottleneck = resource; bottleneckMinutes = mins; }
  }
  const detail = [...minutesByResource.entries()]
    .map(([r, m]) => `${r} ${Math.round(m * 10) / 10} min/run`)
    .join(", ");
  return {
    capacityRunsPerMonth: capacity,
    bottleneckResource: bottleneck,
    basis: `Estimated capacity at 160 hours per person per month, minutes aggregated by shared person over the paths a run takes (branch shares split mutually exclusive alternatives): ${detail}. Tightest: ${bottleneck} at ${Math.round(bottleneckMinutes * 10) / 10} minutes per run. Estimate from step times, not measured throughput.`,
  };
}

export function summarizeDesign(phase: Phase, graph: ProcessGraph | null | undefined): DesignSummary {
  const steps = graph?.steps ?? [];
  let labor = 0, cost = 0, wait = 0, handling = 0, estimates = 0;
  for (const s of steps) {
    labor += stepLaborHoursPerMonth(s);
    cost += stepMonthlyCost(s);
    wait += num(s.waitMinutesPerRun);
    handling += num(s.minutesPerRun) + num(s.reworkMinutesPerRun);
    if (stepIsEstimate(s)) estimates++;
  }
  const cap = designCapacity(graph);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    phase, label: PHASE_LABELS[phase], steps: steps.length,
    laborHoursPerMonth: r2(labor), costPerMonth: r2(cost),
    waitMinutesPerRun: wait, handlingMinutesPerRun: handling,
    capacityRunsPerMonth: cap.capacityRunsPerMonth,
    capacityBasis: cap.basis, bottleneckResource: cap.bottleneckResource,
    estimates,
    verified: steps.length > 0 && estimates === 0,
  };
}
/** Summarize the Current state design. Alternate designs are not
 *  part of Actus, so there is nothing to compare against. */
export function compareDesigns(graphs: Partial<Record<Phase, ProcessGraph | null>>) {
  return [summarizeDesign("current", graphs.current)];
}

export function graphHash(graph: ProcessGraph): string {
  return crypto.createHash("sha256").update(JSON.stringify(graph)).digest("hex");
}

/**
 * Publish-time graph validation (P1, Dec 16 review). A design that
 * cannot run cannot publish: exactly one Start with one way out, a
 * reachable End, every branch pointing at a real node, and every
 * executable step reachable from Start with a path onward to End.
 * A disconnected Start and End fails here, before any run exists.
 */
export function validateGraph(
  graph: ProcessGraph,
  options: { legacyPublished?: boolean } = {},
): string[] {
  const errors: string[] = [];
  const nodes = graph.nodes ?? [];
  const edges = graph.edges ?? [];
  const steps = graph.steps ?? [];
  const byId = new Map<string, ProcessNode>();
  for (const n of nodes) {
    if (byId.has(n.id)) errors.push(`Node "${n.title}" reuses id ${n.id}. Each block needs its own id.`);
    byId.set(n.id, n);
  }
  const stepIds = new Set<string>();
  for (const s of steps) {
    if (stepIds.has(s.id)) errors.push(`Step "${s.title}" reuses id ${s.id}. Each step needs its own id.`);
    stepIds.add(s.id);
  }
  const starts = nodes.filter((n) => n.kind === "start");
  const ends = nodes.filter((n) => n.kind === "end");
  if (starts.length === 0) errors.push("The design has no Start node.");
  if (starts.length > 1) errors.push("The design has more than one Start node. Keep one entry point.");
  if (ends.length === 0) errors.push("The design has no End node.");
  for (const e of edges) {
    if (!byId.has(e.from)) errors.push(`Connection ${e.id} starts at a missing node.`);
    if (!byId.has(e.to)) errors.push(`Connection ${e.id} points at a missing node.`);
  }
  const outgoing = new Map<string, ProcessEdge[]>();
  const incoming = new Map<string, ProcessEdge[]>();
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    outgoing.set(e.from, [...(outgoing.get(e.from) ?? []), e]);
    incoming.set(e.to, [...(incoming.get(e.to) ?? []), e]);
  }
  for (const n of nodes) {
    const out = outgoing.get(n.id) ?? [];
    if (n.kind === "task" && !steps.some((s) => s.id === n.stepId)) {
      errors.push(`Step card "${n.title}" has no step details.`);
    }
    if (n.kind === "start" && out.length !== 1) {
      errors.push(out.length === 0
        ? "Start is not connected to anything. Connect Start to the first step, or straight to End."
        : "Start has more than one connection out. A run needs one valid entry path.");
    }
    if (n.kind === "end" && out.length > 0) {
      errors.push(`End node "${n.title}" has a connection out. End is where a run finishes.`);
    }
    if (n.kind === "gateway-if" && out.length < 2) {
      errors.push(`Decision "${n.title}" needs at least two branch connections out.`);
    }
    if (n.kind !== "end" && n.kind !== "start" && out.length === 0) {
      errors.push(`"${n.title}" has no connection onward, so a run reaching it could never finish.`);
    }
  }
  // Steps that sit in the list but on no card can never execute.
  const placedStepIds = new Set(nodes.map((n) => n.stepId).filter(Boolean));
  for (const s of steps) {
    if (!placedStepIds.has(s.id)) {
      errors.push(`Step "${s.title}" is not placed on the canvas, so a run could never reach it. Place it or remove it before publishing.`);
    }
  }
  if (starts.length === 1) {
    const reachable = new Set<string>();
    const queue = [starts[0].id];
    while (queue.length) {
      const id = queue.shift() as string;
      if (reachable.has(id)) continue;
      reachable.add(id);
      for (const e of outgoing.get(id) ?? []) queue.push(e.to);
    }
    // Nodes that can reach an End, walking edges backwards.
    const canFinish = new Set<string>(ends.map((n) => n.id));
    const back = [...canFinish];
    while (back.length) {
      const id = back.shift() as string;
      for (const e of incoming.get(id) ?? []) {
        if (!canFinish.has(e.from)) { canFinish.add(e.from); back.push(e.from); }
      }
    }
    if (!ends.some((n) => reachable.has(n.id))) {
      errors.push("End cannot be reached from Start. Connect a path from Start through the steps to End.");
    }
    for (const n of nodes) {
      if (n.kind === "start") continue;
      if (!reachable.has(n.id)) {
        errors.push(`"${n.title}" cannot be reached from Start. Connect it into the path or remove it before publishing.`);
      } else if (n.kind !== "end" && !canFinish.has(n.id)) {
        errors.push(`"${n.title}" has no path to End, so a run reaching it could never finish.`);
      }
    }
  }
  // A09 publish contract. These checks run at publish; a version
  // published before they existed still starts runs
  // (legacyPublished), because stranding open work helps nobody,
  // and republishing applies the contract.
  if (!options.legacyPublished) {
    for (const n of nodes) {
      if (n.kind !== "gateway-if") continue;
      const out = outgoing.get(n.id) ?? [];
      const labels = new Set<string>();
      for (const e of out) {
        const label = String(e.label ?? "").trim();
        if (!label) {
          errors.push(`Decision "${n.title}" has a branch with no label. Name each branch so the person choosing can tell them apart.`);
        } else if (labels.has(label.toLowerCase())) {
          errors.push(`Decision "${n.title}" reuses the branch label "${label}". Each branch needs its own label.`);
        }
        labels.add(label.toLowerCase());
      }
      const shares = out.map((e) => e.share);
      if (shares.some((share) => share !== undefined && share !== null)) {
        if (shares.some((share) => share === undefined || share === null)) {
          errors.push(`Decision "${n.title}" gives some branches a share and not others. Give every branch a share, or none.`);
        } else if (shares.some((share) => !Number.isFinite(Number(share)) || Number(share) < 0 || Number(share) > 100)) {
          errors.push(`Decision "${n.title}" has a branch share outside 0 to 100 percent.`);
        } else if (Math.abs(shares.reduce<number>((sum, share) => sum + Number(share), 0) - 100) > 0.01) {
          errors.push(`Decision "${n.title}" branch shares must add to 100 percent.`);
        }
      }
    }
    const numericFields = [
      "minutesPerRun", "reworkMinutesPerRun", "waitMinutesPerRun", "hourlyRate",
      "timesPerMonth", "toolCostPerMonth", "responseMinutes", "timeoutMinutes",
    ] as const;
    for (const step of steps) {
      for (const field of numericFields) {
        const value = step[field];
        if (value !== undefined && value !== null &&
            (!Number.isFinite(Number(value)) || Number(value) < 0)) {
          errors.push(`Step "${step.title}" has an invalid ${field}. Use zero or a positive number.`);
        }
      }
      if (step.retryLimit !== undefined && step.retryLimit !== null &&
          (!Number.isInteger(step.retryLimit) || step.retryLimit < 0 || step.retryLimit > 10)) {
        errors.push(`Step "${step.title}" retry limit must be a whole number from 0 to 10.`);
      }
      if (step.timeoutMinutes !== undefined && step.timeoutMinutes !== null &&
          Number(step.timeoutMinutes) <= 0) {
        errors.push(`Step "${step.title}" timeout must be more than zero minutes.`);
      }
      const hasBackup = !!String(step.backupRole ?? "").trim() ||
        !!String(step.backupUserId ?? "").trim() ||
        !!String(step.backupName ?? "").trim() ||
        !!String(step.backupBusinessRoleId ?? "").trim();
      const response = Number(step.responseMinutes ?? 0);
      if (hasBackup && !(response > 0)) {
        errors.push(`Step "${step.title}" names a backup with no response time, so escalation could never fire. Set a response time or remove the backup.`);
      }
      if (response > 0 && !hasBackup) {
        errors.push(`Step "${step.title}" has a response time with no backup, so an unclaimed step has nowhere to escalate. Name a backup person or role.`);
      }
      if (/\b(approve|approval|sign[ -]?off)\b/i.test(step.title) &&
          !String(step.assigneeUserId ?? "").trim() &&
          !String(step.assigneeName ?? "").trim() &&
          !String(step.queue ?? "").trim() &&
          !String(step.role ?? "").trim() &&
          !String(step.businessRoleId ?? "").trim()) {
        errors.push(`Approval step "${step.title}" names no approver. Assign a person, queue, or role before publishing.`);
      }
    }
    // Loops need a decision with a way out. A cycle with no
    // decision node can only repeat; a decision whose branches all
    // stay inside the cycle is the same trap with labels.
    const reachFrom = (id: string) => {
      const seen = new Set<string>();
      const queue = (outgoing.get(id) ?? []).map((e) => e.to);
      while (queue.length) {
        const next = queue.shift() as string;
        if (seen.has(next)) continue;
        seen.add(next);
        for (const e of outgoing.get(next) ?? []) queue.push(e.to);
      }
      return seen;
    };
    const reportedCycles = new Set<string>();
    for (const n of nodes) {
      if (n.kind === "start" || n.kind === "end") continue;
      const reach = reachFrom(n.id);
      if (!reach.has(n.id)) continue;
      const cycle = nodes.filter((m) =>
        m.id === n.id || (reach.has(m.id) && reachFrom(m.id).has(n.id)));
      const key = cycle.map((m) => m.id).sort().join(",");
      if (reportedCycles.has(key)) continue;
      reportedCycles.add(key);
      const cycleIds = new Set(cycle.map((m) => m.id));
      const decisions = cycle.filter((m) => m.kind === "gateway-if");
      const hasExit = decisions.some((m) =>
        (outgoing.get(m.id) ?? []).some((e) => !cycleIds.has(e.to)));
      if (!decisions.length) {
        errors.push(`The loop through "${n.title}" has no decision, so a run could repeat it forever. Add a decision with a branch that leaves the loop.`);
      } else if (!hasExit) {
        errors.push(`The loop through "${n.title}" has no branch leaving it. Give its decision a way out of the loop.`);
      }
    }
  }
  return errors;
}

// --- Step-event timeline (ID 20) -------------------------------------------
export type StepEvent = {
  nodeId: string; stepId: string; eventType: string; actor: string; createdAt: string;
};
export type StepTiming = {
  nodeId: string; stepId: string; waitingMinutes: number;
  handlingMinutes: number; reworkCount: number; status: string;
};
export function summarizeEvents(events: StepEvent[]): StepTiming[] {
  const byNode = new Map<string, StepTiming & { queuedAt?: number; startedAt?: number }>();
  for (const e of [...events].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const t = byNode.get(e.nodeId) ?? {
      nodeId: e.nodeId, stepId: e.stepId, waitingMinutes: 0,
      handlingMinutes: 0, reworkCount: 0, status: "queued",
    };
    const at = Date.parse(e.createdAt);
    if (e.eventType === "queued" || e.eventType === "reopened") {
      t.queuedAt = at; t.status = "queued";
      if (e.eventType === "reopened") t.reworkCount++;
    } else if (e.eventType === "started") {
      if (t.queuedAt !== undefined && Number.isFinite(at)) t.waitingMinutes += Math.max(0, (at - t.queuedAt) / 60000);
      t.startedAt = at; t.status = "started";
    } else if (e.eventType === "completed") {
      if (t.startedAt !== undefined && Number.isFinite(at)) t.handlingMinutes += Math.max(0, (at - t.startedAt) / 60000);
      t.status = "completed";
    } else if (e.eventType === "escalated") {
      t.status = "escalated";
    }
    byNode.set(e.nodeId, t);
  }
  return [...byNode.values()].map(({ queuedAt: _q, startedAt: _s, ...rest }) => ({
    ...rest,
    waitingMinutes: Math.round(rest.waitingMinutes * 100) / 100,
    handlingMinutes: Math.round(rest.handlingMinutes * 100) / 100,
  }));
}
/** ID 15: an unclaimed handoff past its response time goes to backup. */
export function escalationDue(step: ProcessStep, queuedAtIso: string, nowIso: string): boolean {
  const limit = num(step.responseMinutes);
  // A named backup person escalates with no backup role set
  // (Codex PR46); requiring the role left person-only backups dead.
  const hasBackup = !!(step.backupRole || "").trim() || !!(step.backupUserId || "").trim() || !!(step.backupName || "").trim() || !!(step.backupBusinessRoleId || "").trim();
  if (!limit || !hasBackup) return false;
  return Date.parse(nowIso) - Date.parse(queuedAtIso) > limit * 60000;
}
/** ID 18: a changed SOP version needs a fresh acknowledgment. */
export function sopAckNeeded(step: ProcessStep, ackedVersion: string | null): boolean {
  return !!step.sopId && !!step.sopVersion && ackedVersion !== step.sopVersion;
}


// --- Stable identity + queue ownership (Review B4/B5) ----------------------
//
// The route passes the signed-in session as { id, name, role }: the id
// is the users:users row id and never changes when a display name
// does. A plain string actor is the legacy internal/test path and is
// only ever matched by name against a name-only step; the HTTP route
// always passes the object form, so a spoofed display name cannot
// take another person's step.
export type ProcessActor = { id: string; name: string; role: string };
export type ActorInput = string | ProcessActor;
export function normalizeActor(actor: ActorInput): ProcessActor & { legacy: boolean } {
  if (typeof actor === "string") return { id: "", name: actor, role: "", legacy: true };
  return { id: actor.id ?? "", name: actor.name ?? "", role: actor.role ?? "", legacy: false };
}

export type ProcessUser = { id: string; name: string; role: string; status: string };
/** Active users who may work in this business, resolved server-side
 *  from users:users + users:entity-access (keyed by name there). */
export async function listProcessUsers(db: ActusDb, entity: string): Promise<ProcessUser[]> {
  let userRows: { id: string; cells: string }[] = [];
  let accessRows: { cells: string }[] = [];
  try {
    userRows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key=?").all("users:users")) as typeof userRows;
    accessRows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key=?").all("users:entity-access")) as typeof accessRows;
  } catch {
    return [];
  }
  const access = new Map<string, string[]>();
  for (const r of accessRows) {
    try {
      const cells = JSON.parse(r.cells) as unknown[];
      access.set(String(cells[1] ?? ""), String(cells[2] ?? "").split(",").map((e) => e.trim()).filter(Boolean));
    } catch { /* skip a malformed access row */ }
  }
  const out: ProcessUser[] = [];
  for (const r of userRows) {
    let cells: unknown[] = [];
    try { cells = JSON.parse(r.cells) as unknown[]; } catch { continue; }
    const user = {
      id: String(r.id || cells[0] || ""), name: String(cells[1] ?? ""),
      role: String(cells[2] ?? ""), status: String(cells[4] ?? ""),
    };
    if (!user.id || user.status !== "Active") continue;
    const allowed = access.get(user.name);
    // No access row means the install default (Entity 1), matching
    // getEntityAccess in auth.ts.
    if (allowed ? !allowed.includes(entity) : entity !== "Entity 1") continue;
    out.push(user);
  }
  return out;
}

export type StepOwnership = {
  assigneeUserId: string; assigneeName: string;
  queueRole: string; queueMemberIds: string[];
  backupUserId: string; backupName: string; backupRole: string; backupMemberIds: string[];
  /** R01: the business role (job) behind the queue, when the step
   *  names one by id or its legacy role text maps to exactly one.
   *  legacyMapping flags a legacy role name that cannot be mapped
   *  safely (it also names a login permission role, or matches
   *  several business roles): those steps keep the old permission
   *  queue behavior and are listed for a human to repoint. */
  businessRoleId: string; backupBusinessRoleId: string;
  legacyMapping: "by-id" | "mapped" | "ambiguous" | "unmapped" | "none";
  /** R02: the person or business-role queue holding the current
   *  visit after a transfer or a start. Set by the caller from the
   *  run row; empty when the visit is still in its queue. */
  holderUserId: string; holderBusinessRoleId: string;
};

type BusinessRoleRow = { id: string; name: string; status: string };
type RoleAssignmentRow = {
  business_role_id: string; user_id: string; kind: string;
  effective_from: string; effective_to: string;
};
/** Business roles and assignments for one business, or empty on a
 *  pre-0037 install (the step then resolves the legacy way). */
async function loadBusinessRoles(db: ActusDb, entity: string): Promise<{
  roles: BusinessRoleRow[]; assignments: RoleAssignmentRow[]; permissionRoleNames: string[];
}> {
  try {
    const roles = (await db.prepare("SELECT * FROM business_roles WHERE entity=?")
      .all(entity)) as unknown as BusinessRoleRow[];
    const assignments = (await db.prepare("SELECT * FROM role_assignments WHERE entity=?")
      .all(entity)) as unknown as RoleAssignmentRow[];
    let permissionRoleNames: string[] = [];
    try {
      const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key=?")
        .all("users:roles-and-permissions")) as { cells: string }[];
      permissionRoleNames = rows.map((r) => {
        try { return String((JSON.parse(r.cells) as unknown[])[1] ?? ""); } catch { return ""; }
      }).filter(Boolean);
    } catch { /* permission names unknown: mapping stays cautious below */ }
    return { roles, assignments, permissionRoleNames };
  } catch {
    return { roles: [], assignments: [], permissionRoleNames: [] };
  }
}
/** Occupants of a business role right now: primary first, then
 *  backups, over half-open effective intervals. */
export function occupantsAt(
  assignments: RoleAssignmentRow[], businessRoleId: string, atIso: string
): { primaryUserIds: string[]; backupUserIds: string[] } {
  const active = assignments.filter((a) =>
    a.business_role_id === businessRoleId &&
    a.effective_from <= atIso && (!a.effective_to || atIso < a.effective_to));
  return {
    primaryUserIds: active.filter((a) => a.kind === "primary").map((a) => a.user_id),
    backupUserIds: active.filter((a) => a.kind === "backup").map((a) => a.user_id),
  };
}
/** Resolve a frozen step's owner and queues to stable user ids. A
 *  name-only legacy step resolves its assignee by exact name match
 *  against active users in this business; role and backup-role
 *  queues resolve to their current members. */
export async function resolveStepOwnership(
  db: ActusDb, entity: string, step: ProcessStep | undefined
): Promise<StepOwnership> {
  const users = step ? await listProcessUsers(db, entity) : [];
  const byName = (name?: string) => users.find((u) => u.name === (name ?? "").trim())?.id ?? "";
  const membersOf = (role?: string) =>
    (role ?? "").trim() ? users.filter((u) => u.role === (role ?? "").trim()).map((u) => u.id) : [];
  // The queue label may be free text ("Office queue"); membership
  // comes from the step role, or from the queue when it names a role.
  const queueRole = (step?.role || step?.queue || "").trim();
  const base: StepOwnership = {
    assigneeUserId: (step?.assigneeUserId || "").trim() || byName(step?.assigneeName),
    assigneeName: (step?.assigneeName || "").trim(),
    queueRole,
    queueMemberIds: [...new Set([...membersOf(step?.role), ...membersOf(step?.queue)])],
    backupUserId: (step?.backupUserId || "").trim() || byName(step?.backupName),
    backupName: (step?.backupName || "").trim(),
    backupRole: (step?.backupRole || "").trim(),
    backupMemberIds: membersOf(step?.backupRole),
    businessRoleId: (step?.businessRoleId || "").trim(),
    backupBusinessRoleId: (step?.backupBusinessRoleId || "").trim(),
    legacyMapping: "none",
    holderUserId: "", holderBusinessRoleId: "",
  };
  if (!step) return base;
  const { roles, assignments, permissionRoleNames } = await loadBusinessRoles(db, entity);
  const activeRoles = roles.filter((r) => r.status === "active");
  const at = nowIso();
  const applyRole = (roleId: string, backup: boolean) => {
    const role = activeRoles.find((r) => r.id === roleId);
    if (!role) return false;
    const occ = occupantsAt(assignments, roleId, at);
    // The job queue is its primary occupant; a vacant job is an
    // empty queue nobody may take from, never a fallthrough to a
    // same-named login permission role.
    if (backup) {
      base.backupRole = role.name;
      base.backupMemberIds = [...new Set([...occ.primaryUserIds, ...occ.backupUserIds])];
    } else {
      base.queueRole = role.name;
      base.queueMemberIds = occ.primaryUserIds;
    }
    return true;
  };
  if (base.businessRoleId) {
    base.legacyMapping = "by-id";
    if (!applyRole(base.businessRoleId, false)) base.queueMemberIds = [];
  } else if (queueRole) {
    // Legacy step: map its role text only when it names exactly one
    // active business role and does not also name a login
    // permission role. Anything else is flagged ambiguous and keeps
    // the old queue, so a rename can never silently reassign work.
    const matches = activeRoles.filter((r) => r.name.trim().toLowerCase() === queueRole.toLowerCase());
    const permissionNames = new Set([
      ...permissionRoleNames.map((n) => n.trim().toLowerCase()),
      ...users.map((u) => u.role.trim().toLowerCase()),
    ]);
    if (matches.length === 1 && !permissionNames.has(queueRole.toLowerCase())) {
      base.businessRoleId = matches[0].id;
      base.legacyMapping = "mapped";
      applyRole(matches[0].id, false);
    } else if (matches.length > 0) {
      base.legacyMapping = "ambiguous";
    } else {
      base.legacyMapping = "unmapped";
    }
  }
  if (base.backupBusinessRoleId) {
    if (!applyRole(base.backupBusinessRoleId, true)) base.backupMemberIds = [];
  } else if (base.backupRole) {
    const matches = activeRoles.filter(
      (r) => r.name.trim().toLowerCase() === base.backupRole.toLowerCase());
    const permissionNames = new Set(permissionRoleNames.map((n) => n.trim().toLowerCase()));
    if (matches.length === 1 && !permissionNames.has(base.backupRole.toLowerCase())) {
      base.backupBusinessRoleId = matches[0].id;
      applyRole(matches[0].id, true);
    }
  }
  return base;
}

/** Who may take a step right now. Before escalation: the named
 *  assignee by stable id, else the role queue members. After
 *  escalation: the named backup or backup queue only. An unassigned
 *  step with no queue may be taken by any signed-in person. */
export function actorMayTakeStep(
  actor: ProcessActor & { legacy?: boolean }, ownership: StepOwnership, escalated: boolean
): boolean {
  // R02: a transferred or started visit belongs to its holder. The
  // queue and the backup queue no longer apply until the holder
  // moves it on or a manager transfers it again.
  if (ownership.holderUserId) return actor.id !== "" && actor.id === ownership.holderUserId;
  if (ownership.holderBusinessRoleId) {
    return ownership.queueMemberIds.includes(actor.id) || ownership.backupMemberIds.includes(actor.id);
  }
  if (escalated) {
    if (ownership.backupBusinessRoleId && !ownership.backupUserId) {
      return ownership.backupMemberIds.includes(actor.id);
    }
    if (ownership.backupUserId) return actor.id !== "" && actor.id === ownership.backupUserId;
    if (ownership.backupName && !ownership.backupRole) return !!actor.legacy && actor.name === ownership.backupName;
    if (ownership.backupMemberIds.length) return ownership.backupMemberIds.includes(actor.id);
    if (ownership.backupRole) return actor.role === ownership.backupRole || !!actor.legacy;
    return false;
  }
  if (ownership.assigneeUserId) return actor.id !== "" && actor.id === ownership.assigneeUserId;
  if (ownership.assigneeName) {
    // Name-only step that resolved to nobody active: only the legacy
    // internal path may match by name; a session cannot.
    return !!actor.legacy && actor.name === ownership.assigneeName;
  }
  if (ownership.queueMemberIds.length) return ownership.queueMemberIds.includes(actor.id);
  // A business-role queue with no occupant is vacant: nobody takes
  // it, and a same-named permission role does not inherit the job.
  if (ownership.businessRoleId) return false;
  if (ownership.queueRole) return actor.role === ownership.queueRole || !!actor.legacy;
  return true;
}

// --- AI proposal metrics (IDs 33, 36) --------------------------------------
export type ProposalLike = { status: string; costUsd: number; minutesSaved: number; error: string };
export function proposalMetrics(rows: ProposalLike[]) {
  const decided = rows.filter((r) => r.status === "approved" || r.status === "rejected");
  const approved = rows.filter((r) => r.status === "approved").length;
  const errors = rows.filter((r) => r.error).length;
  return {
    total: rows.length, approved, rejected: decided.length - approved,
    pending: rows.filter((r) => r.status === "pending").length,
    approvalRate: decided.length ? Math.round((approved / decided.length) * 1000) / 10 : null,
    errorRate: rows.length ? Math.round((errors / rows.length) * 1000) / 10 : null,
    costUsd: Math.round(rows.reduce((s, r) => s + r.costUsd, 0) * 10000) / 10000,
    minutesSaved: rows.filter((r) => r.status === "approved").reduce((s, r) => s + r.minutesSaved, 0),
  };
}

// --- Persistence -------------------------------------------------------------
const newId = (p: string) => p + "-" + crypto.randomBytes(8).toString("hex");
const nowIso = () => new Date().toISOString();

export async function publishVersion(
  db: ActusDb, entity: string, mapId: string, phase: Phase,
  graph: ProcessGraph, publishedBy: string
) {
  if (!isCurrentPhase(phase)) {
    throw new Error("Actus publishes the Current state only. Alternate designs belong to the BPIC diagnostic.");
  }
  const errors = validateGraph(graph);
  if (errors.length) throw new Error(errors.join(" "));
  const row = (await db.prepare(
    "SELECT COALESCE(MAX(version_no),0) AS v FROM process_versions WHERE entity=? AND map_id=? AND phase=?"
  ).get(entity, mapId, phase)) as { v: number };
  const versionNo = Number(row.v) + 1;
  const id = newId("pv");
  await db.prepare(
    `INSERT INTO process_versions (id,entity,map_id,phase,version_no,graph_json,graph_hash,published_by,published_at)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(id, entity, mapId, phase, versionNo, JSON.stringify(graph), graphHash(graph), publishedBy, nowIso());
  return { id, versionNo, phase, graphHash: graphHash(graph) };
}
export async function getVersion(db: ActusDb, entity: string, versionId: string) {
  const r = (await db.prepare("SELECT * FROM process_versions WHERE id=? AND entity=?").get(versionId, entity)) as
    Record<string, unknown> | undefined;
  if (!r) return null;
  return { ...r, graph: JSON.parse(String(r.graph_json)) as ProcessGraph } as Record<string, unknown> & { graph: ProcessGraph };
}
export async function listVersions(db: ActusDb, entity: string, mapId: string) {
  return db.prepare(
    "SELECT id,phase,version_no,graph_hash,published_by,published_at FROM process_versions WHERE entity=? AND map_id=? AND phase='current' ORDER BY published_at DESC"
  ).all(entity, mapId);
}
export async function recordDesignChoice(
  db: ActusDb, entity: string, mapId: string, phase: Phase, by: string, note = ""
) {
  if (!isCurrentPhase(phase)) {
    throw new Error("Actus keeps the Current state only. Alternate designs belong to the BPIC diagnostic.");
  }
  await db.prepare(
    `INSERT INTO process_design_choices (entity,map_id,chosen_phase,chosen_by,chosen_at,note) VALUES (?,?,?,?,?,?)
     ON CONFLICT (entity,map_id) DO UPDATE SET chosen_phase=EXCLUDED.chosen_phase,chosen_by=EXCLUDED.chosen_by,chosen_at=EXCLUDED.chosen_at,note=EXCLUDED.note`
  ).run(entity, mapId, phase, by, nowIso(), note);
  return { mapId, chosenPhase: phase, chosenBy: by };
}
export async function getDesignChoice(db: ActusDb, entity: string, mapId: string) {
  const row = (await db.prepare("SELECT * FROM process_design_choices WHERE entity=? AND map_id=?").get(entity, mapId)) as
    Record<string, unknown> | undefined;
  // A legacy alternate-design choice is archived by the Doctor
  // consolidation and never reads back into Actus meanwhile.
  if (!row || row.chosen_phase !== "current") return null;
  return row;
}

function nextNodes(graph: ProcessGraph, nodeId: string): ProcessNode[] {
  return graph.edges.filter((e) => e.from === nodeId)
    .map((e) => graph.nodes.find((n) => n.id === e.to)).filter(Boolean) as ProcessNode[];
}
async function addEvent(
  db: ActusDb, runId: string, entity: string, node: ProcessNode | null,
  type: string, actorInput: ActorInput, key: string, note = "", at = nowIso(),
  queue = "", assignedRole = ""
): Promise<boolean> {
  const actor = normalizeActor(actorInput);
  const existing = await db.prepare(
    "SELECT id FROM process_step_events WHERE run_id=? AND idempotency_key=?"
  ).get(runId, key);
  if (existing) return false;
  // Every handoff records who acted by stable id as well as display
  // name (Review B5), so attribution survives a rename.
  await db.prepare(
    `INSERT INTO process_step_events (id,run_id,entity,node_id,step_id,event_type,actor,actor_id,queue,assigned_role,note,idempotency_key,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(newId("ev"), runId, entity, node?.id ?? "", node?.stepId ?? "", type, actor.name, actor.id, queue, assignedRole, note, key, at);
  return true;
}
async function queueNode(
  db: ActusDb, run: Record<string, unknown>, graph: ProcessGraph,
  node: ProcessNode, actor: ActorInput, keyPrefix: string, at = nowIso()
): Promise<string> {
  // Merge and start pass straight through; a decision waits for a
  // chosen branch; a task queues for its role; End completes the run.
  let current: ProcessNode | undefined = node;
  let guard = 0;
  while (current && guard++ < 50) {
    if (current.kind === "end") {
      await addEvent(db, String(run.id), String(run.entity), current, "completed", actor, keyPrefix + ":end", "", at);
      await db.prepare("UPDATE process_runs SET status='completed',current_node_id=?,completed_at=?,holder_user_id='',holder_business_role_id='' WHERE id=?")
        .run(current.id, at, String(run.id));
      return "completed";
    }
    if (current.kind === "gateway-if") {
      await addEvent(db, String(run.id), String(run.entity), current, "queued", actor, keyPrefix + ":decision:" + current.id, "", at);
      await db.prepare("UPDATE process_runs SET status='waiting-decision',current_node_id=?,holder_user_id='',holder_business_role_id='' WHERE id=?").run(current.id, String(run.id));
      return "waiting-decision";
    }
    if (current.kind === "task" || current.kind === "sub-process") {
      const step = graph.steps.find((s) => s.id === current!.stepId);
      const existing = await db.prepare(
        "SELECT id FROM process_step_events WHERE run_id=? AND idempotency_key=?"
      ).get(String(run.id), keyPrefix + ":queued:" + current.id);
      if (!existing) {
        const a = normalizeActor(actor);
        await db.prepare(
          `INSERT INTO process_step_events (id,run_id,entity,node_id,step_id,event_type,actor,actor_id,queue,assigned_role,note,idempotency_key,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).run(newId("ev"), String(run.id), String(run.entity), current.id, current.stepId ?? "", "queued", a.name, a.id,
          step?.queue || step?.role || "", step?.role || step?.assigneeName || "", "", keyPrefix + ":queued:" + current.id, at);
      }
      await db.prepare("UPDATE process_runs SET status='running',current_node_id=?,holder_user_id='',holder_business_role_id='' WHERE id=?").run(current.id, String(run.id));
      return "running";
    }
    current = nextNodes(graph, current.id)[0];
  }
  throw new Error("The design has no reachable step or End from here.");
}

/**
 * Resolve where a fresh run lands before anything is written (P1):
 * Start and Merge pass through, a task queues, a decision waits,
 * End completes. Throws on a design with no reachable first step,
 * so the failure happens before a run row exists.
 */
function resolveInitialState(graph: ProcessGraph): {
  node: ProcessNode; status: string; eventType: string; eventKey: string;
  queue: string; assignedRole: string;
} {
  const start = graph.nodes.find((n) => n.kind === "start");
  if (!start) throw new Error("The published design has no Start node.");
  let current: ProcessNode | undefined = nextNodes(graph, start.id)[0];
  if (!current) throw new Error("The published design has no step after Start. Connect Start to the first step, or straight to End, then publish again.");
  let guard = 0;
  while (current && guard++ < 50) {
    if (current.kind === "end") {
      return { node: current, status: "completed", eventType: "completed", eventKey: "start:end", queue: "", assignedRole: "" };
    }
    if (current.kind === "gateway-if") {
      return { node: current, status: "waiting-decision", eventType: "queued", eventKey: "start:decision:" + current.id, queue: "", assignedRole: "" };
    }
    if (current.kind === "task" || current.kind === "sub-process") {
      const step = graph.steps.find((x) => x.id === current!.stepId);
      return {
        node: current, status: "running", eventType: "queued",
        eventKey: "start:queued:" + current.id,
        queue: step?.queue || step?.role || "",
        assignedRole: step?.role || step?.assigneeName || "",
      };
    }
    current = nextNodes(graph, current.id)[0];
  }
  throw new Error("The published design has no reachable step or End after Start.");
}

export async function startRun(
  db: ActusDb, entity: string,
  input: { versionId: string; phase?: Phase; linkedDbKey?: string; linkedRecordId?: string; linkedTitle?: string; workflowId?: string; triggerId?: string; idempotencyKey: string },
  actorInput: ActorInput, at = nowIso()
) {
  const actor = normalizeActor(actorInput);
  // Review B3: the idempotency key is a fresh request id per
  // intentional start, reused only by a retry of that same start.
  // Two jobs with the same title carry different keys and stay
  // distinct runs; a double-click or network retry reuses its key
  // and returns the one run it already created.
  // P1: validate and resolve the first step BEFORE inserting, then
  // commit the run and its initial event in one transaction. A
  // forced first-step failure leaves no run and no event, and a
  // retry with the same key creates exactly one complete run.
  const version = await getVersion(db, entity, input.versionId);
  // An existing complete run for this key returns as-is, even if
  // the caller now points at another version: the key names the
  // one intentional start. An incomplete legacy row (running with
  // no current node, the old insert-then-fail shape) is completed
  // in place instead of being handed back empty.
  const existing = (await db.prepare(
    "SELECT * FROM process_runs WHERE entity=? AND idempotency_key=?"
  ).get(entity, input.idempotencyKey)) as Record<string, unknown> | undefined;
  if (existing && String(existing.current_node_id ?? "") !== "") {
    return { run: existing, created: false };
  }
  if (!version) throw new Error("Publish a version first, then start a run from it.");
  // A run starts from the Current state design on screen. A legacy
  // alternate-design version is never substituted for it; runs
  // already bound to such a version keep moving through
  // transitionRun, which reads the frozen graph directly.
  if (version.phase !== "current") {
    throw new Error("That published version is a legacy alternate design, archived out of Actus. Publish the Current state, then start the run.");
  }
  if (input.phase && version.phase !== input.phase) {
    throw new Error("Publish the Current state design, then start the run from it.");
  }
  const graphErrors = validateGraph(version.graph, { legacyPublished: true });
  if (graphErrors.length) {
    throw new Error("The published design cannot run: " + graphErrors.join(" "));
  }
  const initial = resolveInitialState(version.graph);
  const runId = existing ? String(existing.id) : newId("run");
  try {
    return await inTransaction(db, async (tx) => {
      await advisoryLock(tx, "process-run:" + entity + ":" + input.idempotencyKey);
      const raced = (await tx.prepare(
        "SELECT * FROM process_runs WHERE entity=? AND idempotency_key=?"
      ).get(entity, input.idempotencyKey)) as Record<string, unknown> | undefined;
      if (raced && String(raced.current_node_id ?? "") !== "") {
        return { run: raced, created: false };
      }
      const id = raced ? String(raced.id) : runId;
      if (raced) {
        // The hollow row never started, so the retry may rebind it
        // to the version it names before completing it.
        await tx.prepare("UPDATE process_runs SET version_id=?,map_id=?,status=?,current_node_id=?,completed_at=?,holder_user_id='',holder_business_role_id='' WHERE id=?")
          .run(input.versionId, String(version.map_id), initial.status, initial.node.id, initial.status === "completed" ? at : "", id);
      } else {
        await tx.prepare(
          `INSERT INTO process_runs (id,entity,version_id,map_id,linked_db_key,linked_record_id,linked_title,status,current_node_id,idempotency_key,started_by,started_by_id,workflow_id,trigger_id,started_at,completed_at,revision,holder_user_id,holder_business_role_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).run(id, entity, input.versionId, String(version.map_id), input.linkedDbKey ?? "",
          input.linkedRecordId ?? "", input.linkedTitle ?? "", initial.status, initial.node.id,
          input.idempotencyKey, actor.name, actor.id, input.workflowId ?? "", input.triggerId ?? "", at, initial.status === "completed" ? at : "", 1, "", "");
      }
      const dupEvent = await tx.prepare(
        "SELECT id FROM process_step_events WHERE run_id=? AND idempotency_key=?"
      ).get(id, initial.eventKey);
      if (!dupEvent) {
        await tx.prepare(
          `INSERT INTO process_step_events (id,run_id,entity,node_id,step_id,event_type,actor,actor_id,queue,assigned_role,note,idempotency_key,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).run(newId("ev"), id, entity, initial.node.id, initial.node.stepId ?? "", initial.eventType,
          actor.name, actor.id, initial.queue, initial.assignedRole, "", initial.eventKey, at);
      }
      const fresh = await tx.prepare("SELECT * FROM process_runs WHERE id=?").get(id);
      return { run: fresh as Record<string, unknown>, created: !raced };
    });
  } catch (err) {
    // The transaction rolled back on Postgres. On a handle without
    // transactions, remove the partial run and its events so the
    // retry starts clean instead of finding a hollow row.
    if (!existing) {
      try {
        await db.prepare("DELETE FROM process_step_events WHERE run_id=?").run(runId);
        await db.prepare("DELETE FROM process_runs WHERE id=?").run(runId);
      } catch { /* rollback already removed them */ }
    }
    throw err;
  }
}

/** Identity of the current visit to a node: the idempotency key of
 *  the queued/reopened event that opened it, plus how many visits
 *  came before. A transfer names this key, so a handoff aimed at a
 *  visit that already moved on is refused instead of landing on
 *  the next visit to the same step. */
export function currentVisitKey(events: Record<string, unknown>[], nodeId: string): string {
  const nodeEvents = events.filter((e) => e.node_id === nodeId);
  let visits = 0;
  let key = "";
  for (const e of nodeEvents) {
    if (e.event_type === "queued" || e.event_type === "reopened") {
      visits++;
      key = String(e.idempotency_key ?? "");
    }
  }
  return key ? `${nodeId}#${visits}:${key}` : `${nodeId}#0`;
}

export async function getRun(db: ActusDb, entity: string, runId: string) {
  const run = (await db.prepare("SELECT * FROM process_runs WHERE id=? AND entity=?").get(runId, entity)) as
    Record<string, unknown> | undefined;
  if (!run) return null;
  const events = (await db.prepare(
    "SELECT * FROM process_step_events WHERE run_id=? ORDER BY created_at, id"
  ).all(runId)) as Record<string, unknown>[];
  const version = await getVersion(db, entity, String(run.version_id));
  const graph = version?.graph ?? null;
  const currentNode = graph?.nodes.find((n) => n.id === run.current_node_id) ?? null;
  return {
    run, graph, phase: version?.phase ?? "",
    versionNo: version?.version_no ?? null,
    // Review B4: the current step always resolves from the run's
    // frozen published version, never from the editable canvas.
    currentNode,
    currentStep: currentNode?.stepId ? graph?.steps.find((st) => st.id === currentNode.stepId) ?? null : null,
    events,
    visitKey: currentNode ? currentVisitKey(events, currentNode.id) : "",
    revision: Number(run.revision ?? 1) || 1,
    holderUserId: String(run.holder_user_id ?? ""),
    holderBusinessRoleId: String(run.holder_business_role_id ?? ""),
    timing: summarizeEvents(events.map((e) => ({
      nodeId: String(e.node_id), stepId: String(e.step_id),
      eventType: String(e.event_type), actor: String(e.actor), createdAt: String(e.created_at),
    }))),
  };
}
export async function listRuns(db: ActusDb, entity: string, mapId = "") {
  return mapId
    ? db.prepare("SELECT * FROM process_runs WHERE entity=? AND map_id=? ORDER BY started_at DESC LIMIT 100").all(entity, mapId)
    : db.prepare("SELECT * FROM process_runs WHERE entity=? ORDER BY started_at DESC LIMIT 100").all(entity);
}

/**
 * Run one unit of work in a transaction when the handle supports it.
 * The in-memory test fixture has no transaction support and runs the
 * callback directly; the real Postgres handle always does.
 */
async function inTransaction<T>(db: ActusDb, fn: (tx: ActusDb) => Promise<T>): Promise<T> {
  return typeof db.withTransaction === "function" ? db.withTransaction(fn) : fn(db);
}

async function advisoryLock(db: ActusDb, key: string): Promise<void> {
  if (typeof db.withTransaction !== "function") return;
  await db.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get(key);
}

export async function transitionRun(
  db: ActusDb, entity: string, runId: string,
  input: { action: string; edgeId?: string; note?: string; idempotencyKey: string },
  actorInput: ActorInput, at = nowIso()
) {
  // Audit F17: the whole transition runs in one transaction with the
  // run row locked, so the state check, the event, and the state
  // change land together or not at all. Two people completing the
  // same step at once serialize on the lock; the second one reads
  // the moved run and is refused instead of queueing a second
  // successor.
  return inTransaction(db, async (tx) => {
    if (typeof tx.withTransaction === "function") {
      await tx.prepare("SELECT id FROM process_runs WHERE id=? AND entity=? FOR UPDATE").get(runId, entity);
    }
    const detail = await getRun(tx, entity, runId);
    if (!detail || !detail.graph) throw new Error("Run not found for this business.");
    const { run, graph } = detail;
    const dup = await tx.prepare(
      "SELECT id FROM process_step_events WHERE run_id=? AND idempotency_key=?"
    ).get(runId, input.idempotencyKey);
    if (dup) return { ...(await getRun(tx, entity, runId))!, duplicate: true };
    const node = graph.nodes.find((n) => n.id === run.current_node_id);
    if (!node) throw new Error("This run has no current step.");
    const step = graph.steps.find((s) => s.id === node.stepId);
    const status = String(run.status);

    // This visit to the current node: events since it was last
    // queued or reopened. A recorded start, an escalation, and the
    // starter all belong to the visit, so a loop back to the same
    // step needs a fresh start and a fresh SOP acknowledgment check.
    const nodeEvents = detail.events.filter((e) => e.node_id === node.id);
    let visitStart = -1;
    nodeEvents.forEach((e, i) => {
      if (e.event_type === "queued" || e.event_type === "reopened") visitStart = i;
    });
    const visit = nodeEvents.slice(visitStart + 1);
    const startedEvent = visit.find((e) => e.event_type === "started");
    const escalated = visit.some((e) => e.event_type === "escalated");

    const requireStatus = (allowed: string[], verb: string) => {
      if (!allowed.includes(status)) {
        throw new Error(
          status === "paused"
            ? `This run is paused. Resume it before you ${verb}.`
            : status === "completed"
              ? "This run is already completed."
              : `This run is ${status}, so it cannot ${verb} right now.`
        );
      }
    };
    const actor = normalizeActor(actorInput);
    const ownership = await resolveStepOwnership(tx, entity, step);
    ownership.holderUserId = String(run.holder_user_id ?? "");
    ownership.holderBusinessRoleId = String(run.holder_business_role_id ?? "");
    if (ownership.holderBusinessRoleId) {
      const { assignments } = await loadBusinessRoles(tx, entity);
      const occ = occupantsAt(assignments, ownership.holderBusinessRoleId, at);
      ownership.queueMemberIds = [...new Set([...occ.primaryUserIds, ...occ.backupUserIds])];
    }
    // R02: while a transfer waits for acceptance, the visit belongs
    // to nobody yet. The destination accepts first (with the SOP
    // acknowledgment); the person who handed it off cannot keep
    // working it, and the destination cannot start before accepting.
    let pendingTransfer: Record<string, unknown> | undefined;
    try {
      const transfers = (await tx.prepare("SELECT * FROM process_run_transfers WHERE entity=? AND run_id=?")
        .all(entity, runId)) as Record<string, unknown>[];
      pendingTransfer = transfers.find((t) =>
        (t.status === "pending-acceptance" || t.status === "escalated") &&
        String(t.visit_key) === currentVisitKey(detail.events, node.id));
    } catch { pendingTransfer = undefined; }
    const requireNoPendingTransfer = () => {
      if (pendingTransfer) {
        throw new Error("This step is waiting for its new holder to accept the handoff. They accept it first, then the work continues on the same visit.");
      }
    };
    const requireAssignment = () => {
      // Review B5: only the assignee (by stable id) or the role
      // queue may take a step; after escalation only the backup
      // person or backup queue may. No display-name matching for a
      // signed-in session, and no admin bypass.
      if (!actorMayTakeStep(actor, ownership, escalated)) {
        const who = escalated
          ? (step?.backupName || step?.backupRole || "the backup queue")
          : (ownership.assigneeName || ownership.queueRole || "its assigned queue");
        throw new Error(`This step belongs to ${who}. Only they can move it.`);
      }
    };
    const requireSopAck = async () => {
      if (step?.sopId && step.sopVersion) {
        // Acks are stored per version, so a person can hold rows for
        // v2 and v3 at once. Ask for this step's exact version.
        const ack = await tx.prepare(
          "SELECT sop_version FROM process_sop_acks WHERE entity=? AND sop_id=? AND sop_version=? AND person=?"
        ).get(entity, step.sopId, step.sopVersion, actor.id || actor.name) as { sop_version: string } | undefined;
        if (sopAckNeeded(step, ack?.sop_version ?? null)) {
          throw new Error(`Acknowledge SOP ${step.sopId} version ${step.sopVersion} before starting this step.`);
        }
      }
    };

    // Transition table (audit F17). Every refusal throws before any
    // event is written, so an unacknowledged, unstarted, or paused
    // move leaves no trace in the timeline.
    if (input.action === "start-step") {
      requireStatus(["running"], "start this step");
      if (node.kind !== "task" && node.kind !== "sub-process") {
        throw new Error("Only a step can be started.");
      }
      if (startedEvent) throw new Error("This step is already started for this visit.");
      requireNoPendingTransfer();
      requireAssignment();
      await requireSopAck();
      await addEvent(tx, runId, entity, node, "started", actor, input.idempotencyKey, input.note ?? "", at);
      if (actor.id) {
        await tx.prepare("UPDATE process_runs SET holder_user_id=?,holder_business_role_id='' WHERE id=?")
          .run(actor.id, runId);
      }
    } else if (input.action === "complete-step") {
      if (status === "waiting-decision" || node.kind === "gateway-if") {
        throw new Error("This is a decision. Pick one of its branches instead of completing it.");
      }
      requireStatus(["running"], "complete this step");
      // Completing must never choose a decision branch implicitly:
      // on a decision node, or a task with several outgoing
      // connections, the branch has to be picked explicitly.
      if (node.kind === "gateway-if") {
        throw new Error("This is a decision. Pick one of its branches instead of completing it.");
      }
      if (node.kind !== "task" && node.kind !== "sub-process") {
        throw new Error("Only a step can be completed.");
      }
      if (!startedEvent) {
        throw new Error("Start this step before completing it, so the SOP acknowledgment and the handling time are recorded.");
      }
      requireNoPendingTransfer();
      requireAssignment();
      const starterId = String(startedEvent.actor_id ?? "");
      const sameStarter = starterId && actor.id ? starterId === actor.id : String(startedEvent.actor) === actor.name;
      // An accepted handoff continues the original visit: the
      // replacement completes work the original holder started, and
      // the original started event (and its elapsed time) stays.
      const acceptedHolder = !!actor.id && ownership.holderUserId === actor.id;
      if (!sameStarter && !acceptedHolder && !escalated && !ownership.assigneeUserId && !ownership.assigneeName) {
        throw new Error(`This step was started by ${String(startedEvent.actor)}. Only they can complete it.`);
      }
      await requireSopAck();
      const outgoing = graph.edges.filter((e) => e.from === node.id);
      if (!outgoing.length) throw new Error("This step has no outgoing connection.");
      let edge = outgoing[0];
      if (outgoing.length > 1) {
        const picked = outgoing.find((e) => e.id === input.edgeId);
        if (!picked) throw new Error("This step branches. Pick which connection to follow (edgeId).");
        edge = picked;
      }
      const next = graph.nodes.find((n) => n.id === edge.to);
      if (!next) throw new Error("This step has no outgoing connection.");
      await addEvent(tx, runId, entity, node, "completed", actor, input.idempotencyKey, input.note ?? "", at);
      await queueNode(tx, run, graph, next, actor, input.idempotencyKey, at);
    } else if (input.action === "reopen-step") {
      requireStatus(["running"], "reopen this step");
      if (!startedEvent) throw new Error("This step has not been started for this visit, so there is nothing to reopen.");
      requireNoPendingTransfer();
      requireAssignment();
      await addEvent(tx, runId, entity, node, "reopened", actor, input.idempotencyKey, input.note ?? "", at);
      await tx.prepare("UPDATE process_runs SET status='running' WHERE id=?").run(runId);
    } else if (input.action === "choose-branch") {
      requireStatus(["waiting-decision"], "choose a branch");
      if (node.kind !== "gateway-if") throw new Error("The current step is not a decision.");
      requireNoPendingTransfer();
      const edge = graph.edges.find((e) => e.id === input.edgeId && e.from === node.id);
      if (!edge) throw new Error("Pick one of the decision branches.");
      await addEvent(tx, runId, entity, node, "completed", actor, input.idempotencyKey, edge.label || edge.id, at);
      const next = graph.nodes.find((n) => n.id === edge.to);
      if (!next) throw new Error("That branch points at a missing step.");
      await queueNode(tx, run, graph, next, actor, input.idempotencyKey, at);
    } else if (input.action === "pause") {
      requireStatus(["running", "waiting-decision"], "pause this run");
      await addEvent(tx, runId, entity, node, "paused", actor, input.idempotencyKey, input.note ?? "", at);
      await tx.prepare("UPDATE process_runs SET status='paused' WHERE id=?").run(runId);
    } else if (input.action === "resume") {
      requireStatus(["paused"], "resume this run");
      await addEvent(tx, runId, entity, node, "resumed", actor, input.idempotencyKey, input.note ?? "", at);
      await tx.prepare("UPDATE process_runs SET status=? WHERE id=?")
        .run(node.kind === "gateway-if" ? "waiting-decision" : "running", runId);
    } else if (input.action === "escalate-check") {
      requireStatus(["running"], "check escalation");
      if (startedEvent) throw new Error("This step is already started, so it is claimed and cannot escalate.");
      const queued = [...detail.events].reverse().find(
        (e) => e.node_id === node.id && (e.event_type === "queued" || e.event_type === "reopened"));
      if (step && queued && escalationDue(step, String(queued.created_at), at)) {
        await addEvent(tx, runId, entity, node, "escalated", actor, input.idempotencyKey,
          `Unclaimed past ${step.responseMinutes} minutes; backup ${step.backupName || ownership.backupRole || step.backupRole} takes it.`, at,
          step.queue || "", ownership.backupRole || step.backupRole || "");
      } else {
        await addEvent(tx, runId, entity, node, "escalation-checked", actor, input.idempotencyKey, "Not due yet.", at);
      }
    } else {
      throw new Error("Unknown run action: " + input.action);
    }
    // Every move bumps the run revision, so a manager transfer
    // aimed at the state before this move conflicts instead of
    // landing on a visit that has already changed (R02).
    await tx.prepare("UPDATE process_runs SET revision=? WHERE id=?")
      .run((Number(run.revision ?? 1) || 1) + 1, runId);
    return { ...(await getRun(tx, entity, runId))!, duplicate: false };
  });
}

export async function ackSop(db: ActusDb, entity: string, sopId: string, sopVersion: string, personInput: ActorInput) {
  if (!sopId.trim() || !sopVersion.trim()) throw new Error("Name the SOP and the exact version being acknowledged.");
  const person = normalizeActor(personInput);
  // Keyed by stable user id for a session (person column), with the
  // display name kept alongside; legacy callers key by name.
  await db.prepare(
    `INSERT INTO process_sop_acks (entity,sop_id,sop_version,person,person_id,person_name,acked_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT (entity,sop_id,sop_version,person) DO UPDATE SET acked_at=EXCLUDED.acked_at,person_id=EXCLUDED.person_id,person_name=EXCLUDED.person_name`
  ).run(entity, sopId, sopVersion, person.id || person.name, person.id, person.name, nowIso());
  return { sopId, sopVersion, person: person.id || person.name, personId: person.id, personName: person.name };
}

/** Acknowledge the SOP on the run's current frozen step (B4). The
 *  client names only the run; the SOP id and version come from the
 *  published version the run is executing. */
export async function ackRunSop(db: ActusDb, entity: string, runId: string, actorInput: ActorInput) {
  const detail = await getRun(db, entity, runId);
  if (!detail) throw new Error("Run not found for this business.");
  const step = detail.currentStep;
  if (!step?.sopId || !step.sopVersion) throw new Error("The current step has no SOP to acknowledge.");
  const ack = await ackSop(db, entity, step.sopId, step.sopVersion, actorInput);
  return { ...ack, runId, stepId: step.id, stepTitle: step.title };
}

/** True when the current visit to a node has escalated to backup. */
export function runEscalated(events: Record<string, unknown>[], nodeId: string): boolean {
  const nodeEvents = events.filter((e) => e.node_id === nodeId);
  let visitStart = -1;
  nodeEvents.forEach((e, i) => {
    if (e.event_type === "queued" || e.event_type === "reopened") visitStart = i;
  });
  return nodeEvents.slice(visitStart + 1).some((e) => e.event_type === "escalated");
}

export async function sopAckedFor(
  db: ActusDb, entity: string, step: ProcessStep | null | undefined, actorInput: ActorInput
): Promise<boolean> {
  if (!step?.sopId || !step.sopVersion) return true;
  const actor = normalizeActor(actorInput);
  const ack = await db.prepare(
    "SELECT sop_version FROM process_sop_acks WHERE entity=? AND sop_id=? AND sop_version=? AND person=?"
  ).get(entity, step.sopId, step.sopVersion, actor.id || actor.name) as { sop_version: string } | undefined;
  return !sopAckNeeded(step, ack?.sop_version ?? null);
}

// --- Skill versions + AI proposals (IDs 32, 33, 36) -------------------------
export async function publishSkillVersion(
  db: ActusDb, entity: string, skillId: string,
  snapshot: Record<string, unknown>, examples: unknown[], approved: boolean, by: string
) {
  // Audit F42: publishing and approving are one transaction under a
  // per-skill lock. Approving the new version clears the old one in
  // the same unit, so there is never a moment with two approved
  // versions or none. Publishing a deliberate draft (approved false)
  // leaves the current approved version untouched.
  return inTransaction(db, async (tx) => {
    await advisoryLock(tx, "ai-skill:" + entity + ":" + skillId);
    const row = (await tx.prepare(
      "SELECT COALESCE(MAX(version_no),0) AS v FROM ai_skill_versions WHERE entity=? AND skill_id=?"
    ).get(entity, skillId)) as { v: number };
    const versionNo = Number(row.v) + 1;
    const id = newId("sv");
    if (approved) {
      await tx.prepare("UPDATE ai_skill_versions SET approved=0 WHERE entity=? AND skill_id=? AND approved=1")
        .run(entity, skillId);
    }
    await tx.prepare(
      `INSERT INTO ai_skill_versions (id,entity,skill_id,version_no,snapshot_json,examples_json,approved,created_by,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`
    ).run(id, entity, skillId, versionNo, JSON.stringify(snapshot), JSON.stringify(examples ?? []),
      approved ? 1 : 0, by, nowIso());
    return { id, skillId, versionNo, approved };
  });
}
export async function listSkillVersions(db: ActusDb, entity: string, skillId: string) {
  const rows = (await db.prepare(
    "SELECT * FROM ai_skill_versions WHERE entity=? AND skill_id=? ORDER BY version_no DESC"
  ).all(entity, skillId)) as Record<string, unknown>[];
  return rows.map((r) => ({ ...r, snapshot: JSON.parse(String(r.snapshot_json)), examples: JSON.parse(String(r.examples_json)) })) as (Record<string, unknown> & { snapshot: unknown; examples: unknown })[];
}
/** Rollback = approve an older version again; history is never rewritten. */
export async function approveSkillVersion(db: ActusDb, entity: string, skillId: string, versionNo: number) {
  // Audit F42: validate the target version exists before changing
  // anything, inside one transaction under the per-skill lock. A
  // failed approval used to clear the approved version first and
  // then throw, leaving the skill with nothing approved. Now an
  // invalid version preserves the current approval, and simultaneous
  // approvals serialize so exactly one version ends up approved.
  return inTransaction(db, async (tx) => {
    await advisoryLock(tx, "ai-skill:" + entity + ":" + skillId);
    const target = await tx.prepare(
      "SELECT id FROM ai_skill_versions WHERE entity=? AND skill_id=? AND version_no=?"
    ).get(entity, skillId, versionNo);
    if (!target) throw new Error("Skill version not found.");
    await tx.prepare("UPDATE ai_skill_versions SET approved=0 WHERE entity=? AND skill_id=? AND approved=1")
      .run(entity, skillId);
    const res = await tx.prepare(
      "UPDATE ai_skill_versions SET approved=1 WHERE entity=? AND skill_id=? AND version_no=?"
    ).run(entity, skillId, versionNo) as { changes?: number; rowCount?: number };
    if ((res.changes ?? res.rowCount ?? 1) === 0) throw new Error("Skill version not found.");
    return { skillId, approvedVersion: versionNo };
  });
}

export type SkillVersionRow = {
  version_no?: unknown; approved?: unknown;
  snapshot?: unknown; examples?: unknown;
};
/** The system prompt for running a skill: the APPROVED version's
 *  snapshot, never the live skill row, which may have been edited
 *  since approval. Returns null when no version is approved, so
 *  the caller decides the unapproved fallback explicitly. */
export function approvedSkillPrompt(versions: SkillVersionRow[]): { versionNo: number; system: string } | null {
  const approved = versions.find((v) => Number(v.approved) === 1);
  if (!approved) return null;
  const snap = (approved.snapshot && typeof approved.snapshot === "object")
    ? approved.snapshot as Record<string, unknown> : {};
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const examples = Array.isArray(approved.examples) && approved.examples.length
    ? JSON.stringify(approved.examples)
    : text(snap.examples);
  const parts = [
    text(snap.instructions) || "Draft the step output.",
    text(snap.contextNotes) ? "Context: " + text(snap.contextNotes) : "",
    text(snap.memoryNotes) ? "Memory: " + text(snap.memoryNotes) : "",
    examples ? "Examples: " + examples : "",
  ].filter(Boolean);
  return { versionNo: Number(approved.version_no) || 0, system: parts.join("\n") };
}


/** Review B4: the skill for a run comes from its frozen current
 *  step. A pinned skillVersion on that step wins over whatever is
 *  approved today; without a pin, the currently approved version of
 *  the step's skill runs. Editing a future draft (or approving a
 *  newer skill version) never changes an existing run's pinned skill. */
export function frozenStepSkillPrompt(
  step: ProcessStep | null | undefined, versions: SkillVersionRow[]
): { skillId: string; versionNo: number; system: string } | null {
  if (!step?.skillId) return null;
  const pinned = Number(step.skillVersion) || 0;
  if (pinned > 0) {
    const row = versions.find((v) => Number(v.version_no) === pinned);
    if (!row) return null;
    const prompt = approvedSkillPrompt([{ ...row, approved: 1 }]);
    return prompt ? { skillId: step.skillId, ...prompt } : null;
  }
  const prompt = approvedSkillPrompt(versions);
  return prompt ? { skillId: step.skillId, ...prompt } : null;
}

/** Resolve a linked record (picker fields, Review B3) to a title and
 *  a compact context string, from seed_rows or crm_records, scoped
 *  to the run's business (security review high 6). A record from
 *  another business reads as missing, so neither its title nor its
 *  context can land on this business's run or in a skill proposal.
 *  Seeded tables with no Entity column (users, audit trail, entity
 *  access, journal lines, and the other install-wide tables) fail
 *  closed: their rows carry no business to scope by, and several
 *  are exactly the tables a linked-record picker must never read.
 *  Returns null when the record does not exist in this business. */
export async function lookupLinkedRecord(
  db: ActusDb, entity: string, dbKey: string, recordId: string
): Promise<{ dbKey: string; recordId: string; title: string; context: string } | null> {
  if (!entity || !dbKey || !recordId) return null;
  const wanted = normalizeEntityTag(entity);
  try {
    if (dbKey.startsWith("crm:")) {
      const table = dbKey.slice(4);
      if (table !== "deals" && table !== "contacts" && table !== "companies") return null;
      const row = (await db.prepare("SELECT data FROM crm_records WHERE db=? AND id=?")
        .get(table, recordId)) as { data: string } | undefined;
      if (!row) return null;
      const data = JSON.parse(row.data) as Record<string, unknown>;
      if (normalizeEntityTag(data.entity) !== wanted) return null;
      return {
        dbKey, recordId, title: String(data.name ?? recordId),
        context: JSON.stringify(data).slice(0, 2000),
      };
    }
    const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key=?")
      .get(dbKey)) as { cols: string } | undefined;
    if (!dbRow) return null;
    const cols = JSON.parse(dbRow.cols) as [string, string?][];
    const entityIdx = cols.findIndex((c) => c[0] === "Entity");
    if (entityIdx < 0) return null;
    const row = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key=? AND id=?")
      .get(dbKey, recordId)) as { cells: string } | undefined;
    if (!row) return null;
    const cells = JSON.parse(row.cells) as unknown[];
    if (normalizeEntityTag(cells[entityIdx + 1]) !== wanted) return null;
    return {
      dbKey, recordId, title: String(cells[1] ?? recordId),
      context: cells.map((c) => String(c ?? "")).join(" | ").slice(0, 2000),
    };
  } catch {
    return null;
  }
}

// --- Typed workflow triggers (Review B6) -----------------------------------
//
// A trigger is a typed contract, not free text: event type, source
// form, an optional field filter, the published version to start,
// and Active/Paused. A matching form submission starts that version
// exactly once per event id; a duplicate event is ignored and a
// Paused workflow suppresses new starts. Preview evaluates the same
// contract against a sample payload and writes nothing.
export const TRIGGER_EVENT_TYPES = [
  "form-submitted", "quote-accepted", "invoice-overdue",
  "payment-received", "job-completed", "manual",
] as const;
export type TriggerEventType = (typeof TRIGGER_EVENT_TYPES)[number];
export type TriggerCondition = { field: string; op: string; value: unknown };
export type TriggerFilter = {
  field?: string; equals?: string; contains?: string;
  conditions?: TriggerCondition[];
};
export type WorkflowTrigger = {
  id: string; entity: string; workflow_id: string; map_id: string;
  event_type: string; source_id: string; filter_json: string;
  version_id: string; previous_version_id?: string; status: string;
  paused_reason?: string;
  created_by_id: string; updated_at: string;
  filter: TriggerFilter;
};
/** Typed conditions from a stored filter, legacy field/equals folded in. */
export function triggerConditions(filter: TriggerFilter | undefined): TriggerCondition[] {
  const out: TriggerCondition[] = [];
  for (const c of filter?.conditions ?? []) {
    if (c && typeof c.field === "string" && c.field && typeof c.op === "string" && c.op) {
      out.push({ field: c.field, op: c.op, value: c.value });
    }
  }
  if (filter?.field && filter.equals !== undefined && filter.equals !== "") {
    out.push({ field: filter.field, op: "eq", value: filter.equals });
  }
  if (filter?.field && filter.contains) {
    out.push({ field: filter.field, op: "contains", value: filter.contains });
  }
  return out;
}
export function evalTriggerCondition(c: TriggerCondition, payload: Record<string, unknown>): boolean {
  const actual = payload[c.field];
  const want = c.value;
  switch (c.op) {
    case "eq": return String(actual ?? "") === String(want ?? "");
    case "neq": return String(actual ?? "") !== String(want ?? "");
    case "gt": return Number(actual) > Number(want);
    case "gte": return Number(actual) >= Number(want);
    case "lt": return Number(actual) < Number(want);
    case "lte": return Number(actual) <= Number(want);
    case "contains": return String(actual ?? "").toLowerCase().includes(String(want ?? "").toLowerCase());
    case "in": {
      const list = Array.isArray(want) ? want.map(String) : String(want ?? "").split(",").map((x) => x.trim());
      return list.includes(String(actual ?? ""));
    }
    case "empty": return actual === undefined || actual === null || actual === "";
    case "not-empty": return !(actual === undefined || actual === null || actual === "");
    default: return false;
  }
}
function triggerFromRow(r: Record<string, unknown>): WorkflowTrigger {
  let filter: WorkflowTrigger["filter"] = {};
  try { filter = JSON.parse(String(r.filter_json || "{}")); } catch { filter = {}; }
  return { ...(r as unknown as WorkflowTrigger), filter };
}
export async function getWorkflowTrigger(db: ActusDb, entity: string, workflowId: string) {
  const row = (await db.prepare(
    "SELECT * FROM process_workflow_triggers WHERE entity=? AND workflow_id=?"
  ).get(entity, workflowId)) as Record<string, unknown> | undefined;
  return row ? triggerFromRow(row) : null;
}
export async function saveWorkflowTrigger(
  db: ActusDb, entity: string,
  input: {
    workflowId: string; mapId: string; eventType: string; sourceId?: string;
    filter?: TriggerFilter;
    versionId: string; status: string; pausedReason?: string;
  },
  actorInput: ActorInput
) {
  if (!input.workflowId || !input.mapId) throw new Error("Link a process tree before saving a trigger.");
  if (!(TRIGGER_EVENT_TYPES as readonly string[]).includes(input.eventType)) {
    throw new Error("Pick a trigger event: Form submitted, Quote accepted, Invoice overdue, Payment received, Job completed, or Manual only.");
  }
  if (input.status !== "Active" && input.status !== "Paused") {
    throw new Error("Trigger status is Active or Paused.");
  }
  if (input.eventType !== "manual") {
    if (!input.versionId) throw new Error("Publish a version and select it for the trigger.");
    const version = await getVersion(db, entity, input.versionId);
    if (!version) throw new Error("That published version does not exist for this business.");
    if (String(version.map_id) !== input.mapId) {
      throw new Error("That published version belongs to a different process tree.");
    }
  }
  const actor = normalizeActor(actorInput);
  const existing = await getWorkflowTrigger(db, entity, input.workflowId);
  const id = existing?.id ?? newId("trig");
  const cleanFilter: TriggerFilter = {
    ...(input.filter ?? {}),
    conditions: triggerConditions(input.filter).filter(
      (c) => !(input.filter?.field === c.field && (c.op === "eq" || c.op === "contains") && input.filter?.conditions === undefined)
    ),
  };
  const filterJson = JSON.stringify(cleanFilter);
  // R05: changing the selected version keeps the previous one on
  // the trigger, and Paused carries its reason, so the builder can
  // show what changed and why starts are suppressed.
  const previousVersionId =
    existing && existing.version_id && existing.version_id !== (input.versionId ?? "")
      ? existing.version_id
      : existing?.previous_version_id ?? "";
  const pausedReason =
    input.status === "Paused"
      ? (input.pausedReason ?? existing?.paused_reason ?? "Paused in the workflow builder.")
      : "";
  try {
    if (existing) {
      await db.prepare(
        `UPDATE process_workflow_triggers SET map_id=?,event_type=?,source_id=?,filter_json=?,version_id=?,previous_version_id=?,status=?,paused_reason=?,updated_at=? WHERE id=?`
      ).run(input.mapId, input.eventType, input.sourceId ?? "", filterJson, input.versionId ?? "",
        previousVersionId, input.status, pausedReason, nowIso(), id);
    } else {
      await db.prepare(
        `INSERT INTO process_workflow_triggers (id,entity,workflow_id,map_id,event_type,source_id,filter_json,version_id,previous_version_id,status,paused_reason,created_by_id,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(id, entity, input.workflowId, input.mapId, input.eventType, input.sourceId ?? "",
        filterJson, input.versionId ?? "", previousVersionId, input.status, pausedReason, actor.id, nowIso());
    }
  } catch {
    // Pre-migration install (0037 not applied yet): save the legacy
    // columns so the trigger still works; previous version and
    // paused reason land once the doctor applies the migration.
    if (existing) {
      await db.prepare(
        `UPDATE process_workflow_triggers SET map_id=?,event_type=?,source_id=?,filter_json=?,version_id=?,status=?,updated_at=? WHERE id=?`
      ).run(input.mapId, input.eventType, input.sourceId ?? "", filterJson, input.versionId ?? "",
        input.status, nowIso(), id);
    } else {
      await db.prepare(
        `INSERT INTO process_workflow_triggers (id,entity,workflow_id,map_id,event_type,source_id,filter_json,version_id,status,created_by_id,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`
      ).run(id, entity, input.workflowId, input.mapId, input.eventType, input.sourceId ?? "",
        filterJson, input.versionId ?? "", input.status, actor.id, nowIso());
    }
  }
  return getWorkflowTrigger(db, entity, input.workflowId);
}

export type TriggerEvent = {
  eventId: string; eventType: string; sourceId?: string;
  payload?: Record<string, unknown>; linkedTitle?: string;
  linkedDbKey?: string; linkedRecordId?: string;
};
/** Pure contract check shared by preview and firing. */
export function evaluateTrigger(
  trigger: Pick<WorkflowTrigger, "event_type" | "source_id" | "status" | "filter" | "version_id"> &
    Partial<Pick<WorkflowTrigger, "paused_reason">>,
  event: TriggerEvent, workflowStatus = ""
): { wouldStart: boolean; reason: string } {
  if (trigger.event_type !== event.eventType) {
    return { wouldStart: false, reason: `Event is ${event.eventType}; this trigger listens for ${trigger.event_type}.` };
  }
  if (trigger.source_id && trigger.source_id !== "*" && event.sourceId && trigger.source_id !== event.sourceId) {
    return { wouldStart: false, reason: "The event came from a different source than the trigger source." };
  }
  for (const c of triggerConditions(trigger.filter)) {
    if (!evalTriggerCondition(c, event.payload ?? {})) {
      return {
        wouldStart: false,
        reason: `Condition: ${c.field} ${c.op} ${JSON.stringify(c.value)} does not match "${String(event.payload?.[c.field] ?? "")}".`,
      };
    }
  }
  if (trigger.status !== "Active" || (workflowStatus && workflowStatus !== "Active")) {
    const why = trigger.paused_reason ? ` ${trigger.paused_reason}` : "";
    return { wouldStart: false, reason: `Paused: new starts are suppressed until the workflow is Active.${why}` };
  }
  if (!trigger.version_id) return { wouldStart: false, reason: "No published version is selected for this trigger." };
  return { wouldStart: true, reason: "Matching event: the selected published version would start once." };
}

export async function workflowRowForTrigger(db: ActusDb, workflowId: string) {
  try {
    const row = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key=? AND id=?")
      .get("workflows:workflows", workflowId)) as { cells: string } | undefined;
    if (!row) return null;
    const cells = JSON.parse(row.cells) as unknown[];
    return { title: String(cells[1] ?? ""), status: String(cells[4] ?? ""), entity: String(cells[7] ?? "") };
  } catch {
    return null;
  }
}

/** Fire one trigger for one event. Duplicate event ids are ignored;
 *  suppressed and non-matching events are recorded so a replay after
 *  unpausing still cannot start a second run from the same event. */
export async function fireWorkflowTrigger(
  db: ActusDb, entity: string, trigger: WorkflowTrigger,
  event: TriggerEvent, actorInput: ActorInput, at = nowIso()
) {
  const prior = (await db.prepare(
    "SELECT * FROM process_trigger_events WHERE entity=? AND trigger_id=? AND event_id=?"
  ).get(entity, trigger.id, event.eventId)) as Record<string, unknown> | undefined;
  if (prior && prior.status !== "failed") {
    return { started: false, duplicate: true, status: String(prior.status), runId: String(prior.run_id ?? ""), reason: "Duplicate event ignored: this event was already processed." };
  }
  const wf = await workflowRowForTrigger(db, trigger.workflow_id);
  const verdict = evaluateTrigger(trigger, event, wf?.status ?? "");
  const recordEvent = async (status: string, runId: string) => {
    if (prior) {
      await db.prepare("UPDATE process_trigger_events SET status=?,run_id=? WHERE id=?")
        .run(status, runId, String(prior.id));
    } else {
      await db.prepare(
        `INSERT INTO process_trigger_events (id,entity,trigger_id,workflow_id,event_id,source_id,status,run_id,payload_json,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`
      ).run(newId("tev"), entity, trigger.id, trigger.workflow_id, event.eventId,
        event.sourceId ?? "", status, runId, JSON.stringify(event.payload ?? {}).slice(0, 4000), at);
    }
  };
  if (!verdict.wouldStart) {
    const status = /Paused/.test(verdict.reason) ? "suppressed" : "no-match";
    await recordEvent(status, "");
    return { started: false, duplicate: false, status, runId: "", reason: verdict.reason };
  }
  try {
    const { run, created } = await startRun(db, entity, {
      versionId: trigger.version_id,
      linkedDbKey: event.linkedDbKey ?? "", linkedRecordId: event.linkedRecordId ?? "",
      linkedTitle: event.linkedTitle || wf?.title || "Form submission",
      workflowId: trigger.workflow_id, triggerId: trigger.id,
      idempotencyKey: `trigger:${trigger.id}:${event.eventId}`,
    }, actorInput, at);
    await recordEvent("started", String(run.id));
    return { started: created, duplicate: !created, status: "started", runId: String(run.id), reason: verdict.reason };
  } catch (err) {
    await recordEvent("failed", "").catch(() => undefined);
    throw err;
  }
}

/** Every Active form-submitted trigger in the business whose source
 *  matches this form. Called by the website form submit route. */
export async function fireFormSubmittedTriggers(
  db: ActusDb, entity: string,
  event: { formId: string; eventId: string; payload?: Record<string, unknown>; linkedTitle?: string; linkedRecordId?: string },
  actorInput: ActorInput = { id: "", name: "Form submission", role: "" }
) {
  let rows: Record<string, unknown>[] = [];
  try {
    rows = (await db.prepare(
      "SELECT * FROM process_workflow_triggers WHERE entity=? AND event_type=?"
    ).all(entity, "form-submitted")) as Record<string, unknown>[];
  } catch {
    return []; // pre-migration install: submissions still save
  }
  const results = [];
  for (const row of rows) {
    const trigger = triggerFromRow(row);
    if (trigger.source_id && trigger.source_id !== "*" && trigger.source_id !== event.formId) continue;
    results.push({
      triggerId: trigger.id, workflowId: trigger.workflow_id,
      ...(await fireWorkflowTrigger(db, entity, trigger, {
        eventId: event.eventId, eventType: "form-submitted", sourceId: event.formId,
        payload: event.payload, linkedTitle: event.linkedTitle,
        linkedDbKey: "website:form-submissions", linkedRecordId: event.linkedRecordId ?? event.eventId,
      }, actorInput)),
    });
  }
  return results;
}

export async function createProposal(
  db: ActusDb, entity: string,
  input: {
    runId?: string; nodeId?: string; stepId?: string; skillId?: string; skillVersion?: number;
    model?: string; beforeText?: string; afterText: string; costUsd?: number;
    minutesSaved?: number; error?: string; expiresAt?: string; idempotencyKey: string;
    // A01 explanation ledger: provider reference only, never a key.
    provider?: string; providerKeyId?: string; promptVersion?: string;
    evidence?: unknown; owner?: string; requestedAction?: string;
    sourceRevision?: string; latencyMs?: number;
    inputTokens?: number; outputTokens?: number;
  }, by: string, at = nowIso()
) {
  const existing = (await db.prepare(
    "SELECT * FROM ai_step_proposals WHERE entity=? AND idempotency_key=?"
  ).get(entity, input.idempotencyKey)) as Record<string, unknown> | undefined;
  if (existing) return { proposal: existing, created: false };
  const id = newId("prop");
  const expires = input.expiresAt || new Date(Date.parse(at) + 24 * 3600_000).toISOString();
  const baseArgs = [id, entity, input.runId ?? "", input.nodeId ?? "", input.stepId ?? "", input.skillId ?? "",
    input.skillVersion ?? 0, input.model ?? "", input.beforeText ?? "", input.afterText,
    input.error ? "error" : "pending", "", expires, input.costUsd ?? 0, input.minutesSaved ?? 0,
    input.error ?? "", input.idempotencyKey, by, at, ""];
  try {
    await db.prepare(
      `INSERT INTO ai_step_proposals (id,entity,run_id,node_id,step_id,skill_id,skill_version,model,before_text,after_text,status,reviewer,expires_at,cost_usd,minutes_saved,error,idempotency_key,created_by,created_at,decided_at,provider,provider_key_id,prompt_version,evidence_json,owner,requested_action,source_revision,latency_ms,input_tokens,output_tokens)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(...baseArgs, input.provider ?? "", input.providerKeyId ?? "", input.promptVersion ?? "",
      JSON.stringify(input.evidence ?? []), input.owner ?? by, input.requestedAction ?? "",
      input.sourceRevision ?? "", input.latencyMs ?? 0, input.inputTokens ?? 0, input.outputTokens ?? 0);
  } catch (err) {
    // Pre-0039 install: record the proposal without the A01 ledger
    // columns rather than losing the draft.
    if (!/provider|evidence_json|column .* does not exist/i.test(err instanceof Error ? err.message : String(err))) throw err;
    await db.prepare(
      `INSERT INTO ai_step_proposals (id,entity,run_id,node_id,step_id,skill_id,skill_version,model,before_text,after_text,status,reviewer,expires_at,cost_usd,minutes_saved,error,idempotency_key,created_by,created_at,decided_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(...baseArgs);
  }
  const proposal = await db.prepare("SELECT * FROM ai_step_proposals WHERE id=?").get(id);
  return { proposal: proposal as Record<string, unknown>, created: true };
}
export async function decideProposal(
  db: ActusDb, entity: string, proposalId: string,
  decision: "approved" | "rejected", reviewer: string,
  currentText?: string, at = nowIso(),
  opts: { editedAfterText?: string; currentRevision?: string } = {}
) {
  const p = (await db.prepare("SELECT * FROM ai_step_proposals WHERE id=? AND entity=?").get(proposalId, entity)) as
    Record<string, unknown> | undefined;
  if (!p) throw new Error("Proposal not found for this business.");
  if (p.status !== "pending") throw new Error(`This proposal is already ${p.status}.`);
  if (Date.parse(String(p.expires_at)) < Date.parse(at)) {
    await db.prepare("UPDATE ai_step_proposals SET status='expired',reviewer=?,decided_at=? WHERE id=?")
      .run(reviewer, at, proposalId);
    throw new Error("This proposal expired before review. Run the skill again for a fresh draft.");
  }
  if (decision === "approved" && opts.editedAfterText !== undefined && opts.editedAfterText !== String(p.after_text)) {
    throw new Error("This proposal was edited after review began, so it needs review again before approval.");
  }
  if (decision === "approved" && opts.currentRevision !== undefined && String(p.source_revision ?? "") !== "" && opts.currentRevision !== String(p.source_revision)) {
    await db.prepare("UPDATE ai_step_proposals SET status='expired',reviewer=?,decided_at=? WHERE id=?")
      .run(reviewer, at, proposalId);
    throw new Error("The source record changed since this draft was made, so the stale proposal was rejected. Run the skill again.");
  }
  if (decision === "approved" && currentText !== undefined && currentText !== String(p.before_text)) {
    await db.prepare("UPDATE ai_step_proposals SET status='expired',reviewer=?,decided_at=? WHERE id=?")
      .run(reviewer, at, proposalId);
    throw new Error("The source changed since this draft was made, so the stale proposal was rejected. Run the skill again.");
  }
  await db.prepare("UPDATE ai_step_proposals SET status=?,reviewer=?,decided_at=? WHERE id=?")
    .run(decision, reviewer, at, proposalId);
  return db.prepare("SELECT * FROM ai_step_proposals WHERE id=?").get(proposalId);
}
export async function listProposals(db: ActusDb, entity: string, runId = "") {
  const rows = (runId
    ? await db.prepare("SELECT * FROM ai_step_proposals WHERE entity=? AND run_id=? ORDER BY created_at DESC").all(entity, runId)
    : await db.prepare("SELECT * FROM ai_step_proposals WHERE entity=? ORDER BY created_at DESC LIMIT 100").all(entity)
  ) as Record<string, unknown>[];
  return {
    proposals: rows,
    metrics: proposalMetrics(rows.map((r) => ({
      status: String(r.status), costUsd: Number(r.cost_usd) || 0,
      minutesSaved: Number(r.minutes_saved) || 0, error: String(r.error ?? ""),
    }))),
  };
}
