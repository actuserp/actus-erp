// R03/R04 (Dec 16, 2026): one server work-queue projection and the
// constraint ranking built on it.
//
// The projection is the single source My Day, the process tree
// badges, and the constraint drilldown read. An open visit is one
// run sitting on one node of one published version for one visit:
// a loop back to the same node is a new visit with its own key,
// wait, and claimant, never merged into the earlier visit. Paused
// runs sit in their own bucket and never count as waiting work.
// Runs with no linked job or order sit in the unlinked bucket:
// visible, counted, and never attributed to a job they do not name.
//
// R04 ranking retires the additive score (queued hours plus eight
// per missed date plus historical pain). Candidates rank only on
// work that is blocked or waiting right now, lexicographically:
// overdue jobs affected, then oldest overdue, then eligible labor,
// then stable id. History is context beside the ranking and can
// never outrank a waiting job: a step with 132 completed runs and
// a clear queue is not a candidate at all.

import crypto from "node:crypto";
import type { ActusDb } from "./db";
import {
  listProcessUsers,
  type ProcessGraph,
  type ProcessStep,
  type ProcessUser,
} from "./process-execution";

export type WorkQueueState = "waiting" | "blocked" | "active" | "paused";

export type WorkQueueVisit = {
  /** business/run/version/node/visit: stable across reloads. */
  key: string;
  entity: string;
  runId: string;
  workflowId: string;
  mapId: string;
  versionId: string;
  versionNo: number | null;
  nodeId: string;
  stepId: string;
  /** 1 for the first time this run reached the node, 2 after a loop. */
  visit: number;
  visitEventId: string;
  title: string;
  stepTitle: string;
  category: string;
  dependencyLinked: boolean;
  state: WorkQueueState;
  runStatus: string;
  claimant: { id: string; name: string } | null;
  role: string;
  queue: string;
  eligibleUserIds: string[];
  eligibleCount: number;
  /** A named role or person with nobody eligible to take the work. */
  vacancy: boolean;
  vacancySince: string;
  queuedAt: string;
  startedAt: string;
  waitMinutes: number;
  handlingMinutes: number;
  slaMinutes: number | null;
  slaDueAt: string;
  slaRemainingMinutes: number | null;
  slaOverdueMinutes: number;
  remainingLaborMinutes: number;
  linked: {
    dbKey: string;
    recordId: string;
    title: string;
    dueAt: string;
    overdue: boolean;
  } | null;
  bucket: "linked" | "unlinked";
  blockedActions: { action: string; reason: string }[];
  nextAction: { action: string; label: string; role: string };
  escalated: boolean;
  href: string;
  revision: string;
};

export type WorkQueueBadge = {
  open: number;
  waiting: number;
  blocked: number;
  active: number;
  paused: number;
  unlinked: number;
  slaOverdue: number;
  oldestWaitMinutes: number;
  topDelayKey: string;
};

export type WorkQueueProjection = {
  entity: string;
  generatedAt: string;
  /** Changes whenever any open visit changes; clients compare it
   *  instead of diffing rows. */
  revision: string;
  open: WorkQueueVisit[];
  paused: WorkQueueVisit[];
  unlinked: WorkQueueVisit[];
  badgesByMap: Record<string, WorkQueueBadge>;
  badgesByWorkflow: Record<string, WorkQueueBadge>;
  summary: {
    open: number;
    waiting: number;
    blocked: number;
    active: number;
    paused: number;
    unlinked: number;
    slaOverdue: number;
    topDelay: WorkQueueVisit | null;
    oldestVacancy: WorkQueueVisit | null;
    activeNextAction: { visitKey: string; action: string; label: string; role: string } | null;
  };
  history: { mapId: string; nodeId: string; completedRuns: number }[];
};

export type WorkQueueRunRow = Record<string, unknown>;
export type WorkQueueEventRow = Record<string, unknown>;

export type WorkQueueInput = {
  entity: string;
  now: string;
  runs: WorkQueueRunRow[];
  versions: { id: string; map_id?: unknown; version_no?: unknown; graph: ProcessGraph }[];
  events: WorkQueueEventRow[];
  users: ProcessUser[];
  /** mapId -> workflow/category, resolved server-side. */
  mapMeta?: Record<string, { workflowId?: string; category?: string }>;
  /** "dbKey:recordId" -> due date (YYYY-MM-DD or ISO). */
  linkedDue?: Record<string, string>;
  /** "sopId@sopVersion" -> person keys (id or name) who acknowledged. */
  sopAcks?: Record<string, string[]>;
  history?: { mapId: string; nodeId: string; completedRuns: number }[];
};

