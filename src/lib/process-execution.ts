// Executable workflows + AI at the step (Batch C, Dec 14, 2026,
// scorecard IDs 13-20, 32, 33, 36). Actus's own implementation of
// the BPIC builder experience: human purple, tool orange, AI red
// step cards, Current plus Future A/B/C designs, cost and time on
// every card, and routed arrows with decisions and merges. On top
// of the drawing sits the runner: a published version is immutable,
// a run binds to one job or order, and every step records queued,
// started, completed, and reopened events so waiting time, handling
// time, and rework are measured, not guessed.

import crypto from "node:crypto";
import type { ActusDb } from "./db";

export type AssigneeKind = "person" | "tool" | "ai" | "other";
export type ExecutionMode = "human" | "ai-assisted" | "ai-executed" | "automated";
export type Phase = "current" | "afterA" | "afterB" | "afterC";
export const PHASES: Phase[] = ["current", "afterA", "afterB", "afterC"];
export const PHASE_LABELS: Record<Phase, string> = {
  current: "Current", afterA: "Future A", afterB: "Future B", afterC: "Future C",
};
// BPIC card colors, replicated as the design language.
export const STEP_KIND_COLORS: Record<AssigneeKind, string> = {
  person: "#7c6bd9", tool: "#dd7f2e", ai: "#c73e2c", other: "#62666d",
};

export type ProcessStep = {
  id: string; title: string; details?: string; role?: string;
  assigneeKind?: AssigneeKind; assigneeName?: string;
  executionMode?: ExecutionMode;
  queue?: string; backupRole?: string; responseMinutes?: number;
  minutesPerRun?: number; reworkMinutesPerRun?: number; waitMinutesPerRun?: number;
  hourlyRate?: number; timesPerMonth?: number;
  toolName?: string; toolCostPerMonth?: number;
  aiInputTokens?: number; aiOutputTokens?: number;
  aiInputRate?: number; aiOutputRate?: number;
  sopId?: string; sopVersion?: string;
  skillId?: string; skillVersion?: number;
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
  /** Runs a month the tightest human step can carry at 160 hours. */
  capacityRunsPerMonth: number | null;
  estimates: number; verified: boolean;
};
export function summarizeDesign(phase: Phase, graph: ProcessGraph | null | undefined): DesignSummary {
  const steps = graph?.steps ?? [];
  let labor = 0, cost = 0, wait = 0, handling = 0, estimates = 0;
  let capacity: number | null = null;
  for (const s of steps) {
    labor += stepLaborHoursPerMonth(s);
    cost += stepMonthlyCost(s);
    wait += num(s.waitMinutesPerRun);
    handling += num(s.minutesPerRun) + num(s.reworkMinutesPerRun);
    if (stepIsEstimate(s)) estimates++;
    const mins = num(s.minutesPerRun) + num(s.reworkMinutesPerRun);
    if (stepKind(s) === "person" && mins > 0) {
      const cap = Math.floor((160 * 60) / mins);
      capacity = capacity === null ? cap : Math.min(capacity, cap);
    }
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    phase, label: PHASE_LABELS[phase], steps: steps.length,
    laborHoursPerMonth: r2(labor), costPerMonth: r2(cost),
    waitMinutesPerRun: wait, handlingMinutesPerRun: handling,
    capacityRunsPerMonth: capacity, estimates,
    verified: steps.length > 0 && estimates === 0,
  };
}
/** ID 13: compare all four designs side by side. */
export function compareDesigns(graphs: Partial<Record<Phase, ProcessGraph | null>>) {
  return PHASES.map((p) => summarizeDesign(p, graphs[p]));
}