const str = (v: unknown) => (v == null ? "" : String(v));
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
};
const minutesBetween = (from: string, to: string) => {
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 60000)) : 0;
};
function hash(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

function eligibleFor(
  step: ProcessStep | undefined,
  users: ProcessUser[],
  escalated: boolean
): { ids: string[]; vacancy: boolean; role: string; queue: string } {
  const byName = (name?: string) =>
    users.find((u) => u.name === (name ?? "").trim())?.id ?? "";
  const membersOf = (role?: string) =>
    (role ?? "").trim()
      ? users.filter((u) => u.role === (role ?? "").trim()).map((u) => u.id)
      : [];
  if (!step) return { ids: users.map((u) => u.id), vacancy: false, role: "", queue: "" };
  if (escalated) {
    const backupId = (step.backupUserId || "").trim() || byName(step.backupName);
    const ids = backupId ? [backupId] : membersOf(step.backupRole);
    const named = !!(step.backupName || step.backupRole || step.backupUserId);
    return {
      ids,
      vacancy: named && ids.length === 0,
      role: (step.backupRole || step.role || "").trim(),
      queue: (step.queue || "").trim(),
    };
  }
  const assigneeId = (step.assigneeUserId || "").trim() || byName(step.assigneeName);
  if (assigneeId) {
    return { ids: [assigneeId], vacancy: false, role: (step.role || "").trim(), queue: (step.queue || "").trim() };
  }
  if ((step.assigneeName || "").trim()) {
    // A named person who is not an active user in this business:
    // the work is uncovered until someone reassigns it.
    return { ids: [], vacancy: true, role: (step.role || "").trim(), queue: (step.queue || "").trim() };
  }
  const role = (step.role || step.queue || "").trim();
  const ids = [...new Set([...membersOf(step.role), ...membersOf(step.queue)])];
  if (role) return { ids, vacancy: ids.length === 0, role, queue: (step.queue || "").trim() };
  return { ids: users.map((u) => u.id), vacancy: false, role: "", queue: "" };
}

function badgeFor(visits: WorkQueueVisit[]): WorkQueueBadge {
  const open = visits.filter((v) => v.state !== "paused");
  const delay = open
    .filter((v) => v.state === "waiting" || v.state === "blocked")
    .sort((a, b) => b.waitMinutes - a.waitMinutes || a.key.localeCompare(b.key))[0];
  return {
    open: open.length,
    waiting: open.filter((v) => v.state === "waiting").length,
    blocked: open.filter((v) => v.state === "blocked").length,
    active: open.filter((v) => v.state === "active").length,
    paused: visits.filter((v) => v.state === "paused").length,
    unlinked: open.filter((v) => v.bucket === "unlinked").length,
    slaOverdue: open.filter((v) => v.slaOverdueMinutes > 0).length,
    oldestWaitMinutes: delay?.waitMinutes ?? 0,
    topDelayKey: delay?.key ?? "",
  };
}

/** Pure projection: same rows in, same queue out. */
export function projectWorkQueue(input: WorkQueueInput): WorkQueueProjection {
  const now = input.now;
  const versions = new Map(input.versions.map((v) => [v.id, v]));
  const eventsByRun = new Map<string, WorkQueueEventRow[]>();
  for (const e of [...input.events].sort(
    (a, b) => str(a.created_at).localeCompare(str(b.created_at)) || str(a.id).localeCompare(str(b.id))
  )) {
    const runId = str(e.run_id);
    eventsByRun.set(runId, [...(eventsByRun.get(runId) ?? []), e]);
  }

  const visits: WorkQueueVisit[] = [];
  for (const run of input.runs) {
    const runStatus = str(run.status);
    if (runStatus === "completed" || runStatus === "") continue;
    const entity = str(run.entity) || input.entity;
    if (entity !== input.entity) continue;
    const version = versions.get(str(run.version_id));
    const graph = version?.graph;
    const node = graph?.nodes.find((n) => n.id === str(run.current_node_id));
    if (!node || node.kind === "end" || node.kind === "start") continue;
    const step = node.stepId ? graph?.steps.find((s) => s.id === node.stepId) : undefined;
    const runEvents = eventsByRun.get(str(run.id)) ?? [];
    const nodeEvents = runEvents.filter((e) => str(e.node_id) === node.id);
    // The current visit starts at the last queued/reopened event for
    // this node. Earlier visits (loops) keep their own history and
    // never merge into this one's wait or claimant.
    let visitStart = -1;
    let visitSeq = 0;
    nodeEvents.forEach((e, i) => {
      if (e.event_type === "queued" || e.event_type === "reopened") {
        visitStart = i;
        visitSeq += 1;
      }
    });
    const visitEvents = nodeEvents.slice(visitStart + 1);
    const queuedEvent = visitStart >= 0 ? nodeEvents[visitStart] : undefined;
    const startedEvent = visitEvents.find((e) => e.event_type === "started");
    const escalated = visitEvents.some((e) => e.event_type === "escalated");
    const queuedAt = str(queuedEvent?.created_at) || str(run.started_at);
    const startedAt = str(startedEvent?.created_at);
    // The accepted holder is the claimant (Codex PR #52): after a
    // handoff is accepted, holder_user_id names the replacement,
    // and My Day must show the work to them, not to the person who
    // originally started the visit. The starter remains claimant
    // only while no holder is recorded.
    const holderId = str(run.holder_user_id).trim();
    const acceptedEvent = [...visitEvents].reverse()
      .find((e) => e.event_type === "transfer-accepted");
    const claimant = holderId
      ? {
          id: holderId,
          name: input.users.find((u) => u.id === holderId)?.name
            || (str(acceptedEvent?.actor_id) === holderId ? str(acceptedEvent?.actor) : "")
            || (str(startedEvent?.actor_id) === holderId ? str(startedEvent?.actor) : "")
            || holderId,
        }
      : startedEvent
        ? { id: str(startedEvent.actor_id), name: str(startedEvent.actor) }
        : null;
    const eligibility = eligibleFor(step, input.users, escalated);
    const paused = runStatus === "paused";
    const decision = runStatus === "waiting-decision" || node.kind === "gateway-if";
    const state: WorkQueueState = paused
      ? "paused"
      : decision || (escalated && !startedEvent && !claimant) || (eligibility.vacancy && !startedEvent && !claimant)
        ? "blocked"
        : startedEvent
          ? "active"
          : "waiting";
    const slaMinutes = step && num(step.responseMinutes) > 0 ? num(step.responseMinutes) : null;
    const slaDueAt =
      slaMinutes !== null && queuedAt
        ? new Date(Date.parse(queuedAt) + slaMinutes * 60000).toISOString()
        : "";
    const waitEnd = startedAt || now;
    const waitMinutes = queuedAt ? minutesBetween(queuedAt, waitEnd) : 0;
    const slaRemainingMinutes =
      slaMinutes !== null ? slaMinutes - waitMinutes : null;
    const linkedDbKey = str(run.linked_db_key);
    const linkedRecordId = str(run.linked_record_id);
    const linked =
      linkedDbKey && linkedRecordId
        ? {
            dbKey: linkedDbKey,
            recordId: linkedRecordId,
            title: str(run.linked_title) || linkedRecordId,
            dueAt: input.linkedDue?.[linkedDbKey + ":" + linkedRecordId] ?? "",
            overdue: (() => {
              const due = input.linkedDue?.[linkedDbKey + ":" + linkedRecordId] ?? "";
              return due !== "" && due.slice(0, 10) < now.slice(0, 10);
            })(),
          }
        : null;
    const mapId = str(run.map_id) || str(version?.map_id);
    const meta = input.mapMeta?.[mapId] ?? {};
    const workflowId = str(run.workflow_id) || meta.workflowId || "";
    const role = eligibility.role || (step?.role || "").trim();
    const blockedActions: WorkQueueVisit["blockedActions"] = [];
    if (paused) {
      blockedActions.push({ action: "start-step", reason: "The run is paused. Resume it before starting." });
      blockedActions.push({ action: "complete-step", reason: "The run is paused. Resume it before completing." });
    } else if (decision) {
      blockedActions.push({ action: "complete-step", reason: "This is a decision. Pick a branch instead of completing it." });
    } else if (!startedEvent) {
      blockedActions.push({ action: "complete-step", reason: "Start this step before completing it." });
      if (eligibility.vacancy) {
        blockedActions.push({
          action: "start-step",
          reason: role
            ? `No active ${role} can take this step. Staff the role or reassign it.`
            : "The named assignee is not an active user in this business.",
        });
      }
      if (step?.sopId && step?.sopVersion) {
        const acked = input.sopAcks?.[step.sopId + "@" + step.sopVersion] ?? [];
        const anyEligibleAcked = eligibility.ids.some((id) => acked.includes(id));
        if (!anyEligibleAcked) {
          blockedActions.push({
            action: "start-step",
            reason: `Acknowledge SOP ${step.sopId} version ${step.sopVersion} before starting.`,
          });
        }
      }
    } else {
      blockedActions.push({ action: "start-step", reason: "This step is already started for this visit." });
    }
    const nextAction = paused
      ? { action: "resume", label: `Resume ${node.title}`, role }
      : decision
        ? { action: "choose-branch", label: `Pick a branch at ${node.title}`, role }
        : startedEvent
          ? { action: "complete-step", label: `Complete ${node.title}`, role }
          : eligibility.vacancy
            ? { action: "staff-role", label: `Staff ${role || "the assigned role"} for ${node.title}`, role }
            : { action: "start-step", label: `Start ${node.title}`, role };
    const visitNo = Math.max(1, visitSeq);
    const key = [entity, str(run.id), str(run.version_id), node.id, "visit-" + visitNo].join("/");
    const base = {
      key,
      entity,
      runId: str(run.id),
      workflowId,
      mapId,
      versionId: str(run.version_id),
      versionNo: version?.version_no == null ? null : Number(version.version_no),
      nodeId: node.id,
      stepId: node.stepId ?? step?.id ?? "",
      visit: visitNo,
      visitEventId: str(queuedEvent?.id),
      title: linked?.title || node.title,
      stepTitle: node.title,
      category: meta.category ?? "",
      dependencyLinked: !!(step?.linkDbKey && step?.linkRecordId),
      state,
      runStatus,
      claimant,
      role,
      queue: eligibility.queue,
      eligibleUserIds: eligibility.ids,
      eligibleCount: eligibility.ids.length,
      vacancy: eligibility.vacancy && !startedEvent && !claimant,
      vacancySince: eligibility.vacancy && !startedEvent && !claimant ? queuedAt : "",
      queuedAt,
      startedAt,
      waitMinutes,
      handlingMinutes: startedAt ? minutesBetween(startedAt, now) : 0,
      slaMinutes,
      slaDueAt,
      slaRemainingMinutes,
      slaOverdueMinutes: slaRemainingMinutes !== null ? Math.max(0, -slaRemainingMinutes) : 0,
      remainingLaborMinutes: step
        ? num(step.minutesPerRun) + num(step.reworkMinutesPerRun)
        : 0,
      linked,
      bucket: (linked ? "linked" : "unlinked") as "linked" | "unlinked",
      blockedActions,
      nextAction,
      escalated,
      href: workflowId
        ? "/erp#/workflows/workflows/" + workflowId
        : "/erp#/workflows/process-maps",
    };
    visits.push({
      ...base,
      revision: hash([
        base.key, base.state, base.claimant?.id ?? "", base.visitEventId,
        runEvents.length, str(runEvents[runEvents.length - 1]?.id),
      ]),
    });
  }

  // A visit whose linked job also sits on a Demand or Supply step is
  // dependency-linked even when its own step names no link: the job
  // itself ties the Operations work to the flow it supports.
  const jobCategories = new Map<string, Set<string>>();
  for (const v of visits) {
    if (!v.linked || !v.category) continue;
    const k = v.linked.dbKey + ":" + v.linked.recordId;
    jobCategories.set(k, (jobCategories.get(k) ?? new Set()).add(v.category));
  }
  for (const v of visits) {
    if (v.dependencyLinked || !v.linked) continue;
    const cats = jobCategories.get(v.linked.dbKey + ":" + v.linked.recordId);
    if (cats && [...cats].some((c) => c !== v.category)) v.dependencyLinked = true;
  }

  const byWait = (a: WorkQueueVisit, b: WorkQueueVisit) =>
    b.waitMinutes - a.waitMinutes || a.key.localeCompare(b.key);
  const open = visits.filter((v) => v.state !== "paused").sort(byWait);
  const paused = visits.filter((v) => v.state === "paused").sort(byWait);
  const unlinked = open.filter((v) => v.bucket === "unlinked");
  const badgesByMap: Record<string, WorkQueueBadge> = {};
  const badgesByWorkflow: Record<string, WorkQueueBadge> = {};
  for (const v of visits) {
    if (v.mapId) (badgesByMap[v.mapId] ??= badgeFor(visits.filter((x) => x.mapId === v.mapId)));
    if (v.workflowId) {
      badgesByWorkflow[v.workflowId] ??= badgeFor(visits.filter((x) => x.workflowId === v.workflowId));
    }
  }
  const delaying = open.filter((v) => v.state === "waiting" || v.state === "blocked");
  const topDelay = delaying[0] ?? null;
  const oldestVacancy =
    delaying.filter((v) => v.vacancy).sort(byWait)[0] ?? null;
  const active = open
    .filter((v) => v.state === "active")
    .sort((a, b) => b.handlingMinutes - a.handlingMinutes || a.key.localeCompare(b.key))[0];
  const nextVisit = active ?? topDelay;
  return {
    entity: input.entity,
    generatedAt: now,
    revision: hash(visits.map((v) => [v.key, v.revision]).sort()),
    open,
    paused,
    unlinked,
    badgesByMap,
    badgesByWorkflow,
    summary: {
      open: open.length,
      waiting: open.filter((v) => v.state === "waiting").length,
      blocked: open.filter((v) => v.state === "blocked").length,
      active: open.filter((v) => v.state === "active").length,
      paused: paused.length,
      unlinked: unlinked.length,
      slaOverdue: open.filter((v) => v.slaOverdueMinutes > 0).length,
      topDelay,
      oldestVacancy,
      activeNextAction: nextVisit
        ? {
            visitKey: nextVisit.key,
            action: nextVisit.nextAction.action,
            label: nextVisit.nextAction.label,
            role: nextVisit.nextAction.role,
          }
        : null,
    },
    history: input.history ?? [],
  };
}

/** Visits one person should see on My Day: claimed by them, or
 *  eligible for them to take. Paused work stays separate. */
export function workQueueForUser(
  queue: WorkQueueProjection,
  user: { id?: string; name?: string; role?: string }
): { mine: WorkQueueVisit[]; paused: WorkQueueVisit[]; vacancy: WorkQueueVisit[] } {
  const isMine = (v: WorkQueueVisit) =>
    (!!user.id && (v.claimant?.id === user.id || v.eligibleUserIds.includes(user.id))) ||
    (!!user.name && v.claimant?.name === user.name);
  return {
    mine: queue.open.filter(isMine),
    paused: queue.paused.filter(isMine),
    vacancy: queue.open.filter((v) => v.vacancy),
  };
}

// ---------------------------------------------------------------------------
// Server loader: one read of runs, versions, events, users, and the
// map-to-workflow/category links. A pre-migration install with no
// runner tables reads as an empty queue, never an error page.
// ---------------------------------------------------------------------------

export async function loadWorkQueue(
  db: ActusDb,
  entity: string,
  now: string = new Date().toISOString()
): Promise<WorkQueueProjection> {
  const empty = () =>
    projectWorkQueue({ entity, now, runs: [], versions: [], events: [], users: [] });
  let runs: WorkQueueRunRow[] = [];
  try {
    runs = (await db
      .prepare("SELECT * FROM process_runs WHERE entity=? AND status<>'completed' ORDER BY started_at, id")
      .all(entity)) as WorkQueueRunRow[];
  } catch {
    return empty();
  }
  if (!runs.length) {
    return projectWorkQueue({
      entity, now, runs: [], versions: [], events: [],
      users: await listProcessUsers(db, entity).catch(() => []),
      history: await loadHistory(db, entity),
    });
  }
  const versionIds = [...new Set(runs.map((r) => str(r.version_id)).filter(Boolean))];
  const versions: WorkQueueInput["versions"] = [];
  if (versionIds.length) {
    try {
      const rows = (await db
        .prepare(
          "SELECT id, map_id, version_no, graph_json FROM process_versions WHERE entity=? AND id IN (" +
            versionIds.map(() => "?").join(", ") + ")"
        )
        .all(entity, ...versionIds)) as Record<string, unknown>[];
      for (const r of rows) {
        try {
          versions.push({
            id: str(r.id), map_id: r.map_id, version_no: r.version_no,
            graph: JSON.parse(str(r.graph_json)) as ProcessGraph,
          });
        } catch { /* a malformed frozen graph queues nothing */ }
      }
    } catch { /* versions unreadable: queue reads empty below */ }
  }
  let events: WorkQueueEventRow[] = [];
  try {
    events = (await db
      .prepare("SELECT * FROM process_step_events WHERE entity=? ORDER BY created_at, id")
      .all(entity)) as WorkQueueEventRow[];
    const openIds = new Set(runs.map((r) => str(r.id)));
    events = events.filter((e) => openIds.has(str(e.run_id)));
  } catch { events = []; }

  const mapMeta: NonNullable<WorkQueueInput["mapMeta"]> = {};
  try {
    const values = (await db
      .prepare(
        "SELECT row_id, col_id, value FROM custom_values WHERE db_key='workflows:workflows' AND col_id IN ('map', 'category')"
      )
      .all()) as { row_id: string; col_id: string; value: string }[];
    const byWorkflow = new Map<string, { map?: string; category?: string }>();
    for (const v of values) {
      let parsed: unknown = v.value;
      try { parsed = JSON.parse(v.value); } catch { /* plain text */ }
      const entry = byWorkflow.get(v.row_id) ?? {};
      if (v.col_id === "map") entry.map = str(parsed);
      if (v.col_id === "category") entry.category = str(parsed);
      byWorkflow.set(v.row_id, entry);
    }
    for (const [workflowId, entry] of byWorkflow) {
      if (entry.map) mapMeta[entry.map] = { workflowId, category: entry.category ?? "" };
    }
  } catch { /* category links are enrichment, not the queue itself */ }

  const linkedDue: Record<string, string> = {};
  const linkedKeys = new Map<string, string[]>();
  for (const r of runs) {
    const dbKey = str(r.linked_db_key);
    const recordId = str(r.linked_record_id);
    if (dbKey && recordId) linkedKeys.set(dbKey, [...(linkedKeys.get(dbKey) ?? []), recordId]);
  }
  for (const [dbKey, ids] of linkedKeys) {
    try {
      const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key=?").get(dbKey)) as
        | { cols: string } | undefined;
      if (!dbRow) continue;
      const cols = JSON.parse(dbRow.cols) as [string, string?][];
      const dueIdx = cols.findIndex((c) =>
        ["Due", "Due date", "Delivery due", "Ends", "Scheduled"].includes(c[0])
      );
      if (dueIdx < 0) continue;
      const rows = (await db
        .prepare(
          "SELECT id, cells FROM seed_rows WHERE db_key=? AND id IN (" +
            ids.map(() => "?").join(", ") + ")"
        )
        .all(dbKey, ...ids)) as { id: string; cells: string }[];
      for (const row of rows) {
        const cells = JSON.parse(row.cells) as unknown[];
        const due = str(cells[dueIdx + 1]);
        if (due) linkedDue[dbKey + ":" + row.id] = due;
      }
    } catch { /* due dates enrich overdue; SLA still applies */ }
  }

  const sopAcks: Record<string, string[]> = {};
  try {
    const rows = (await db
      .prepare("SELECT sop_id, sop_version, person FROM process_sop_acks WHERE entity=?")
      .all(entity)) as { sop_id: string; sop_version: string; person: string }[];
    for (const r of rows) {
      const k = r.sop_id + "@" + r.sop_version;
      sopAcks[k] = [...(sopAcks[k] ?? []), r.person];
    }
  } catch { /* no acks table yet */ }

  return projectWorkQueue({
    entity, now, runs, versions, events,
    users: await listProcessUsers(db, entity).catch(() => []),
    mapMeta, linkedDue, sopAcks,
    history: await loadHistory(db, entity),
  });
}

async function loadHistory(
  db: ActusDb,
  entity: string
): Promise<{ mapId: string; nodeId: string; completedRuns: number }[]> {
  try {
    const rows = (await db
      .prepare(
        `SELECT r.map_id AS map_id, e.node_id AS node_id, COUNT(DISTINCT r.id) AS runs
         FROM process_step_events e JOIN process_runs r ON r.id = e.run_id
         WHERE r.entity=? AND e.event_type='completed' AND e.node_id<>''
         GROUP BY r.map_id, e.node_id`
      )
      .all(entity)) as Record<string, unknown>[];
    return rows.map((r) => ({
      mapId: str(r.map_id), nodeId: str(r.node_id), completedRuns: Number(r.runs) || 0,
    }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// R04: constraint ranking over blocked/waiting visits only.
// ---------------------------------------------------------------------------

export type ConstraintCandidate = {
  /** Stable id: map/node/step. The final tiebreak, never a score. */
  id: string;
  title: string;
  href: string;
  mapId: string;
  workflowId: string;
  nodeId: string;
  stepId: string;
  category: string;
  role: string;
  rootCauseEligible: boolean;
  ineligibleReason: string;
  waitingVisits: number;
  blockedVisits: number;
  unlinkedVisits: number;
  overdueJobsAffected: number;
  oldestOverdueMinutes: number;
  oldestWaitMinutes: number;
  eligibleLaborMinutes: number;
  staffedCount: number;
  uncovered: boolean;
  /** Waiting and blocked labor divided by this week's staffed minutes, when known. */
  availableMinutes?: number | null;
  loadRatio: number | null;
  /** A10: how much to trust the capacity behind loadRatio. Leave
   *  and planned commitments are already subtracted; unknown or
   *  ambiguous capacity says so instead of inventing minutes. */
  capacityConfidence?: "high" | "medium" | "low";
  capacityNotes?: string[];
  linkedJobs: { dbKey: string; recordId: string; title: string; href: string }[];
  visitKeys: string[];
  historyCompletedRuns: number;
  evidence: {
    linkedJobs: { dbKey: string; recordId: string; title: string; href: string }[];
    role: string;
    action: string;
    defer: string;
    confidence: "high" | "medium" | "low";
    counterevidence: string[];
    experiment: {
      baseline: number;
      baselineLabel: string;
      metric: string;
      owner: string;
      reviewDate: string;
      outcome: string | null;
    };
  };
};

export type ConstraintRanking = {
  candidates: ConstraintCandidate[];
  winner: ConstraintCandidate | null;
  winnerReason: string;
  queueRevision: string;
};

function addDaysIso(date: string, days: number): string {
  const base = Date.parse(date.slice(0, 10) + "T00:00:00Z");
  return new Date(base + days * 86400000).toISOString().slice(0, 10);
}

export type CapacityInput = {
  person: string;
  availableHours: number;
  /** Approved leave this week. Absent means none recorded; null
   *  means unknown, which makes capacity unknown, not zero. */
  leaveHours?: number | null;
  /** Planned commitments already promised this week. */
  committedHours?: number | null;
  week?: string;
};

// A named capacity row is safe only when it identifies one person.
// Treat undated rows as current defaults and prefer a dated week.
// Net minutes subtract leave and planned commitments, so the same
// hour is never promised to two queues.
function availableForWeek(ids: Set<string>, users: ProcessUser[], rows: CapacityInput[], asOf: string) {
  if (!ids.size) return null;
  const date = new Date(asOf.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(date.getTime())) return null;
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  const monday = date.toISOString().slice(0, 10);
  let minutes = 0;
  const notes: string[] = [];
  for (const id of ids) {
    const name = users.find(u => u.id === id)?.name.trim().toLowerCase();
    const unique = name && users.filter(u => u.name.trim().toLowerCase() === name).length === 1;
    const matching = rows.filter(r => r.person === id || (unique && r.person.trim().toLowerCase() === name));
    const current = matching.filter(r => r.week?.slice(0, 10) === monday);
    const selected = current.length ? current : matching.filter(r => !r.week);
    if (selected.length !== 1 || !Number.isFinite(selected[0].availableHours) || selected[0].availableHours <= 0) return null;
    const row = selected[0];
    for (const [label, value] of [["leave", row.leaveHours], ["planned commitments", row.committedHours]] as const) {
      if (value === null || (value !== undefined && (!Number.isFinite(value) || value < 0))) {
        return null;
      }
      if (value) notes.push(`${Math.round(value * 60)} minutes of ${label} already subtracted for ${row.person}.`);
    }
    const netHours = Math.max(0, row.availableHours - (row.leaveHours ?? 0) - (row.committedHours ?? 0));
    minutes += netHours * 60;
  }
  return { minutes, notes };
}

export function rankConstraintCandidates(
  queue: WorkQueueProjection,
  opts: {
    verdict?: string;
    stale?: boolean;
    asOf?: string;
    users?: ProcessUser[];
    capacity?: CapacityInput[];
  } = {}
): ConstraintRanking {
  const asOf = opts.asOf ?? queue.generatedAt.slice(0, 10);
  const delaying = queue.open.filter(
    (v) => v.state === "waiting" || v.state === "blocked"
  );
  const groups = new Map<string, WorkQueueVisit[]>();
  const seenVisits = new Set<string>();
  for (const v of delaying) {
    if (seenVisits.has(v.key)) continue; // dedupe visit
    seenVisits.add(v.key);
    const id = [v.mapId, v.nodeId, v.stepId].join("/");
    groups.set(id, [...(groups.get(id) ?? []), v]);
  }

  // One person's week is a single budget across all delayed steps.
  // Split evenly across distinct steps, never by number of visits.
  const stepCounts = new Map<string, number>();
  for (const visits of groups.values()) {
    for (const user of new Set(visits.flatMap(v => v.eligibleUserIds))) {
      stepCounts.set(user, (stepCounts.get(user) ?? 0) + 1);
    }
  }
  const candidates: ConstraintCandidate[] = [];
  for (const [id, visits] of groups) {
    const first = [...visits].sort((a, b) => a.key.localeCompare(b.key))[0];
    // Dedupe job: the same linked job on two runs at this step is
    // one affected job, and its remaining labor counts once.
    const byJob = new Map<string, WorkQueueVisit[]>();
    for (const v of visits) {
      if (!v.linked) continue;
      const k = v.linked.dbKey + ":" + v.linked.recordId;
      byJob.set(k, [...(byJob.get(k) ?? []), v]);
    }
    const overdueJobs = [...byJob.values()].filter((jobVisits) =>
      jobVisits.some((v) => v.slaOverdueMinutes > 0 || v.linked?.overdue)
    );
    const oldestOverdueMinutes = Math.max(
      0,
      ...visits.map((v) =>
        Math.max(
          v.slaOverdueMinutes,
          v.linked?.overdue && v.linked.dueAt
            ? minutesBetween(v.linked.dueAt.slice(0, 10) + "T00:00:00Z", queue.generatedAt)
            : 0
        )
      )
    );
    const eligibleIds = new Set(visits.flatMap((v) => v.eligibleUserIds));
    const staffedCount = eligibleIds.size;
    const budgetRows = [...eligibleIds].map(user => {
      const budget = availableForWeek(new Set([user]), opts.users ?? [], opts.capacity ?? [], asOf);
      return budget === null ? null : {
        minutes: budget.minutes / (stepCounts.get(user) ?? 1),
        notes: budget.notes,
      };
    });
    const availableMinutes = budgetRows.length && budgetRows.every(n => n !== null)
      ? budgetRows.reduce((sum,n) => sum + (n?.minutes ?? 0), 0) : null;
    const capacityNotes = [...new Set(budgetRows.flatMap(n => n?.notes ?? []))];
    if (availableMinutes === 0 && staffedCount > 0) {
      capacityNotes.push("Leave and planned commitments use the whole week for the eligible people, so no minutes remain for this queue.");
    }
    if (availableMinutes === null && staffedCount > 0) {
      capacityNotes.push("Capacity for at least one eligible person is missing, duplicated, stale, or unknown, so no load ratio is shown.");
    }
    const timed = visits.every(v => v.remainingLaborMinutes > 0 && Number.isFinite(v.remainingLaborMinutes));
    const uncovered = staffedCount === 0;
    const eligibleLaborMinutes = uncovered
      ? 0
      : [...byJob.values()].reduce(
          (sum, jobVisits) =>
            sum + Math.max(...jobVisits.map((v) => v.remainingLaborMinutes)),
          0
        ) +
        visits
          .filter((v) => !v.linked)
          .reduce((sum, v) => sum + v.remainingLaborMinutes, 0);
    const category = visits.find((v) => v.category)?.category ?? "";
    const dependencyLinked = visits.some((v) => v.dependencyLinked);
    const rootCauseEligible = category !== "Operations" || dependencyLinked;
    const linkedJobs = [...byJob.entries()].map(([k, jobVisits]) => {
      const v = jobVisits[0];
      return {
        dbKey: v.linked!.dbKey,
        recordId: v.linked!.recordId,
        title: v.linked!.title || k,
        href: "/erp#/" + v.linked!.dbKey.replace(":", "/") + "/" + v.linked!.recordId,
      };
    }).sort((a, b) => (a.dbKey + a.recordId).localeCompare(b.dbKey + b.recordId));
    const historyCompletedRuns = queue.history
      .filter((h) => h.mapId === first.mapId && h.nodeId === first.nodeId)
      .reduce((s, h) => s + h.completedRuns, 0);
    const activeHere = queue.open.filter(
      (v) => v.mapId === first.mapId && v.nodeId === first.nodeId && v.state === "active"
    ).length;
    const pausedHere = queue.paused.filter(
      (v) => v.mapId === first.mapId && v.nodeId === first.nodeId
    ).length;
    const counterevidence: string[] = [];
    if (activeHere > 0) {
      counterevidence.push(
        `${activeHere} visit${activeHere === 1 ? " is" : "s are"} actively being worked at this step, so it is moving, just not fast enough for the queue behind it.`
      );
    }
    if (pausedHere > 0) {
      counterevidence.push(
        `${pausedHere} paused visit${pausedHere === 1 ? "" : "s"} at this step ${pausedHere === 1 ? "is" : "are"} excluded from the ranking.`
      );
    }
    const unlinkedVisits = visits.filter((v) => !v.linked).length;
    if (unlinkedVisits > 0) {
      counterevidence.push(
        `${unlinkedVisits} waiting visit${unlinkedVisits === 1 ? " names" : "s name"} no linked job, so affected jobs may be understated.`
      );
    }
    if (historyCompletedRuns > 0) {
      counterevidence.push(
        `${historyCompletedRuns} completed run${historyCompletedRuns === 1 ? "" : "s"} passed this step before. History is context only and does not rank.`
      );
    }
    if (!uncovered && staffedCount > 0) {
      counterevidence.push(
        `${staffedCount} eligible ${staffedCount === 1 ? "person is" : "people are"} staffed for ${first.role || "this step"}, so this is load or sequencing, not a vacancy.`
      );
    }
    counterevidence.push(...capacityNotes);
    const ownerName =
      (opts.users ?? []).find((u) => eligibleIds.has(u.id))?.name ||
      first.role ||
      "Operations lead";
    const action = uncovered
      ? `Staff ${first.role || "the assigned role"} or reassign the oldest waiting job at ${first.stepTitle}.`
      : visits.some((v) => v.nextAction.action === "choose-branch")
        ? `Pick the branch on the oldest waiting decision at ${first.stepTitle}.`
        : `Work the oldest waiting job at ${first.stepTitle} first (${first.role || "assigned role"}).`;
    const linkedShare = visits.length ? (visits.length - unlinkedVisits) / visits.length : 0;
    candidates.push({
      id,
      title: first.stepTitle,
      href: first.href,
      mapId: first.mapId,
      workflowId: first.workflowId,
      nodeId: first.nodeId,
      stepId: first.stepId,
      category,
      role: first.role,
      rootCauseEligible,
      ineligibleReason: rootCauseEligible
        ? ""
        : "Operations work is the root cause only when a dependency links it to the flow it supports. No dependency is linked here.",
      waitingVisits: visits.filter((v) => v.state === "waiting").length,
      blockedVisits: visits.filter((v) => v.state === "blocked").length,
      unlinkedVisits,
      overdueJobsAffected: overdueJobs.length,
      oldestOverdueMinutes,
      oldestWaitMinutes: Math.max(0, ...visits.map((v) => v.waitMinutes)),
      eligibleLaborMinutes,
      staffedCount,
      uncovered,
      availableMinutes,
      loadRatio: timed && availableMinutes ? eligibleLaborMinutes / availableMinutes : null,
      capacityConfidence: !availableMinutes ? "low" : capacityNotes.length ? "medium" : "high",
      capacityNotes,
      linkedJobs,
      visitKeys: visits.map((v) => v.key).sort(),
      historyCompletedRuns,
      evidence: {
        linkedJobs,
        role: first.role,
        action,
        defer: `Defer new starts into ${first.stepTitle} until the oldest waiting job clears.`,
        confidence: opts.stale || availableMinutes === null
          ? "low"
          : linkedShare >= 0.8 && overdueJobs.length > 0 && !capacityNotes.length
            ? "high"
            : linkedJobs.length > 0
              ? "medium"
              : "low",
        counterevidence,
        experiment: {
          baseline: overdueJobs.length,
          baselineLabel: `${overdueJobs.length} overdue job${overdueJobs.length === 1 ? "" : "s"} affected at ${first.stepTitle}, oldest overdue ${oldestOverdueMinutes} minutes.`,
          metric: `Overdue jobs affected at ${first.stepTitle}`,
          owner: ownerName,
          reviewDate: addDaysIso(asOf, 7),
          outcome: null,
        },
      },
    });
  }

  // Lexicographic only. No additive score, no history term.
  candidates.sort(
    (a, b) =>
      b.overdueJobsAffected - a.overdueJobsAffected ||
      b.oldestOverdueMinutes - a.oldestOverdueMinutes ||
      b.eligibleLaborMinutes - a.eligibleLaborMinutes ||
      a.id.localeCompare(b.id)
  );

  let winner: ConstraintCandidate | null = null;
  let winnerReason = "";
  if (opts.verdict === "mixed" || opts.verdict === "insufficient") {
    winnerReason = `No winner while the evidence is ${opts.verdict}. The ranked queue is shown as evidence, not a root cause.`;
  } else if (opts.stale) {
    winnerReason = "No winner while a material source is stale. Refresh the named source, then recheck.";
  } else if (opts.verdict === "demand") {
    winnerReason = "No supply-side winner while the verdict is demand. Blocked and waiting work is listed as evidence.";
  } else {
    winner = candidates.find((c) => c.rootCauseEligible) ?? null;
    winnerReason = winner
      ? `${winner.title} ranks first on blocked and waiting work: ${winner.overdueJobsAffected} overdue job${winner.overdueJobsAffected === 1 ? "" : "s"} affected, oldest overdue ${winner.oldestOverdueMinutes} minutes, ${winner.eligibleLaborMinutes} eligible labor minutes.`
      : candidates.length
        ? "No root-cause winner: the only blocked or waiting work is Operations work with no linked dependency."
        : "No winner: nothing is blocked or waiting right now. Completed history does not create a constraint.";
  }
  return { candidates, winner, winnerReason, queueRevision: queue.revision };
}

// A-plan 26 guards (Dec 20, 2026): one actionable My Day item per
// work item across urgent alerts, mentions, and workflow notices.

export type MyDayItem = {
  workItemId: string;
  title: string;
  owner: string;
  dueAt: string;
  urgency: number;
  source: "my-day" | "urgent" | "mention" | "workflow";
  nextAction: string;
  deepLink: string;
  resolved?: boolean;
};

/** Dedupe by work item id: the merged item keeps the highest
 * urgency, the earliest due time, every source, and one next
 * action. Resolved items drop out of every list at once. */
export function dedupeMyDayItems(items: MyDayItem[]) {
  const byId = new Map<string, MyDayItem & { sources: string[] }>();
  for (const item of items) {
    if (!item.workItemId || item.resolved) continue;
    const prior = byId.get(item.workItemId);
    if (!prior) {
      byId.set(item.workItemId, { ...item, sources: [item.source] });
      continue;
    }
    prior.sources = [...new Set([...prior.sources, item.source])];
    if (item.urgency > prior.urgency) {
      prior.urgency = item.urgency;
      prior.nextAction = item.nextAction;
      prior.deepLink = item.deepLink;
    }
    if (item.dueAt && (!prior.dueAt || item.dueAt < prior.dueAt)) prior.dueAt = item.dueAt;
  }
  const merged = [...byId.values()].sort((a, b) =>
    b.urgency - a.urgency || String(a.dueAt).localeCompare(String(b.dueAt)) || a.workItemId.localeCompare(b.workItemId));
  return {
    items: merged,
    count: merged.length,
    duplicatesRemoved: items.filter((i) => i.workItemId && !i.resolved).length - merged.length,
  };
}

/** Quiet hours suppress the alert, never the work item: the item
 * stays in My Day and the alert waits for the window to end.
 * Membership loss removes both. */
export function myDayAlertDecision(input: {
  isMember: boolean;
  localHour: number;
  quietStartHour?: number;
  quietEndHour?: number;
  urgency: number;
}) {
  if (!input.isMember) return { showItem: false, sendAlert: false, reason: "membership revoked" };
  const start = input.quietStartHour ?? 22;
  const end = input.quietEndHour ?? 7;
  const hour = ((Math.floor(input.localHour) % 24) + 24) % 24;
  const quiet = start <= end ? hour >= start && hour < end : hour >= start || hour < end;
  if (quiet && input.urgency < 90) return { showItem: true, sendAlert: false, reason: "quiet hours, alert deferred" };
  return { showItem: true, sendAlert: true, reason: quiet ? "urgent enough to break quiet hours" : "alert now" };
}