export function graphHash(graph: ProcessGraph): string {
  return crypto.createHash("sha256").update(JSON.stringify(graph)).digest("hex");
}
export function validateGraph(graph: ProcessGraph): string[] {
  const errors: string[] = [];
  const ids = new Set((graph.nodes ?? []).map((n) => n.id));
  if (!(graph.nodes ?? []).some((n) => n.kind === "start")) errors.push("The design has no Start node.");
  if (!(graph.nodes ?? []).some((n) => n.kind === "end")) errors.push("The design has no End node.");
  for (const e of graph.edges ?? []) {
    if (!ids.has(e.from) || !ids.has(e.to)) errors.push(`Connection ${e.id} points at a missing node.`);
  }
  for (const n of graph.nodes ?? []) {
    if (n.kind === "task" && !(graph.steps ?? []).some((s) => s.id === n.stepId)) {
      errors.push(`Step card "${n.title}" has no step details.`);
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
  if (!limit || !step.backupRole) return false;
  return Date.parse(nowIso) - Date.parse(queuedAtIso) > limit * 60000;
}
/** ID 18: a changed SOP version needs a fresh acknowledgment. */
export function sopAckNeeded(step: ProcessStep, ackedVersion: string | null): boolean {
  return !!step.sopId && !!step.sopVersion && ackedVersion !== step.sopVersion;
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
    "SELECT id,phase,version_no,graph_hash,published_by,published_at FROM process_versions WHERE entity=? AND map_id=? ORDER BY published_at DESC"
  ).all(entity, mapId);
}
export async function recordDesignChoice(
  db: ActusDb, entity: string, mapId: string, phase: Phase, by: string, note = ""
) {
  await db.prepare(
    `INSERT INTO process_design_choices (entity,map_id,chosen_phase,chosen_by,chosen_at,note) VALUES (?,?,?,?,?,?)
     ON CONFLICT (entity,map_id) DO UPDATE SET chosen_phase=EXCLUDED.chosen_phase,chosen_by=EXCLUDED.chosen_by,chosen_at=EXCLUDED.chosen_at,note=EXCLUDED.note`
  ).run(entity, mapId, phase, by, nowIso(), note);
  return { mapId, chosenPhase: phase, chosenBy: by };
}
export async function getDesignChoice(db: ActusDb, entity: string, mapId: string) {
  return (await db.prepare("SELECT * FROM process_design_choices WHERE entity=? AND map_id=?").get(entity, mapId)) ?? null;
}

function nextNodes(graph: ProcessGraph, nodeId: string): ProcessNode[] {
  return graph.edges.filter((e) => e.from === nodeId)
    .map((e) => graph.nodes.find((n) => n.id === e.to)).filter(Boolean) as ProcessNode[];
}
async function addEvent(
  db: ActusDb, runId: string, entity: string, node: ProcessNode | null,
  type: string, actor: string, key: string, note = "", at = nowIso()
): Promise<boolean> {
  const existing = await db.prepare(
    "SELECT id FROM process_step_events WHERE run_id=? AND idempotency_key=?"
  ).get(runId, key);
  if (existing) return false;
  const step = node?.stepId ? undefined : undefined;
  void step;
  await db.prepare(
    `INSERT INTO process_step_events (id,run_id,entity,node_id,step_id,event_type,actor,queue,assigned_role,note,idempotency_key,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(newId("ev"), runId, entity, node?.id ?? "", node?.stepId ?? "", type, actor, "", "", note, key, at);
  return true;
}
async function queueNode(
  db: ActusDb, run: Record<string, unknown>, graph: ProcessGraph,
  node: ProcessNode, actor: string, keyPrefix: string, at = nowIso()
): Promise<string> {
  // Merge and start pass straight through; a decision waits for a
  // chosen branch; a task queues for its role; End completes the run.
  let current: ProcessNode | undefined = node;
  let guard = 0;
  while (current && guard++ < 50) {
    if (current.kind === "end") {
      await addEvent(db, String(run.id), String(run.entity), current, "completed", actor, keyPrefix + ":end", "", at);
      await db.prepare("UPDATE process_runs SET status='completed',current_node_id=?,completed_at=? WHERE id=?")
        .run(current.id, at, String(run.id));
      return "completed";
    }
    if (current.kind === "gateway-if") {
      await addEvent(db, String(run.id), String(run.entity), current, "queued", actor, keyPrefix + ":decision:" + current.id, "", at);
      await db.prepare("UPDATE process_runs SET status='waiting-decision',current_node_id=? WHERE id=?").run(current.id, String(run.id));
      return "waiting-decision";
    }
    if (current.kind === "task" || current.kind === "sub-process") {
      const step = graph.steps.find((s) => s.id === current!.stepId);
      const existing = await db.prepare(
        "SELECT id FROM process_step_events WHERE run_id=? AND idempotency_key=?"
      ).get(String(run.id), keyPrefix + ":queued:" + current.id);
      if (!existing) {
        await db.prepare(
          `INSERT INTO process_step_events (id,run_id,entity,node_id,step_id,event_type,actor,queue,assigned_role,note,idempotency_key,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
        ) .run(newId("ev"), String(run.id), String(run.entity), current.id, current.stepId ?? "", "queued", actor,
          step?.queue || step?.role || "", step?.role || step?.assigneeName || "", "", keyPrefix + ":queued:" + current.id, at);
      }
      await db.prepare("UPDATE process_runs SET status='running',current_node_id=? WHERE id=?").run(current.id, String(run.id));
      return "running";
    }
    current = nextNodes(graph, current.id)[0];
  }
  throw new Error("The design has no reachable step or End from here.");
}

export async function startRun(
  db: ActusDb, entity: string,
  input: { versionId: string; phase?: Phase; linkedDbKey?: string; linkedRecordId?: string; linkedTitle?: string; idempotencyKey: string },
  actor: string, at = nowIso()
) {
  const existing = (await db.prepare(
    "SELECT * FROM process_runs WHERE entity=? AND idempotency_key=?"
  ).get(entity, input.idempotencyKey)) as Record<string, unknown> | undefined;
  if (existing) return { run: existing, created: false };
  const version = await getVersion(db, entity, input.versionId);
  if (!version) throw new Error("Publish a version first, then start a run from it.");
  // A run starts from the design on screen: a version published
  // from another phase (Current vs Future A/B/C) is never silently
  // substituted just because it was published most recently.
  if (input.phase && version.phase !== input.phase) {
    throw new Error(`That published version is ${String(version.phase)}, not ${input.phase}. Publish the ${input.phase} design, then start the run.`);
  }
  const run: Record<string, unknown> = {
    id: newId("run"), entity, version_id: input.versionId, map_id: version.map_id,
    linked_db_key: input.linkedDbKey ?? "", linked_record_id: input.linkedRecordId ?? "",
    linked_title: input.linkedTitle ?? "", status: "running", current_node_id: "",
    idempotency_key: input.idempotencyKey, started_by: actor, started_at: at, completed_at: "",
  };
  await db.prepare(
    `INSERT INTO process_runs (id,entity,version_id,map_id,linked_db_key,linked_record_id,linked_title,status,current_node_id,idempotency_key,started_by,started_at,completed_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(String(run.id), entity, String(run.version_id), String(run.map_id), String(run.linked_db_key), String(run.linked_record_id),
    String(run.linked_title), String(run.status), "", String(run.idempotency_key), actor, at, "");
  const start = version.graph.nodes.find((n) => n.kind === "start");
  if (!start) throw new Error("The published design has no Start node.");
  const first = nextNodes(version.graph, start.id)[0];
  if (!first) throw new Error("The published design has no step after Start.");
  run.status = await queueNode(db, run, version.graph, first, actor, "start", at);
  const fresh = await db.prepare("SELECT * FROM process_runs WHERE id=?").get(String(run.id));
  return { run: fresh as Record<string, unknown>, created: true };
}

export async function getRun(db: ActusDb, entity: string, runId: string) {
  const run = (await db.prepare("SELECT * FROM process_runs WHERE id=? AND entity=?").get(runId, entity)) as
    Record<string, unknown> | undefined;
  if (!run) return null;
  const events = (await db.prepare(
    "SELECT node_id,step_id,event_type,actor,queue,assigned_role,note,created_at FROM process_step_events WHERE run_id=? ORDER BY created_at, id"
  ).all(runId)) as Record<string, unknown>[];
  const version = await getVersion(db, entity, String(run.version_id));
  return {
    run, graph: version?.graph ?? null, phase: version?.phase ?? "",
    versionNo: version?.version_no ?? null,
    events,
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
  actor: string, at = nowIso()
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
    const requireAssignment = () => {
      // A named assignee owns the step. After an escalation the
      // backup queue owns it, so any signed-in person may take it.
      const assignee = (step?.assigneeName || "").trim();
      if (assignee && actor !== assignee && !escalated) {
        throw new Error(`This step is assigned to ${assignee}. Only they can move it.`);
      }
    };
    const requireSopAck = async () => {
      if (step?.sopId && step.sopVersion) {
        // Acks are stored per version, so a person can hold rows for
        // v2 and v3 at once. Ask for this step's exact version.
        const ack = await tx.prepare(
          "SELECT sop_version FROM process_sop_acks WHERE entity=? AND sop_id=? AND sop_version=? AND person=?"
        ).get(entity, step.sopId, step.sopVersion, actor) as { sop_version: string } | undefined;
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
      requireAssignment();
      await requireSopAck();
      await addEvent(tx, runId, entity, node, "started", actor, input.idempotencyKey, input.note ?? "", at);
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
      requireAssignment();
      if (String(startedEvent.actor) !== actor && !escalated && !(step?.assigneeName || "").trim()) {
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
      requireAssignment();
      await addEvent(tx, runId, entity, node, "reopened", actor, input.idempotencyKey, input.note ?? "", at);
      await tx.prepare("UPDATE process_runs SET status='running' WHERE id=?").run(runId);
    } else if (input.action === "choose-branch") {
      requireStatus(["waiting-decision"], "choose a branch");
      if (node.kind !== "gateway-if") throw new Error("The current step is not a decision.");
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
        await tx.prepare(
          `INSERT INTO process_step_events (id,run_id,entity,node_id,step_id,event_type,actor,queue,assigned_role,note,idempotency_key,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
        ).run(newId("ev"), runId, entity, node.id, node.stepId ?? "", "escalated", actor,
          step.queue || "", step.backupRole || "", `Unclaimed past ${step.responseMinutes} minutes; backup ${step.backupRole} takes it.`,
          input.idempotencyKey, at);
      } else {
        await addEvent(tx, runId, entity, node, "escalation-checked", actor, input.idempotencyKey, "Not due yet.", at);
      }
    } else {
      throw new Error("Unknown run action: " + input.action);
    }
    return { ...(await getRun(tx, entity, runId))!, duplicate: false };
  });
}

export async function ackSop(db: ActusDb, entity: string, sopId: string, sopVersion: string, person: string) {
  if (!sopId.trim() || !sopVersion.trim()) throw new Error("Name the SOP and the exact version being acknowledged.");
  await db.prepare(
    `INSERT INTO process_sop_acks (entity,sop_id,sop_version,person,acked_at) VALUES (?,?,?,?,?)
     ON CONFLICT (entity,sop_id,sop_version,person) DO UPDATE SET acked_at=EXCLUDED.acked_at`
  ).run(entity, sopId, sopVersion, person, nowIso());
  return { sopId, sopVersion, person };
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

export async function createProposal(
  db: ActusDb, entity: string,
  input: {
    runId?: string; nodeId?: string; stepId?: string; skillId?: string; skillVersion?: number;
    model?: string; beforeText?: string; afterText: string; costUsd?: number;
    minutesSaved?: number; error?: string; expiresAt?: string; idempotencyKey: string;
  }, by: string, at = nowIso()
) {
  const existing = (await db.prepare(
    "SELECT * FROM ai_step_proposals WHERE entity=? AND idempotency_key=?"
  ).get(entity, input.idempotencyKey)) as Record<string, unknown> | undefined;
  if (existing) return { proposal: existing, created: false };
  const id = newId("prop");
  const expires = input.expiresAt || new Date(Date.parse(at) + 24 * 3600_000).toISOString();
  await db.prepare(
    `INSERT INTO ai_step_proposals (id,entity,run_id,node_id,step_id,skill_id,skill_version,model,before_text,after_text,status,reviewer,expires_at,cost_usd,minutes_saved,error,idempotency_key,created_by,created_at,decided_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, entity, input.runId ?? "", input.nodeId ?? "", input.stepId ?? "", input.skillId ?? "",
    input.skillVersion ?? 0, input.model ?? "", input.beforeText ?? "", input.afterText,
    input.error ? "error" : "pending", "", expires, input.costUsd ?? 0, input.minutesSaved ?? 0,
    input.error ?? "", input.idempotencyKey, by, at, "");
  const proposal = await db.prepare("SELECT * FROM ai_step_proposals WHERE id=?").get(id);
  return { proposal: proposal as Record<string, unknown>, created: true };
}
export async function decideProposal(
  db: ActusDb, entity: string, proposalId: string,
  decision: "approved" | "rejected", reviewer: string,
  currentText?: string, at = nowIso()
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
