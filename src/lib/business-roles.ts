// Business roles + departure handoff (R01/R02, Dec 16, 2026).
//
// A business role is the job a process step belongs to. It is
// separate from the login permission role on users:users (Admin,
// Manager, Staff, Viewer): assigning a person to a job grants no
// data permissions, no tab access, and no entity access. Permission
// checks keep reading the permission role exactly as before; this
// module only decides whose queue work sits in.
//
// Assignments are primary occupant or backup over a half-open
// effective interval [effectiveFrom, effectiveTo). One primary at
// a time, no duplicate overlapping assignment for one person, and
// allocation over 100 percent for one person is reported (the
// Roles view flags it) rather than refused, because a manager may
// knowingly over-allocate during a handoff.
//
// A departure transfer moves one visit to one step of one run to a
// named replacement or a business-role queue. It is idempotent by
// (entity, requestId), conflicts when the same request id carries
// a different intent or the run revision moved since the preview
// (competing managers), and writes the transfer row, the step
// event, and the notification outbox rows in one transaction.
// Acceptance (with the step SOP acknowledgment) continues the
// same visit: the original queued/started events and elapsed time
// stay exactly as recorded.

import crypto from "node:crypto";
import type { ActusDb } from "./db";
import {
  currentVisitKey, getRun, listProcessUsers, occupantsAt,
  type ProcessActor, type ProcessGraph, type ProcessStep,
} from "./process-execution";

export type BusinessRole = {
  id: string; entity: string; name: string; description: string;
  status: "active" | "archived"; archivedAt: string;
  createdById: string; createdAt: string; updatedAt: string; revision: number;
};
export type RoleAssignment = {
  id: string; entity: string; businessRoleId: string; userId: string;
  kind: "primary" | "backup"; effectiveFrom: string; effectiveTo: string;
  allocationPercent: number; reason: string;
  createdById: string; createdAt: string; endedById: string; endedAt: string;
  revision: number;
};
export type Actor = ProcessActor;

const newId = (p: string) => p + "-" + crypto.randomBytes(8).toString("hex");
const nowIso = () => new Date().toISOString();
const isManager = (actor: Actor) => actor.role === "Admin" || actor.role === "Owner" || actor.role === "Manager";
function requireManager(actor: Actor, what: string) {
  if (!isManager(actor)) {
    throw new Error(`Only an Admin or Manager can ${what}. A business role assignment never grants that permission.`);
  }
}
async function inTransaction<T>(db: ActusDb, fn: (tx: ActusDb) => Promise<T>): Promise<T> {
  return typeof db.withTransaction === "function" ? db.withTransaction(fn) : fn(db);
}
async function advisoryLock(db: ActusDb, key: string): Promise<void> {
  if (typeof db.withTransaction !== "function") return;
  await db.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get(key);
}
async function lockRun(db: ActusDb, entity: string, runId: string) {
  if (typeof db.withTransaction !== "function") return;
  await db.prepare("SELECT id FROM process_runs WHERE id=? AND entity=? FOR UPDATE").get(runId, entity);
}

function roleFromRow(r: Record<string, unknown>): BusinessRole {
  return {
    id: String(r.id), entity: String(r.entity), name: String(r.name),
    description: String(r.description ?? ""),
    status: r.status === "archived" ? "archived" : "active",
    archivedAt: String(r.archived_at ?? ""), createdById: String(r.created_by_id ?? ""),
    createdAt: String(r.created_at ?? ""), updatedAt: String(r.updated_at ?? ""),
    revision: Number(r.revision ?? 1) || 1,
  };
}
function assignmentFromRow(r: Record<string, unknown>): RoleAssignment {
  return {
    id: String(r.id), entity: String(r.entity),
    businessRoleId: String(r.business_role_id), userId: String(r.user_id),
    kind: r.kind === "backup" ? "backup" : "primary",
    effectiveFrom: String(r.effective_from), effectiveTo: String(r.effective_to ?? ""),
    allocationPercent: Number(r.allocation_percent ?? 100) || 100,
    reason: String(r.reason ?? ""), createdById: String(r.created_by_id ?? ""),
    createdAt: String(r.created_at ?? ""), endedById: String(r.ended_by_id ?? ""),
    endedAt: String(r.ended_at ?? ""), revision: Number(r.revision ?? 1) || 1,
  };
}

/** Half-open interval overlap: [aFrom, aTo) against [bFrom, bTo).
 *  An empty end is open ended. Touching endpoints do not overlap,
 *  so one assignment ending Monday and the next starting Monday
 *  is a clean handover, not a duplicate. */
export function intervalsOverlap(aFrom: string, aTo: string, bFrom: string, bTo: string): boolean {
  const aEnd = aTo || "9999-12-31T23:59:59.999Z";
  const bEnd = bTo || "9999-12-31T23:59:59.999Z";
  return aFrom < bEnd && bFrom < aEnd;
}
export function assignmentActiveAt(a: Pick<RoleAssignment, "effectiveFrom" | "effectiveTo">, at: string): boolean {
  return a.effectiveFrom <= at && (!a.effectiveTo || at < a.effectiveTo);
}

/** Allocation per person at one moment, with the over-capacity
 *  flag the Roles view and departure preview report. */
export function allocationReport(assignments: RoleAssignment[], at: string) {
  const byUser = new Map<string, { userId: string; totalPercent: number; overCapacity: boolean; assignments: RoleAssignment[] }>();
  for (const a of assignments) {
    if (!assignmentActiveAt(a, at)) continue;
    const row = byUser.get(a.userId) ?? { userId: a.userId, totalPercent: 0, overCapacity: false, assignments: [] };
    row.totalPercent += a.allocationPercent;
    row.assignments.push(a);
    byUser.set(a.userId, row);
  }
  for (const row of byUser.values()) row.overCapacity = row.totalPercent > 100;
  return [...byUser.values()].sort((x, y) => y.totalPercent - x.totalPercent);
}

/** How a legacy step's free-text role maps to a business role.
 *  Ambiguous when the name also names a login permission role or
 *  matches several business roles: a human repoints those steps to
 *  businessRoleId instead of the system guessing. */
export function mapLegacyStepRole(
  step: Pick<ProcessStep, "role" | "businessRoleId">,
  roles: Pick<BusinessRole, "id" | "name" | "status">[],
  permissionRoleNames: string[]
): { status: "by-id" | "mapped" | "ambiguous" | "unmapped" | "none"; businessRoleId: string; reason: string } {
  if ((step.businessRoleId || "").trim()) {
    return { status: "by-id", businessRoleId: step.businessRoleId!.trim(), reason: "Step names the business role by id." };
  }
  const name = (step.role || "").trim();
  if (!name) return { status: "none", businessRoleId: "", reason: "Step names no role." };
  const matches = roles.filter((r) => r.status === "active" && r.name.trim().toLowerCase() === name.toLowerCase());
  const permission = permissionRoleNames.some((n) => n.trim().toLowerCase() === name.toLowerCase());
  if (matches.length === 1 && !permission) {
    return { status: "mapped", businessRoleId: matches[0].id, reason: `"${name}" names exactly one business role.` };
  }
  if (matches.length > 1) {
    return { status: "ambiguous", businessRoleId: "", reason: `"${name}" matches ${matches.length} business roles. Repoint the step by id.` };
  }
  if (matches.length === 1 && permission) {
    return { status: "ambiguous", businessRoleId: "", reason: `"${name}" is both a business role and a login permission role. Repoint the step by id so the job and the permission stay separate.` };
  }
  return { status: "unmapped", businessRoleId: "", reason: `No business role named "${name}" yet.` };
}

async function auditEvent(
  db: ActusDb, entity: string, roleId: string, assignmentId: string,
  eventType: string, actor: Actor, detail: Record<string, unknown>, at: string
) {
  await db.prepare(
    `INSERT INTO business_role_events (id,entity,business_role_id,assignment_id,event_type,actor_id,detail_json,created_at)
     VALUES (?,?,?,?,?,?,?,?)`
  ).run(newId("bre"), entity, roleId, assignmentId, eventType, actor.id, JSON.stringify(detail), at);
}

export async function listBusinessRoles(db: ActusDb, entity: string, includeArchived = true): Promise<BusinessRole[]> {
  const rows = (await db.prepare("SELECT * FROM business_roles WHERE entity=?").all(entity)) as Record<string, unknown>[];
  return rows.map(roleFromRow)
    .filter((r) => includeArchived || r.status === "active")
    .sort((a, b) => a.name.localeCompare(b.name));
}
export async function listRoleAssignments(db: ActusDb, entity: string): Promise<RoleAssignment[]> {
  const rows = (await db.prepare("SELECT * FROM role_assignments WHERE entity=?").all(entity)) as Record<string, unknown>[];
  return rows.map(assignmentFromRow).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
}
async function getRole(db: ActusDb, entity: string, roleId: string): Promise<BusinessRole | null> {
  const row = (await db.prepare("SELECT * FROM business_roles WHERE id=? AND entity=?")
    .get(roleId, entity)) as Record<string, unknown> | undefined;
  return row ? roleFromRow(row) : null;
}
async function permissionRoleNames(db: ActusDb): Promise<string[]> {
  try {
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key=?")
      .all("users:roles-and-permissions")) as { cells: string }[];
    return rows.map((r) => {
      try { return String((JSON.parse(r.cells) as unknown[])[1] ?? ""); } catch { return ""; }
    }).filter(Boolean);
  } catch { return []; }
}

export async function createBusinessRole(
  db: ActusDb, entity: string,
  input: { name: string; description?: string }, actor: Actor, at = nowIso()
) {
  requireManager(actor, "create a business role");
  const name = (input.name || "").trim();
  if (!name) throw new Error("Name the business role, for example Office lead.");
  return inTransaction(db, async (tx) => {
    await advisoryLock(tx, "business-roles:" + entity);
    const existing = await listBusinessRoles(tx, entity);
    if (existing.some((r) => r.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new Error(`A business role named "${name}" already exists in this business. Rename it or use that role.`);
    }
    const role: BusinessRole = {
      id: newId("brole"), entity, name, description: (input.description || "").trim(),
      status: "active", archivedAt: "", createdById: actor.id,
      createdAt: at, updatedAt: at, revision: 1,
    };
    await tx.prepare(
      `INSERT INTO business_roles (id,entity,name,description,status,archived_at,created_by_id,created_at,updated_at,revision)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(role.id, entity, role.name, role.description, role.status, "", actor.id, at, at, 1);
    await auditEvent(tx, entity, role.id, "", "role-created", actor, { name }, at);
    const permNames = await permissionRoleNames(tx);
    return {
      role,
      nameMatchesPermissionRole: permNames.some((n) => n.trim().toLowerCase() === name.toLowerCase()),
    };
  });
}

export async function updateBusinessRole(
  db: ActusDb, entity: string, roleId: string,
  input: { name?: string; description?: string; status?: "active" | "archived" },
  actor: Actor, at = nowIso()
) {
  requireManager(actor, "change a business role");
  return inTransaction(db, async (tx) => {
    await advisoryLock(tx, "business-roles:" + entity);
    const role = await getRole(tx, entity, roleId);
    if (!role) throw new Error("Business role not found for this business.");
    const name = input.name !== undefined ? input.name.trim() : role.name;
    if (!name) throw new Error("Name the business role.");
    const others = (await listBusinessRoles(tx, entity)).filter((r) => r.id !== roleId);
    if (others.some((r) => r.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new Error(`A business role named "${name}" already exists in this business.`);
    }
    const status = input.status ?? role.status;
    if (status === "archived" && role.status !== "archived") {
      const assignments = (await listRoleAssignments(tx, entity))
        .filter((a) => a.businessRoleId === roleId && (!a.effectiveTo || a.effectiveTo > at));
      if (assignments.length) {
        throw new Error("End the current and future assignments first, then archive the role. Archiving never silently vacates a job.");
      }
    }
    const next: BusinessRole = {
      ...role, name,
      description: input.description !== undefined ? input.description.trim() : role.description,
      status, archivedAt: status === "archived" ? (role.archivedAt || at) : "",
      updatedAt: at, revision: role.revision + 1,
    };
    await tx.prepare(
      "UPDATE business_roles SET name=?,description=?,status=?,archived_at=?,updated_at=?,revision=? WHERE id=? AND entity=?"
    ).run(next.name, next.description, next.status, next.archivedAt, at, next.revision, roleId, entity);
    await auditEvent(tx, entity, roleId, "",
      status === "archived" && role.status !== "archived" ? "role-archived" : "role-updated",
      actor, { name: next.name, status: next.status }, at);
    return { role: next };
  });
}

export async function assignRole(
  db: ActusDb, entity: string,
  input: {
    businessRoleId: string; userId: string; kind: "primary" | "backup";
    effectiveFrom: string; effectiveTo?: string; allocationPercent?: number; reason?: string;
  },
  actor: Actor, at = nowIso()
) {
  requireManager(actor, "assign a business role");
  const from = (input.effectiveFrom || "").trim();
  const to = (input.effectiveTo || "").trim();
  if (!from || Number.isNaN(Date.parse(from))) throw new Error("Give the assignment an effective start date and time.");
  if (to && (Number.isNaN(Date.parse(to)) || to <= from)) {
    throw new Error("The effective end must be after the start. Intervals are half-open: the end moment itself is no longer covered.");
  }
  if (input.kind !== "primary" && input.kind !== "backup") throw new Error("Assignment kind is primary or backup.");
  const allocation = input.allocationPercent ?? 100;
  if (!Number.isInteger(allocation) || allocation < 1 || allocation > 100) {
    throw new Error("Allocation is a whole percent from 1 to 100.");
  }
  return inTransaction(db, async (tx) => {
    await advisoryLock(tx, "business-role:" + entity + ":" + input.businessRoleId);
    const role = await getRole(tx, entity, input.businessRoleId);
    if (!role) throw new Error("Business role not found for this business.");
    if (role.status === "archived") throw new Error(`"${role.name}" is archived. Unarchive it before assigning anyone.`);
    const users = await listProcessUsers(tx, entity);
    const user = users.find((u) => u.id === input.userId);
    if (!user) {
      throw new Error("That person is not an active user in this business, so they cannot hold the job here.");
    }
    const existing = (await listRoleAssignments(tx, entity))
      .filter((a) => intervalsOverlap(a.effectiveFrom, a.effectiveTo, from, to));
    const duplicate = existing.find((a) => a.businessRoleId === role.id && a.userId === user.id);
    if (duplicate) {
      throw new Error(`${user.name} already holds "${role.name}" as ${duplicate.kind} over that time. End that assignment first; one person cannot be primary and backup of the same job at once.`);
    }
    if (input.kind === "primary") {
      const occupant = existing.find((a) => a.businessRoleId === role.id && a.kind === "primary");
      if (occupant) {
        const who = users.find((u) => u.id === occupant.userId)?.name ?? occupant.userId;
        throw new Error(`"${role.name}" already has a primary occupant (${who}) over that time. End or shorten that assignment, or assign the new person as backup.`);
      }
    }
    const assignment: RoleAssignment = {
      id: newId("rasn"), entity, businessRoleId: role.id, userId: user.id,
      kind: input.kind, effectiveFrom: from, effectiveTo: to,
      allocationPercent: allocation, reason: (input.reason || "").trim(),
      createdById: actor.id, createdAt: at, endedById: "", endedAt: "", revision: 1,
    };
    await tx.prepare(
      `INSERT INTO role_assignments (id,entity,business_role_id,user_id,kind,effective_from,effective_to,allocation_percent,reason,created_by_id,created_at,ended_by_id,ended_at,revision)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(assignment.id, entity, role.id, user.id, assignment.kind, from, to, allocation,
      assignment.reason, actor.id, at, "", "", 1);
    await auditEvent(tx, entity, role.id, assignment.id, "assignment-created", actor,
      { userId: user.id, kind: assignment.kind, from, to, allocation }, at);
    const all = await listRoleAssignments(tx, entity);
    const mine = allocationReport(all, from > at ? from : at).find((r) => r.userId === user.id);
    return {
      assignment, role,
      user: { id: user.id, name: user.name, permissionRole: user.role },
      allocationTotalPercent: mine?.totalPercent ?? allocation,
      overCapacity: mine?.overCapacity ?? false,
    };
  });
}

export async function endAssignment(
  db: ActusDb, entity: string, assignmentId: string,
  input: { effectiveTo: string; reason?: string }, actor: Actor, at = nowIso()
) {
  requireManager(actor, "end a business role assignment");
  const to = (input.effectiveTo || "").trim();
  if (!to || Number.isNaN(Date.parse(to))) throw new Error("Give the assignment an effective end date and time.");
  return inTransaction(db, async (tx) => {
    const rows = (await tx.prepare("SELECT * FROM role_assignments WHERE id=? AND entity=?")
      .all(assignmentId, entity)) as Record<string, unknown>[];
    if (!rows.length) throw new Error("Assignment not found for this business.");
    const assignment = assignmentFromRow(rows[0]);
    await advisoryLock(tx, "business-role:" + entity + ":" + assignment.businessRoleId);
    if (to <= assignment.effectiveFrom) throw new Error("The effective end must be after the assignment start.");
    if (assignment.effectiveTo && assignment.effectiveTo <= to) {
      return { assignment, duplicate: true };
    }
    const next = {
      ...assignment, effectiveTo: to, endedById: actor.id, endedAt: at,
      revision: assignment.revision + 1,
    };
    await tx.prepare(
      "UPDATE role_assignments SET effective_to=?,ended_by_id=?,ended_at=?,revision=? WHERE id=? AND entity=?"
    ).run(to, actor.id, at, next.revision, assignmentId, entity);
    await auditEvent(tx, entity, assignment.businessRoleId, assignmentId, "assignment-ended",
      actor, { effectiveTo: to, reason: input.reason ?? "" }, at);
    return { assignment: next, duplicate: false };
  });
}

export async function overCapacityReport(db: ActusDb, entity: string, at = nowIso()) {
  const [assignments, users] = await Promise.all([
    listRoleAssignments(db, entity), listProcessUsers(db, entity),
  ]);
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? id;
  return allocationReport(assignments, at).map((r) => ({ ...r, userName: nameOf(r.userId) }));
}

// --- Shared snapshots: users, seed rows, published steps, runs ---

type SeedRow = { id: string; cells: unknown[] };
async function readSeedRows(db: ActusDb, dbKey: string): Promise<SeedRow[]> {
  try {
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key=?")
      .all(dbKey)) as { id: string; cells: string }[];
    return rows.map((r) => {
      try { return { id: String(r.id), cells: JSON.parse(r.cells) as unknown[] }; }
      catch { return { id: String(r.id), cells: [] }; }
    });
  } catch { return []; }
}
/** Cell index of a named column (cells[0] is the row id). */
async function seedColumnIndex(db: ActusDb, dbKey: string, label: string, fallback: number): Promise<number> {
  try {
    const rows = (await db.prepare("SELECT * FROM seed_dbs WHERE key=?").all(dbKey)) as Record<string, unknown>[];
    if (rows.length) {
      const cols = JSON.parse(String(rows[0].cols)) as [string, string?][];
      const i = cols.findIndex((c) => c[0] === label);
      if (i >= 0) return i + 1;
    }
  } catch { /* fall through to the seeded shape */ }
  return fallback;
}
type AnyUser = { id: string; name: string; role: string; status: string; entities: string[] };
async function listAllUsers(db: ActusDb): Promise<AnyUser[]> {
  const [userRows, accessRows] = await Promise.all([
    readSeedRows(db, "users:users"), readSeedRows(db, "users:entity-access"),
  ]);
  const access = new Map<string, string[]>();
  for (const r of accessRows) {
    access.set(String(r.cells[1] ?? ""), String(r.cells[2] ?? "").split(",").map((e) => e.trim()).filter(Boolean));
  }
  return userRows.map((r) => ({
    id: r.id || String(r.cells[0] ?? ""), name: String(r.cells[1] ?? ""),
    role: String(r.cells[2] ?? ""), status: String(r.cells[4] ?? ""),
    entities: access.get(String(r.cells[1] ?? "")) ?? ["Entity 1"],
  })).filter((u) => u.id);
}

type PublishedStep = { mapId: string; versionId: string; versionNo: number; step: ProcessStep };
async function latestPublishedSteps(db: ActusDb, entity: string): Promise<PublishedStep[]> {
  let rows: Record<string, unknown>[] = [];
  try {
    rows = (await db.prepare("SELECT * FROM process_versions WHERE entity=?").all(entity)) as Record<string, unknown>[];
  } catch { return []; }
  const latest = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    if (String(r.phase) !== "current") continue;
    const mapId = String(r.map_id);
    const prev = latest.get(mapId);
    if (!prev || Number(r.version_no) > Number(prev.version_no)) latest.set(mapId, r);
  }
  const out: PublishedStep[] = [];
  for (const r of latest.values()) {
    try {
      const graph = JSON.parse(String(r.graph_json)) as ProcessGraph;
      for (const step of graph.steps ?? []) {
        out.push({ mapId: String(r.map_id), versionId: String(r.id), versionNo: Number(r.version_no), step });
      }
    } catch { /* a malformed frozen graph contributes no steps */ }
  }
  return out;
}

type RunSnapshot = {
  run: Record<string, unknown>; step: ProcessStep | null; nodeId: string;
  visitKey: string; revision: number; state: "queued" | "started" | "paused" | "waiting-decision" | "completed" | "open";
  queuedAt: string; startedAt: string; starterId: string; holderUserId: string;
  holderBusinessRoleId: string; pendingTransfer: boolean;
};
async function runSnapshots(db: ActusDb, entity: string): Promise<RunSnapshot[]> {
  let runs: Record<string, unknown>[] = [];
  let events: Record<string, unknown>[] = [];
  let versions: Record<string, unknown>[] = [];
  let transfers: Record<string, unknown>[] = [];
  try { runs = (await db.prepare("SELECT * FROM process_runs WHERE entity=?").all(entity)) as Record<string, unknown>[]; } catch { return []; }
  try { events = (await db.prepare("SELECT * FROM process_step_events WHERE entity=?").all(entity)) as Record<string, unknown>[]; } catch { events = []; }
  try { versions = (await db.prepare("SELECT * FROM process_versions WHERE entity=?").all(entity)) as Record<string, unknown>[]; } catch { versions = []; }
  try { transfers = (await db.prepare("SELECT * FROM process_run_transfers WHERE entity=?").all(entity)) as Record<string, unknown>[]; } catch { transfers = []; }
  const graphByVersion = new Map<string, ProcessGraph>();
  for (const v of versions) {
    try { graphByVersion.set(String(v.id), JSON.parse(String(v.graph_json)) as ProcessGraph); } catch { /* skip */ }
  }
  return runs.map((run) => {
    const graph = graphByVersion.get(String(run.version_id));
    const node = graph?.nodes.find((n) => n.id === run.current_node_id);
    const step = node?.stepId ? graph?.steps.find((s) => s.id === node.stepId) ?? null : null;
    const nodeId = String(run.current_node_id ?? "");
    const runEvents = events.filter((e) => String(e.run_id) === String(run.id))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
    const nodeEvents = runEvents.filter((e) => String(e.node_id) === nodeId);
    let visitStart = -1;
    nodeEvents.forEach((e, i) => {
      if (e.event_type === "queued" || e.event_type === "reopened") visitStart = i;
    });
    const visit = nodeEvents.slice(visitStart + 1);
    const queued = visitStart >= 0 ? nodeEvents[visitStart] : undefined;
    const started = visit.find((e) => e.event_type === "started");
    const status = String(run.status);
    const visitKey = currentVisitKey(runEvents, nodeId);
    return {
      run, step, nodeId, visitKey,
      revision: Number(run.revision ?? 1) || 1,
      state: status === "completed" ? "completed"
        : status === "paused" ? "paused"
        : status === "waiting-decision" ? "waiting-decision"
        : started ? "started" : "queued",
      queuedAt: String(queued?.created_at ?? run.started_at ?? ""),
      startedAt: String(started?.created_at ?? ""),
      starterId: String(started?.actor_id ?? ""),
      holderUserId: String(run.holder_user_id ?? ""),
      holderBusinessRoleId: String(run.holder_business_role_id ?? ""),
      pendingTransfer: transfers.some((t) =>
        String(t.run_id) === String(run.id) && String(t.visit_key) === visitKey &&
        (t.status === "pending-acceptance" || t.status === "escalated")),
    };
  });
}

/** Who a run visit currently belongs to, for preview and view. */
function runOwnerIds(
  snap: RunSnapshot, roles: BusinessRole[], assignments: RoleAssignment[],
  permissionNames: string[], at: string
): { userIds: string[]; businessRoleId: string; legacyMapping: string } {
  if (snap.holderUserId) return { userIds: [snap.holderUserId], businessRoleId: snap.step?.businessRoleId ?? "", legacyMapping: "by-id" };
  if (snap.holderBusinessRoleId) {
    const occ = occupantsAt(assignments.map(toAssignmentRow), snap.holderBusinessRoleId, at);
    return { userIds: [...occ.primaryUserIds, ...occ.backupUserIds], businessRoleId: snap.holderBusinessRoleId, legacyMapping: "by-id" };
  }
  if (snap.starterId) return { userIds: [snap.starterId], businessRoleId: snap.step?.businessRoleId ?? "", legacyMapping: "by-id" };
  if (snap.step?.assigneeUserId) return { userIds: [snap.step.assigneeUserId], businessRoleId: snap.step.businessRoleId ?? "", legacyMapping: "by-id" };
  if (snap.step) {
    const mapped = mapLegacyStepRole(snap.step, roles, permissionNames);
    if (mapped.businessRoleId) {
      const occ = occupantsAt(assignments.map(toAssignmentRow), mapped.businessRoleId, at);
      return { userIds: occ.primaryUserIds, businessRoleId: mapped.businessRoleId, legacyMapping: mapped.status };
    }
    return { userIds: [], businessRoleId: "", legacyMapping: mapped.status };
  }
  return { userIds: [], businessRoleId: "", legacyMapping: "none" };
}
function toAssignmentRow(a: RoleAssignment) {
  return {
    business_role_id: a.businessRoleId, user_id: a.userId, kind: a.kind,
    effective_from: a.effectiveFrom, effective_to: a.effectiveTo,
  };
}

const OPEN_TASK_STATUSES = new Set(["to do", "in progress", "open", "pending", ""]);
async function openTasks(db: ActusDb, entity: string) {
  const [rows, entityIdx, assignedIdx, statusIdx, dueIdx] = await Promise.all([
    readSeedRows(db, "projects:tasks"),
    seedColumnIndex(db, "projects:tasks", "Entity", 6),
    seedColumnIndex(db, "projects:tasks", "Assigned to", 5),
    seedColumnIndex(db, "projects:tasks", "Status", 2),
    seedColumnIndex(db, "projects:tasks", "Due", 3),
  ]);
  return rows
    .filter((r) => (String(r.cells[entityIdx] ?? "").trim() || "Entity 1") === entity)
    .filter((r) => OPEN_TASK_STATUSES.has(String(r.cells[statusIdx] ?? "").trim().toLowerCase()))
    .map((r) => ({
      id: r.id, title: String(r.cells[1] ?? ""), status: String(r.cells[statusIdx] ?? ""),
      due: String(r.cells[dueIdx] ?? ""), assignedTo: String(r.cells[assignedIdx] ?? ""),
    }));
}
async function pendingApprovals(db: ActusDb, entity: string) {
  const key = "workflows:approval-workflows";
  const [rows, entityIdx, approverIdx, statusIdx, dueIdx] = await Promise.all([
    readSeedRows(db, key),
    seedColumnIndex(db, key, "Entity", 6),
    seedColumnIndex(db, key, "Approver", 3),
    seedColumnIndex(db, key, "Status", 4),
    seedColumnIndex(db, key, "Due", 5),
  ]);
  return rows
    .filter((r) => (String(r.cells[entityIdx] ?? "").trim() || "Entity 1") === entity)
    .filter((r) => String(r.cells[statusIdx] ?? "").trim().toLowerCase() === "pending")
    .map((r) => ({
      id: r.id, title: String(r.cells[1] ?? ""), type: String(r.cells[2] ?? ""),
      approver: String(r.cells[approverIdx] ?? ""), due: String(r.cells[dueIdx] ?? ""),
    }));
}

// --- Roles view, vacancy coverage, job description draft ---

export async function ensureVacancyCoverageTask(
  db: ActusDb, entity: string, roleId: string, actor: Actor, at = nowIso()
) {
  const role = await getRole(db, entity, roleId);
  if (!role) throw new Error("Business role not found for this business.");
  if (role.status === "archived") return { created: false, task: null, reason: "Role is archived." };
  const assignments = await listRoleAssignments(db, entity);
  const occ = occupantsAt(assignments.map(toAssignmentRow), roleId, at);
  if (occ.primaryUserIds.length) return { created: false, task: null, reason: "Role has a primary occupant." };
  const day = at.slice(0, 10);
  // A08 dedupe: one open coverage task per vacant role per
  // business, across days. Yesterday's still-open task is the
  // coverage task; a new day must not stack a second one, and a
  // same-id task in another business or already done must not
  // block or impersonate this business's task.
  const [entityIdx, assignedIdx, statusIdx, dueIdx, priorityIdx] = await Promise.all([
    seedColumnIndex(db, "projects:tasks", "Entity", 6),
    seedColumnIndex(db, "projects:tasks", "Assigned to", 5),
    seedColumnIndex(db, "projects:tasks", "Status", 2),
    seedColumnIndex(db, "projects:tasks", "Due", 3),
    seedColumnIndex(db, "projects:tasks", "Priority", 4),
  ]);
  const taskRows = await readSeedRows(db, "projects:tasks");
  const openExisting = taskRows.find((r) =>
    r.id.startsWith(`vacancy-${roleId}-`) &&
    (String(r.cells[entityIdx] ?? "").trim() || "Entity 1") === entity &&
    OPEN_TASK_STATUSES.has(String(r.cells[statusIdx] ?? "").trim().toLowerCase()));
  if (openExisting) {
    return {
      created: false,
      task: { id: openExisting.id, title: String(openExisting.cells[1] ?? "") },
      reason: "Coverage task already open for this vacant role.",
    };
  }
  let taskId = `vacancy-${roleId}-${day}`;
  if (taskRows.some((r) => r.id === taskId)) {
    let n = 2;
    while (taskRows.some((r) => r.id === `${taskId}-${n}`)) n += 1;
    taskId = `${taskId}-${n}`;
  }
  const width = Math.max(entityIdx, assignedIdx, statusIdx, dueIdx, priorityIdx) + 1;
  const cells: unknown[] = Array.from({ length: width }, () => "");
  const due = new Date(Date.parse(at) + 7 * 86400000).toISOString().slice(0, 10);
  cells[0] = taskId;
  cells[1] = `Cover vacant role: ${role.name}`;
  cells[statusIdx] = "To do";
  cells[dueIdx] = due;
  cells[priorityIdx] = "High";
  cells[assignedIdx] = "";
  cells[entityIdx] = entity;
  const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key=?")
    .get("projects:tasks")) as { m: number };
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
    .run("projects:tasks", taskId, JSON.stringify(cells), Number(pos?.m ?? -1) + 1);
  await auditEvent(db, entity, roleId, "", "vacancy-coverage-task", actor, { taskId }, at);
  return { created: true, task: { id: taskId, title: String(cells[1]), due }, reason: "Vacancy coverage task created." };
}

export function buildJobDescriptionDraft(
  role: BusinessRole,
  steps: { mapId: string; versionNo: number; step: ProcessStep }[],
  at = nowIso()
) {
  const responsibilities = steps.map(({ step }) => ({
    title: step.title, details: step.details ?? "",
    minutesPerRun: step.minutesPerRun ?? 0, timesPerMonth: step.timesPerMonth ?? 0,
    sopId: step.sopId ?? "", sopVersion: step.sopVersion ?? "",
  }));
  const sopChecklist = steps
    .filter(({ step }) => step.sopId)
    .map(({ step }) => ({
      stepTitle: step.title, sopId: step.sopId!, sopVersion: step.sopVersion ?? "",
      acknowledgmentRequired: true,
    }));
  const estimatedMinutesPerMonth = responsibilities.reduce(
    (sum, r) => sum + r.minutesPerRun * r.timesPerMonth, 0);
  return {
    status: "draft" as const,
    roleId: role.id, roleName: role.name, entity: role.entity,
    purpose: role.description || `Own the ${role.name} steps in the process tree.`,
    responsibilities, sopChecklist, estimatedMinutesPerMonth,
    sourceSteps: steps.map(({ mapId, versionNo, step }) => ({ mapId, versionNo, stepId: step.id, title: step.title })),
    generatedAt: at,
    note: "Draft from published steps only. A manager reviews and edits before this becomes the job description.",
  };
}

export async function jobDescriptionDraft(db: ActusDb, entity: string, roleId: string, at = nowIso()) {
  const role = await getRole(db, entity, roleId);
  if (!role) throw new Error("Business role not found for this business.");
  const [published, roles, permNames] = await Promise.all([
    latestPublishedSteps(db, entity), listBusinessRoles(db, entity), permissionRoleNames(db),
  ]);
  const mine = published.filter(({ step }) =>
    step.businessRoleId === roleId ||
    mapLegacyStepRole(step, roles, permNames).businessRoleId === roleId);
  return buildJobDescriptionDraft(role, mine, at);
}

export async function rolesView(
  db: ActusDb, entity: string, at = nowIso(),
  options: { ensureCoverageTasks?: boolean; actor?: Actor } = {}
) {
  const [roles, assignments, users, published, snaps, tasks, permNames] = await Promise.all([
    listBusinessRoles(db, entity), listRoleAssignments(db, entity),
    listAllUsers(db), latestPublishedSteps(db, entity),
    runSnapshots(db, entity), openTasks(db, entity), permissionRoleNames(db),
  ]);
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? id;
  const today = at.slice(0, 10);
  const openSnaps = snaps.filter((s) => s.state !== "completed");
  const legacySteps = published
    .map(({ mapId, versionNo, step }) => ({
      mapId, versionNo, stepId: step.id, title: step.title,
      legacyRole: step.role ?? "", backupRole: step.backupRole ?? "",
      mapping: mapLegacyStepRole(step, roles, permNames),
    }))
    .filter((s) => s.mapping.status === "ambiguous" || s.mapping.status === "unmapped");
  const view = [];
  for (const role of roles) {
    const occ = occupantsAt(assignments.map(toAssignmentRow), role.id, at);
    const occupantId = occ.primaryUserIds[0] ?? "";
    const roleAssignments = assignments.filter((a) => a.businessRoleId === role.id);
    const mySteps = published.filter(({ step }) =>
      step.businessRoleId === role.id ||
      mapLegacyStepRole(step, roles, permNames).businessRoleId === role.id);
    const myRuns = openSnaps.filter((s) => {
      const owner = runOwnerIds(s, roles, assignments, permNames, at);
      return owner.businessRoleId === role.id ||
        s.step?.businessRoleId === role.id ||
        (occupantId && owner.userIds.includes(occupantId) && s.step?.businessRoleId === role.id);
    });
    const wip = myRuns.filter((s) => s.state === "started" || s.state === "paused").length;
    const overdueRuns = myRuns.filter((s) => {
      const limit = Number(s.step?.responseMinutes ?? 0);
      return limit > 0 && s.state === "queued" && s.queuedAt &&
        Date.parse(at) - Date.parse(s.queuedAt) > limit * 60000;
    }).length;
    const occupantTasks = occupantId
      ? tasks.filter((t) => t.assignedTo === nameOf(occupantId)) : [];
    const overdueTasks = occupantTasks.filter((t) => t.due && t.due < today).length;
    const allocation = roleAssignments
      .filter((a) => a.userId === occupantId && assignmentActiveAt(a, at))
      .reduce((sum, a) => sum + a.allocationPercent, 0);
    const vacant = role.status === "active" && !occupantId;
    let coverageTask: { id: string; title: string } | null = null;
    const existingTask = tasks.find((t) => t.id.startsWith(`vacancy-${role.id}-`));
    if (existingTask) coverageTask = { id: existingTask.id, title: existingTask.title };
    if (vacant && options.ensureCoverageTasks && options.actor && !coverageTask) {
      const made = await ensureVacancyCoverageTask(db, entity, role.id, options.actor, at);
      if (made.task) coverageTask = { id: made.task.id, title: made.task.title };
    }
    view.push({
      role,
      occupant: occupantId ? { userId: occupantId, name: nameOf(occupantId) } : null,
      backups: occ.backupUserIds.map((id) => ({ userId: id, name: nameOf(id) })),
      vacant,
      coverageTask,
      assignments: roleAssignments,
      steps: mySteps.map(({ mapId, versionNo, step }) => ({
        mapId, versionNo, stepId: step.id, title: step.title,
        sopId: step.sopId ?? "", sopVersion: step.sopVersion ?? "",
      })),
      load: {
        open: myRuns.length, wip, overdue: overdueRuns + overdueTasks,
        openTasks: occupantTasks.length,
        estimatedMinutes: myRuns.reduce((sum, s) => sum + (Number(s.step?.minutesPerRun ?? 0) || 0), 0),
        allocationPercent: allocation,
      },
      runs: myRuns.map((s) => ({
        runId: String(s.run.id), title: String(s.run.linked_title ?? ""),
        stepTitle: s.step?.title ?? "", state: s.state,
        visitKey: s.visitKey, revision: s.revision, pendingTransfer: s.pendingTransfer,
      })),
    });
  }
  return {
    entity, at, roles: view, legacySteps,
    overCapacity: allocationReport(assignments, at)
      .filter((r) => r.overCapacity)
      .map((r) => ({ ...r, userName: nameOf(r.userId) })),
    users: users.filter((u) => u.status === "Active" && u.entities.includes(entity))
      .map((u) => ({ id: u.id, name: u.name, permissionRole: u.role })),
  };
}

// --- Departure preview (R02) ---

export async function departurePreview(db: ActusDb, entity: string, userId: string, at = nowIso()) {
  const [roles, assignments, users, snaps, tasks, approvals, permNames, published] = await Promise.all([
    listBusinessRoles(db, entity), listRoleAssignments(db, entity),
    listAllUsers(db), runSnapshots(db, entity), openTasks(db, entity),
    pendingApprovals(db, entity), permissionRoleNames(db), latestPublishedSteps(db, entity),
  ]);
  const person = users.find((u) => u.id === userId);
  if (!person || !person.entities.includes(entity)) {
    throw new Error("That person is not a user in this business, so there is no departure to preview here.");
  }
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? id;
  const allocation = allocationReport(assignments, at);
  const allocationOf = (id: string) => allocation.find((r) => r.userId === id)?.totalPercent ?? 0;
  const openSnaps = snaps.filter((s) => s.state !== "completed");
  const held = openSnaps
    .map((s) => ({ snap: s, owner: runOwnerIds(s, roles, assignments, permNames, at) }))
    .filter(({ owner }) => owner.userIds.includes(userId));
  const loadOf = (id: string) => openSnaps.filter((s) =>
    runOwnerIds(s, roles, assignments, permNames, at).userIds.includes(id)).length;

  const eligibleFor = (snap: RunSnapshot) => {
    const step = snap.step;
    const backupIds = new Set<string>();
    if (step?.backupBusinessRoleId) {
      const occ = occupantsAt(assignments.map(toAssignmentRow), step.backupBusinessRoleId, at);
      [...occ.primaryUserIds, ...occ.backupUserIds].forEach((id) => backupIds.add(id));
    }
    if (step?.businessRoleId) {
      occupantsAt(assignments.map(toAssignmentRow), step.businessRoleId, at)
        .backupUserIds.forEach((id) => backupIds.add(id));
    }
    if (step?.backupUserId) backupIds.add(step.backupUserId);
    return users
      .filter((u) => u.status === "Active" && u.entities.includes(entity) && u.id !== userId)
      .map((u) => ({
        userId: u.id, name: u.name, permissionRole: u.role,
        isBackup: backupIds.has(u.id),
        allocationPercent: allocationOf(u.id),
        overCapacity: allocationOf(u.id) > 100,
        openRuns: loadOf(u.id),
        rank: backupIds.has(u.id) ? 0 : (u.role === "Admin" || u.role === "Manager") ? 1 : 2,
      }))
      .sort((a, b) => a.rank - b.rank || a.openRuns - b.openRuns || a.name.localeCompare(b.name));
  };

  const runItem = ({ snap, owner }: (typeof held)[number]) => ({
    runId: String(snap.run.id), title: String(snap.run.linked_title ?? ""),
    stepId: snap.step?.id ?? "", stepTitle: snap.step?.title ?? "",
    nodeId: snap.nodeId, visitKey: snap.visitKey, revision: snap.revision,
    state: snap.state, queuedAt: snap.queuedAt, startedAt: snap.startedAt,
    pendingTransfer: snap.pendingTransfer,
    businessRoleId: owner.businessRoleId, legacyMapping: owner.legacyMapping,
    sopId: snap.step?.sopId ?? "", sopVersion: snap.step?.sopVersion ?? "",
    eligible: eligibleFor(snap),
  });
  const items = held.map(runItem);
  const myRoles = assignments
    .filter((a) => a.userId === userId && assignmentActiveAt(a, at))
    .map((a) => {
      const role = roles.find((r) => r.id === a.businessRoleId);
      const occ = occupantsAt(assignments.map(toAssignmentRow), a.businessRoleId, at);
      return {
        assignment: a, roleName: role?.name ?? a.businessRoleId,
        backups: occ.backupUserIds.filter((id) => id !== userId)
          .map((id) => ({ userId: id, name: nameOf(id) })),
        vacantAfterDeparture: a.kind === "primary",
      };
    });
  const gaps: { kind: string; detail: string; roleId?: string; runId?: string }[] = [];
  for (const r of myRoles) {
    if (r.assignment.kind === "primary" && !r.backups.length) {
      gaps.push({
        kind: "no-backup", roleId: r.assignment.businessRoleId,
        detail: `"${r.roleName}" has no backup. Departure leaves the job vacant with nobody named to cover it.`,
      });
    }
  }
  for (const item of items) {
    if (!item.eligible.length) {
      gaps.push({ kind: "no-eligible-replacement", runId: item.runId, detail: `No active person in this business can take "${item.stepTitle}".` });
    }
    if (item.legacyMapping === "ambiguous") {
      gaps.push({ kind: "legacy-ambiguous", runId: item.runId, detail: `Step "${item.stepTitle}" uses a legacy role name that maps ambiguously. Repoint it to a business role id.` });
    }
  }
  const legacyAmbiguous = published
    .filter(({ step }) => mapLegacyStepRole(step, roles, permNames).status === "ambiguous")
    .map(({ mapId, step }) => ({ mapId, stepId: step.id, title: step.title, legacyRole: step.role ?? "" }));

  return {
    entity, at,
    person: { userId: person.id, name: person.name, permissionRole: person.role, status: person.status },
    roles: myRoles,
    queued: items.filter((i) => i.state === "queued"),
    started: items.filter((i) => i.state === "started"),
    paused: items.filter((i) => i.state === "paused"),
    waitingDecision: items.filter((i) => i.state === "waiting-decision"),
    approvals: approvals.filter((a) => a.approver === person.name),
    tasks: tasks.filter((t) => t.assignedTo === person.name),
    gaps, legacyAmbiguous,
    capacity: {
      allocationPercent: allocationOf(userId),
      overCapacity: allocationOf(userId) > 100,
      openRuns: held.length,
      candidates: users
        .filter((u) => u.status === "Active" && u.entities.includes(entity) && u.id !== userId)
        .map((u) => ({
          userId: u.id, name: u.name, permissionRole: u.role,
          allocationPercent: allocationOf(u.id), overCapacity: allocationOf(u.id) > 100,
          openRuns: loadOf(u.id),
        }))
        .sort((a, b) => a.openRuns - b.openRuns || a.name.localeCompare(b.name)),
    },
  };
}

// --- Transfer, acceptance, escalation (R02) ---

export type TransferRow = {
  id: string; entity: string; requestId: string; runId: string; nodeId: string;
  stepId: string; visitKey: string; fromUserId: string;
  destinationUserId: string; destinationBusinessRoleId: string;
  reason: string; status: string; expectedRevision: number; resultingRevision: number;
  acceptBy: string; createdById: string; createdAt: string;
  acceptedById: string; acceptedAt: string; escalatedAt: string;
};
function transferFromRow(r: Record<string, unknown>): TransferRow {
  return {
    id: String(r.id), entity: String(r.entity), requestId: String(r.request_id),
    runId: String(r.run_id), nodeId: String(r.node_id ?? ""), stepId: String(r.step_id ?? ""),
    visitKey: String(r.visit_key ?? ""), fromUserId: String(r.from_user_id ?? ""),
    destinationUserId: String(r.destination_user_id ?? ""),
    destinationBusinessRoleId: String(r.destination_business_role_id ?? ""),
    reason: String(r.reason ?? ""), status: String(r.status),
    expectedRevision: Number(r.expected_revision ?? 0), resultingRevision: Number(r.resulting_revision ?? 0),
    acceptBy: String(r.accept_by ?? ""), createdById: String(r.created_by_id ?? ""),
    createdAt: String(r.created_at ?? ""), acceptedById: String(r.accepted_by_id ?? ""),
    acceptedAt: String(r.accepted_at ?? ""), escalatedAt: String(r.escalated_at ?? ""),
  };
}
async function queueOutbox(
  db: ActusDb, entity: string, recipientUserId: string, kind: string,
  subject: string, body: string, payload: Record<string, unknown>,
  dedupeKey: string, at: string
) {
  const existing = (await db.prepare("SELECT * FROM notification_outbox WHERE entity=? AND dedupe_key=?")
    .all(entity, dedupeKey)) as Record<string, unknown>[];
  if (existing.length) return existing[0];
  const id = newId("out");
  await db.prepare(
    `INSERT INTO notification_outbox (id,entity,recipient_user_id,kind,subject,body,payload_json,status,dedupe_key,attempts,created_at,sent_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, entity, recipientUserId, kind, subject, body, JSON.stringify(payload),
    "pending", dedupeKey, 0, at, "");
  return { id };
}
export async function listNotificationOutbox(db: ActusDb, entity: string, status = "") {
  const rows = (await db.prepare("SELECT * FROM notification_outbox WHERE entity=?")
    .all(entity)) as Record<string, unknown>[];
  return rows.filter((r) => !status || String(r.status) === status)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
}
export async function markOutboxSent(db: ActusDb, entity: string, outboxId: string, at = nowIso()) {
  const rows = (await db.prepare("SELECT * FROM notification_outbox WHERE id=? AND entity=?")
    .all(outboxId, entity)) as Record<string, unknown>[];
  if (!rows.length) throw new Error("Outbox row not found for this business.");
  await db.prepare("UPDATE notification_outbox SET status=?,sent_at=?,attempts=? WHERE id=? AND entity=?")
    .run("sent", at, Number(rows[0].attempts ?? 0) + 1, outboxId, entity);
  return { id: outboxId, status: "sent", sentAt: at };
}

function isApprovalStep(step: ProcessStep | null, nodeKind: string): boolean {
  if (nodeKind === "gateway-if") return true;
  const text = `${step?.title ?? ""} ${step?.details ?? ""}`.toLowerCase();
  return /\bapprov/.test(text);
}

export async function transferRunVisit(
  db: ActusDb, entity: string,
  input: {
    runId: string; visitKey: string; expectedRevision: number;
    destinationUserId?: string; destinationBusinessRoleId?: string;
    fromUserId?: string; reason: string; requestId: string;
    acceptByMinutes?: number;
  },
  actor: Actor, at = nowIso()
) {
  const requestId = (input.requestId || "").trim();
  const reason = (input.reason || "").trim();
  if (!requestId) throw new Error("A transfer needs a request id, reused only by a retry of the same transfer.");
  if (!reason) throw new Error("Give the handoff a reason, for example departure, illness, or return from leave.");
  const destUser = (input.destinationUserId || "").trim();
  const destRole = (input.destinationBusinessRoleId || "").trim();
  if (!!destUser === !!destRole) {
    throw new Error("Pick one destination: a named replacement or a business role queue.");
  }
  const intentHash = crypto.createHash("sha256").update(JSON.stringify([
    entity, input.runId, input.visitKey, input.expectedRevision,
    input.fromUserId ?? "", destUser, destRole, reason,
  ])).digest("hex");
  return inTransaction(db, async (tx) => {
    await advisoryLock(tx, "handoff:" + entity + ":" + requestId);
    const prior = (await tx.prepare("SELECT * FROM process_run_transfers WHERE entity=? AND request_id=?")
      .all(entity, requestId)) as Record<string, unknown>[];
    if (prior.length) {
      if (String(prior[0].intent_hash) !== intentHash) {
        throw new Error("That request id was already used for a different transfer. A retry resends the same intent; a changed destination or reason needs a fresh request id.");
      }
      return { transfer: transferFromRow(prior[0]), duplicate: true };
    }
    await lockRun(tx, entity, input.runId);
    const detail = await getRun(tx, entity, input.runId);
    if (!detail) throw new Error("Run not found for this business. A handoff never crosses businesses.");
    const run = detail.run;
    if (String(run.status) === "completed") throw new Error("This run is already completed, so there is no visit to transfer.");
    if (detail.visitKey !== input.visitKey) {
      throw new Error("That visit has already moved on. Refresh the departure preview and transfer the current visit.");
    }
    if (detail.revision !== input.expectedRevision) {
      throw new Error(`This run changed since the preview (revision ${detail.revision}, expected ${input.expectedRevision}). Another manager or move got there first; refresh before transferring.`);
    }
    const step = detail.currentStep;
    const [roles, assignments, users, permNames] = await Promise.all([
      listBusinessRoles(tx, entity), listRoleAssignments(tx, entity),
      listAllUsers(tx), permissionRoleNames(tx),
    ]);
    const snaps = await runSnapshots(tx, entity);
    const snap = snaps.find((s) => String(s.run.id) === input.runId)!;
    const owner = runOwnerIds(snap, roles, assignments, permNames, at);
    // The actual holder is derived server-side, never trusted from
    // the caller (Codex PR #52): an accepted holder first, then the
    // person who started this visit, then the step owner (named
    // assignee or role occupants) for a visit nobody has claimed.
    // A caller-supplied fromUserId names the departing person in a
    // manager departure transfer; it grants a non-manager nothing.
    const actualHolderIds = snap.holderUserId
      ? [snap.holderUserId]
      : snap.starterId
        ? [snap.starterId]
        : owner.userIds;
    const suppliedFrom = (input.fromUserId || "").trim();
    const fromUserId = suppliedFrom || actualHolderIds[0] || owner.userIds[0] || "";
    // Authorization: a manager transfers anyone's visit; the holder
    // may hand their own visit directly to a named replacement.
    // Nobody else, and the destination never pulls work to itself.
    const direct = !!actor.id && actualHolderIds.includes(actor.id);
    if (!isManager(actor) && !direct) {
      throw new Error("Only an Admin or Manager, or the person holding the step, can transfer this visit.");
    }
    if (!isManager(actor) && suppliedFrom && suppliedFrom !== actor.id) {
      throw new Error("A direct handoff names the person holding the step as the one handing off. A manager transfers someone else's visit.");
    }
    if (destUser && actor.id === destUser && !isManager(actor)) {
      throw new Error("The replacement cannot pull the step to themselves. The holder or a manager hands it over, then the replacement accepts.");
    }
    let recipientIds: string[] = [];
    if (destUser) {
      const dest = users.find((u) => u.id === destUser);
      if (!dest || dest.status !== "Active" || !dest.entities.includes(entity)) {
        throw new Error("The replacement is not an active user in this business. A handoff never crosses businesses.");
      }
      if (destUser === fromUserId) throw new Error("The replacement is the person handing off. Pick someone else.");
      recipientIds = [destUser];
    } else {
      const role = roles.find((r) => r.id === destRole);
      if (!role) throw new Error("Destination business role not found for this business.");
      if (role.status === "archived") throw new Error(`"${role.name}" is archived, so its queue cannot take work.`);
      const occ = occupantsAt(assignments.map(toAssignmentRow), destRole, at);
      recipientIds = [...new Set([...occ.primaryUserIds, ...occ.backupUserIds])]
        .filter((id) => id !== fromUserId);
      if (!recipientIds.length) {
        throw new Error(`"${role.name}" is vacant, so its queue has nobody to accept. Assign an occupant or pick a named replacement.`);
      }
    }
    // Separation of duties: an approval visit never lands on the
    // person who started the run (the requester), whoever asks.
    if (isApprovalStep(step, detail.currentNode?.kind ?? "")) {
      const requester = String(run.started_by_id ?? "");
      if (requester && recipientIds.includes(requester) && destUser === requester) {
        throw new Error("Separation of duties: the person who started this run cannot approve it. Pick a different replacement.");
      }
      if (requester && destRole && recipientIds.every((id) => id === requester)) {
        throw new Error("Separation of duties: that queue's only occupant started this run and cannot approve it.");
      }
    }
    const pending = (await tx.prepare("SELECT * FROM process_run_transfers WHERE entity=? AND run_id=?")
      .all(entity, input.runId)) as Record<string, unknown>[];
    if (pending.some((t) => String(t.visit_key) === input.visitKey &&
      (t.status === "pending-acceptance" || t.status === "escalated"))) {
      throw new Error("This visit already has a handoff waiting for acceptance.");
    }
    const acceptMinutes = input.acceptByMinutes ?? (Number(step?.responseMinutes ?? 0) || 240);
    if (!Number.isFinite(acceptMinutes) || acceptMinutes <= 0 || acceptMinutes > 7 * 24 * 60) {
      throw new Error("The accept-by window must be between 1 minute and 7 days.");
    }
    const acceptBy = new Date(Date.parse(at) + acceptMinutes * 60000).toISOString();
    const transferId = newId("xfer");
    const resultingRevision = detail.revision + 1;
    await tx.prepare(
      `INSERT INTO process_run_transfers (id,entity,request_id,run_id,node_id,step_id,visit_key,from_user_id,destination_user_id,destination_business_role_id,reason,status,expected_revision,resulting_revision,intent_hash,accept_by,created_by_id,created_at,accepted_by_id,accepted_at,escalated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(transferId, entity, requestId, input.runId, detail.currentNode?.id ?? "",
      step?.id ?? "", input.visitKey, fromUserId, destUser, destRole, reason,
      "pending-acceptance", input.expectedRevision, resultingRevision, intentHash,
      acceptBy, actor.id, at, "", "", "");
    await tx.prepare(
      `INSERT INTO process_step_events (id,run_id,entity,node_id,step_id,event_type,actor,actor_id,queue,assigned_role,note,idempotency_key,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(newId("ev"), input.runId, entity, detail.currentNode?.id ?? "", step?.id ?? "",
      "transferred", actor.name, actor.id, "", destRole,
      `${reason} Handed to ${destUser || destRole}; waiting for acceptance.`,
      "transfer:" + requestId, at);
    await tx.prepare(
      "UPDATE process_runs SET holder_user_id=?,holder_business_role_id=?,revision=? WHERE id=? AND entity=?"
    ).run(destUser, destRole, resultingRevision, input.runId, entity);
    for (const recipientId of recipientIds) {
      await queueOutbox(tx, entity, recipientId, "handoff-acceptance",
        `Accept handoff: ${step?.title ?? "step"}`,
        `${reason} Accept the handoff to continue the same visit. The original history and elapsed time stay on the run.`,
        { transferId, runId: input.runId, visitKey: input.visitKey, acceptBy },
        `transfer:${requestId}:to:${recipientId}`, at);
    }
    const row = (await tx.prepare("SELECT * FROM process_run_transfers WHERE id=? AND entity=?")
      .all(transferId, entity)) as Record<string, unknown>[];
    return { transfer: transferFromRow(row[0]), duplicate: false };
  });
}

async function backupRecipientIds(
  db: ActusDb, entity: string, step: ProcessStep | null, at: string
): Promise<string[]> {
  const [assignments, users] = await Promise.all([
    listRoleAssignments(db, entity), listAllUsers(db),
  ]);
  const ids = new Set<string>();
  if (step?.backupUserId) ids.add(step.backupUserId);
  if (step?.backupBusinessRoleId) {
    const occ = occupantsAt(assignments.map(toAssignmentRow), step.backupBusinessRoleId, at);
    [...occ.primaryUserIds, ...occ.backupUserIds].forEach((id) => ids.add(id));
  }
  if (step?.businessRoleId) {
    occupantsAt(assignments.map(toAssignmentRow), step.businessRoleId, at)
      .backupUserIds.forEach((id) => ids.add(id));
  }
  if (!ids.size && step?.backupRole) {
    users.filter((u) => u.role === step.backupRole && u.status === "Active" && u.entities.includes(entity))
      .forEach((u) => ids.add(u.id));
  }
  return [...ids].filter((id) =>
    users.some((u) => u.id === id && u.status === "Active" && u.entities.includes(entity)));
}

function handoffNotice(raw: string) {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { transferId, runId, visitKey, gap } = value as Record<string, unknown>;
  if (typeof transferId !== "string" || !transferId.trim() || /[\u0000\ud800-\udfff]/u.test(transferId) ||
      typeof runId !== "string" || !runId.trim() ||
      (visitKey !== undefined && typeof visitKey !== "string") ||
      (gap !== undefined && gap !== "")) return null;
  return { transferId, runId, visitKey };
}

export async function pendingHandoffs(db: ActusDb, entity: string, recipient: string) {
  if (!recipient) return [];
  const notices = await db.prepare(
    "SELECT subject, payload_json FROM notification_outbox WHERE entity=? AND recipient_user_id=? AND kind IN ('handoff-acceptance','handoff-escalated') ORDER BY created_at DESC, id DESC"
  ).all<{ subject: string; payload_json: string }>(entity, recipient);
  const candidates = notices.flatMap(({ subject, payload_json }) => {
    const payload = handoffNotice(payload_json);
    return payload ? [{ subject, ...payload }] : [];
  });
  if (!candidates.length) return [];

  // Bind one JSON array of IDs per query. Never cast untrusted outbox text in SQL.
  const transfers = await db.prepare(
    `SELECT id, run_id, visit_key FROM process_run_transfers WHERE entity=?
     AND status IN ('pending-acceptance','escalated')
     AND id IN (SELECT json_array_elements_text(?::json))`
  ).all<{ id: string; run_id: string; visit_key: string }>(entity, JSON.stringify([...new Set(candidates.map(c => c.transferId))]));
  if (!transfers.length) return [];
  const active = new Map(transfers.map(row => [row.id, row]));
  const runIds = JSON.stringify([...new Set(transfers.map(t => t.run_id))]);
  const runs = await db.prepare(
    "SELECT id, current_node_id, version_id FROM process_runs WHERE entity=? AND id IN (SELECT json_array_elements_text(?::json))"
  ).all<{ id: string; current_node_id: string; version_id: string }>(entity, runIds);
  const byRun = new Map(runs.map(run => [run.id, run]));
  const versions = await db.prepare(
    "SELECT id, graph_json FROM process_versions WHERE entity=? AND id IN (SELECT json_array_elements_text(?::json))"
  ).all<{ id: string; graph_json: string }>(entity, JSON.stringify([...new Set(runs.map(run => run.version_id))]));
  const graphs = new Map<string, ProcessGraph>();
  for (const version of versions) {
    try { graphs.set(version.id, JSON.parse(version.graph_json)); } catch { /* unreadable frozen version */ }
  }
  const events = await db.prepare(
    `SELECT run_id, node_id, event_type, idempotency_key FROM process_step_events WHERE entity=?
     AND event_type IN ('queued','reopened') AND run_id IN (SELECT json_array_elements_text(?::json))
     ORDER BY created_at, id`
  ).all<{ run_id: string; node_id: string; event_type: string; idempotency_key: string }>(entity, runIds);
  const visits = new Map<string, typeof events>();
  for (const event of events) {
    if (!visits.has(event.run_id)) visits.set(event.run_id, []);
    visits.get(event.run_id)!.push(event);
  }

  const result = [];
  for (const notice of candidates) {
    const row = active.get(notice.transferId);
    if (!row || notice.runId !== row.run_id ||
        (notice.visitKey !== undefined && notice.visitKey !== row.visit_key)) continue;
    const run = byRun.get(row.run_id);
    if (!run) continue;
    const graph = graphs.get(run.version_id);
    if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.steps)) continue;
    const node = graph.nodes.find(n => n?.id === run.current_node_id);
    if (!node || currentVisitKey(visits.get(run.id) ?? [], node.id) !== row.visit_key) continue;
    const step = node.stepId ? graph.steps.find(s => s?.id === node.stepId) : null;
    active.delete(row.id);
    result.push({ id: row.id, subject: notice.subject, runId: row.run_id,
      sopId: step?.sopId || "", sopVersion: step?.sopVersion || "" });
  }
  return result;
}

export async function acceptTransfer(
  db: ActusDb, entity: string,
  input: { transferId?: string; requestId?: string; sopAcknowledged?: boolean; sopId?:string; sopVersion?:string },
  actor: Actor, at = nowIso()
) {
  return inTransaction(db, async (tx) => {
    const rows = input.transferId
      ? (await tx.prepare("SELECT * FROM process_run_transfers WHERE id=? AND entity=?")
        .all(input.transferId, entity)) as Record<string, unknown>[]
      : (await tx.prepare("SELECT * FROM process_run_transfers WHERE entity=? AND request_id=?")
        .all(entity, input.requestId ?? "")) as Record<string, unknown>[];
    if (!rows.length) throw new Error("Transfer not found for this business.");
    const transfer = transferFromRow(rows[0]);
    if (transfer.status === "accepted") {
      if (transfer.acceptedById === actor.id) return { transfer, duplicate: true };
      throw new Error("This handoff was already accepted by someone else.");
    }
    if (transfer.status !== "pending-acceptance" && transfer.status !== "escalated") {
      throw new Error(`This handoff is ${transfer.status}, so it cannot be accepted.`);
    }
    await lockRun(tx, entity, transfer.runId);
    const detail = await getRun(tx, entity, transfer.runId);
    if (!detail) throw new Error("Run not found for this business.");
    if (detail.visitKey !== transfer.visitKey) {
      throw new Error("That visit has already moved on, so this handoff no longer applies.");
    }
    const assignments = await listRoleAssignments(tx, entity);
    let eligible: string[] = [];
    if (transfer.destinationUserId) eligible = [transfer.destinationUserId];
    if (transfer.destinationBusinessRoleId) {
      const occ = occupantsAt(assignments.map(toAssignmentRow), transfer.destinationBusinessRoleId, at);
      eligible = [...occ.primaryUserIds, ...occ.backupUserIds];
    }
    if (transfer.status === "escalated") {
      eligible = [...new Set([...eligible, ...(await backupRecipientIds(tx, entity, detail.currentStep, at))])];
    }
    if (!actor.id || !eligible.includes(actor.id)) {
      throw new Error("Only the named replacement, an occupant of the destination queue, or (after escalation) the backup can accept this handoff.");
    }
    // A08 revalidation at acceptance, not only at transfer: the
    // recipient may have left, lost this business, or become the
    // run's requester on an approval step since the handoff was
    // created. A pending handoff past its accept-by time belongs
    // to escalation first; an escalated one may still be accepted
    // by the backup it escalated to.
    if (transfer.status === "pending-acceptance" && transfer.acceptBy && at > transfer.acceptBy) {
      throw new Error("This handoff passed its accept-by time, so it escalates to the backup first. A manager can transfer it again if the same replacement should take it.");
    }
    const users = await listAllUsers(tx);
    const me = users.find((u) => u.id === actor.id);
    if (!me || me.status !== "Active" || !me.entities.includes(entity)) {
      throw new Error("Only an active user in this business can accept this handoff.");
    }
    if (isApprovalStep(detail.currentStep, detail.currentNode?.kind ?? "") &&
        String(detail.run.started_by_id ?? "") === actor.id) {
      throw new Error("Separation of duties: the person who started this run cannot approve it. Pick a different replacement.");
    }
    if (actor.id === transfer.fromUserId) {
      throw new Error("The person handing off cannot accept their own handoff back. A manager transfers it back instead, for example on return from leave.");
    }
    const step = detail.currentStep;
    if (step?.sopId && step.sopVersion) {
      const ack = await tx.prepare(
        "SELECT sop_version FROM process_sop_acks WHERE entity=? AND sop_id=? AND sop_version=? AND person=?"
      ).get(entity, step.sopId, step.sopVersion, actor.id) as { sop_version: string } | undefined;
      if (!ack && input.sopAcknowledged && input.sopVersion !== undefined &&
          (input.sopVersion !== step.sopVersion || input.sopId !== step.sopId)) {
        throw new Error("The SOP changed. Reload and review the current version.");
      }
      if (!ack && !input.sopAcknowledged) {
        throw new Error(`Acknowledge SOP ${step.sopId} version ${step.sopVersion} to accept this handoff.`);
      }
      if (!ack) {
        await tx.prepare(
          `INSERT INTO process_sop_acks (entity,sop_id,sop_version,person,person_id,person_name,acked_at) VALUES (?,?,?,?,?,?,?)
           ON CONFLICT (entity,sop_id,sop_version,person) DO UPDATE SET acked_at=EXCLUDED.acked_at,person_id=EXCLUDED.person_id,person_name=EXCLUDED.person_name`
        ).run(entity, step.sopId, step.sopVersion, actor.id, actor.id, actor.name, at);
      }
    }
    const resultingRevision = detail.revision + 1;
    await tx.prepare(
      "UPDATE process_run_transfers SET status=?,accepted_by_id=?,accepted_at=?,resulting_revision=? WHERE id=? AND entity=?"
    ).run("accepted", actor.id, at, resultingRevision, transfer.id, entity);
    // Same visit continues: no queued or started event is written,
    // so waiting and handling time keep counting from the original
    // events. A paused run stays paused.
    await tx.prepare(
      `INSERT INTO process_step_events (id,run_id,entity,node_id,step_id,event_type,actor,actor_id,queue,assigned_role,note,idempotency_key,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(newId("ev"), transfer.runId, entity, detail.currentNode?.id ?? "", step?.id ?? "",
      "transfer-accepted", actor.name, actor.id, "", "",
      "Accepted the handoff; the same visit continues.",
      "transfer-accepted:" + transfer.id, at);
    await tx.prepare(
      "UPDATE process_runs SET holder_user_id=?,holder_business_role_id=?,revision=? WHERE id=? AND entity=?"
    ).run(actor.id, "", resultingRevision, transfer.runId, entity);
    if (transfer.createdById && transfer.createdById !== actor.id) {
      await queueOutbox(tx, entity, transfer.createdById, "handoff-accepted",
        `Handoff accepted: ${step?.title ?? "step"}`,
        `${actor.name} accepted the handoff and continues the same visit.`,
        { transferId: transfer.id, runId: transfer.runId },
        `transfer-accepted:${transfer.id}:to:${transfer.createdById}`, at);
    }
    const row = (await tx.prepare("SELECT * FROM process_run_transfers WHERE id=? AND entity=?")
      .all(transfer.id, entity)) as Record<string, unknown>[];
    return { transfer: transferFromRow(row[0]), duplicate: false };
  });
}

/** Unclaimed handoffs past their accept-by time escalate to the
 *  backup: the step backup business role, the job's backup
 *  occupants, or the legacy backup queue, in that order. Managers
 *  are notified when there is no backup at all, which is a gap to
 *  fix, not a silent stall. */
export async function escalateDueHandoffs(db: ActusDb, at=nowIso()):
  Promise<{escalated:number;failed:number;error?:string}> {
  let entities:{entity:string}[];
  try {
    entities=await db.prepare("SELECT DISTINCT entity FROM process_run_transfers WHERE status='pending-acceptance' AND accept_by<>'' AND accept_by<?")
      .all<{entity:string}>(at);
  } catch (error) {
    // Initial-query failure is a failed job summary, never a
    // throw that blocks the tick's other jobs.
    return {escalated:0,failed:1,error:error instanceof Error?error.message:String(error)};
  }
  let escalated=0,failed=0;
  for(const {entity} of entities){
    try { escalated+=(await escalateUnclaimedTransfers(db,entity,at)).escalated.length; }
    catch { failed++; }
  }
  if(failed)console.warn("Handoff escalation needs attention",{failed});
  return {escalated,failed};
}

export async function escalateUnclaimedTransfers(db: ActusDb, entity: string, at = nowIso()) {
  const rows = (await db.prepare("SELECT * FROM process_run_transfers WHERE entity=?")
    .all(entity)) as Record<string, unknown>[];
  const due = rows.map(transferFromRow)
    .filter((t) => t.status === "pending-acceptance" && t.acceptBy && t.acceptBy < at);
  const escalated = [];
  for (const transfer of due) {
    const result = await inTransaction(db, async (tx) => {
      await lockRun(tx, entity, transfer.runId);
      const fresh = (await tx.prepare("SELECT * FROM process_run_transfers WHERE id=? AND entity=?")
        .all(transfer.id, entity)) as Record<string, unknown>[];
      if (!fresh.length || String(fresh[0].status) !== "pending-acceptance" ||
          !fresh[0].accept_by || String(fresh[0].accept_by)>=at) return null;
      const detail = await getRun(tx, entity, transfer.runId);
      if (!detail || detail.visitKey !== transfer.visitKey) return null;
      const backups = (await backupRecipientIds(tx, entity, detail.currentStep, at))
        .filter((id) => id !== transfer.fromUserId && id !== transfer.destinationUserId);
      const users = await listAllUsers(tx);
      const managers = users
        .filter((u) => u.status === "Active" && u.entities.includes(entity) &&
          (u.role === "Admin" || u.role === "Manager"))
        .map((u) => u.id);
      const recipients = backups.length ? backups : managers;
      const resultingRevision = detail.revision + 1;
      await tx.prepare(
        "UPDATE process_run_transfers SET status=?,escalated_at=?,resulting_revision=? WHERE id=? AND entity=?"
      ).run("escalated", at, resultingRevision, transfer.id, entity);
      await tx.prepare(
        `INSERT INTO process_step_events (id,run_id,entity,node_id,step_id,event_type,actor,actor_id,queue,assigned_role,note,idempotency_key,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(newId("ev"), transfer.runId, entity, detail.currentNode?.id ?? "",
        detail.currentStep?.id ?? "", "transfer-escalated", "Actus", "", "", "",
        backups.length
          ? "Handoff unclaimed past its accept-by time; escalated to the backup."
          : "Handoff unclaimed past its accept-by time and no backup is named; escalated to managers.",
        "transfer-escalated:" + transfer.id, at);
      await tx.prepare("UPDATE process_runs SET revision=? WHERE id=? AND entity=?")
        .run(resultingRevision, transfer.runId, entity);
      for (const recipientId of recipients) {
        await queueOutbox(tx, entity, recipientId, "handoff-escalated",
          `Unclaimed handoff: ${detail.currentStep?.title ?? "step"}`,
          backups.length
            ? "The named replacement did not accept in time. As backup, accept to continue the same visit."
            : "The named replacement did not accept in time and no backup is named. Assign a backup or transfer the visit again.",
          { transferId: transfer.id, runId: transfer.runId, gap: backups.length ? "" : "no-backup" },
          `transfer-escalated:${transfer.id}:to:${recipientId}`, at);
      }
      return { transferId: transfer.id, runId: transfer.runId, recipients, gap: backups.length ? "" : "no-backup" };
    });
    if (result) escalated.push(result);
  }
  return { escalated };
}

// --- Approval and task direct handoff ---

async function reassignSeedRow(
  db: ActusDb, entity: string,
  input: { rowId: string; toUserId: string; reason: string; requestId: string },
  actor: Actor, at: string,
  spec: { dbKey: string; personLabel: string; personFallback: number; kind: string; title: string }
) {
  const requestId = (input.requestId || "").trim();
  if (!requestId) throw new Error("A handoff needs a request id, reused only by a retry of the same handoff.");
  if (!(input.reason || "").trim()) throw new Error("Give the handoff a reason.");
  return inTransaction(db, async (tx) => {
    await advisoryLock(tx, "handoff:" + entity + ":" + requestId);
    const dedupe = `${spec.kind}:${requestId}`;
    const prior = (await tx.prepare("SELECT * FROM notification_outbox WHERE entity=? AND dedupe_key=?")
      .all(entity, dedupe)) as Record<string, unknown>[];
    if (prior.length) {
      const payload = JSON.parse(String(prior[0].payload_json || "{}")) as Record<string, unknown>;
      if (payload.rowId !== input.rowId || payload.toUserId !== input.toUserId) {
        throw new Error("That request id was already used for a different handoff.");
      }
      return { duplicate: true, rowId: input.rowId, toUserId: input.toUserId };
    }
    const users = await listAllUsers(tx);
    const dest = users.find((u) => u.id === input.toUserId);
    if (!dest || dest.status !== "Active" || !dest.entities.includes(entity)) {
      throw new Error("The replacement is not an active user in this business.");
    }
    const [entityIdx, personIdx] = await Promise.all([
      seedColumnIndex(tx, spec.dbKey, "Entity", 6),
      seedColumnIndex(tx, spec.dbKey, spec.personLabel, spec.personFallback),
    ]);
    const rows = await readSeedRows(tx, spec.dbKey);
    const row = rows.find((r) => r.id === input.rowId);
    if (!row || String(row.cells[entityIdx] ?? "Entity 1") !== entity) {
      throw new Error("That record does not exist in this business.");
    }
    const currentPerson = String(row.cells[personIdx] ?? "");
    const direct = actor.name === currentPerson;
    if (!isManager(actor) && !direct) {
      throw new Error("Only an Admin or Manager, or the person currently holding it, can hand this over.");
    }
    if (dest.name === currentPerson) throw new Error("That person already holds it. Pick someone else.");
    const cells = [...row.cells];
    cells[personIdx] = dest.name;
    await tx.prepare("UPDATE seed_rows SET cells=? WHERE db_key=? AND id=?")
      .run(JSON.stringify(cells), spec.dbKey, input.rowId);
    await queueOutbox(tx, entity, dest.id, spec.kind, spec.title,
      `${input.reason.trim()} Handed over from ${currentPerson || "unassigned"}.`,
      { rowId: input.rowId, toUserId: input.toUserId, from: currentPerson },
      dedupe, at);
    await auditEvent(tx, entity, "", "", spec.kind, actor,
      { rowId: input.rowId, from: currentPerson, toUserId: dest.id, reason: input.reason }, at);
    return { duplicate: false, rowId: input.rowId, from: currentPerson, toUserId: dest.id, toName: dest.name };
  });
}
export async function reassignApproval(
  db: ActusDb, entity: string,
  input: { approvalId: string; toUserId: string; reason: string; requestId: string },
  actor: Actor, at = nowIso()
) {
  const pending = await pendingApprovals(db, entity);
  if (!pending.some((a) => a.id === input.approvalId)) {
    throw new Error("That approval is not pending in this business, so it cannot be handed over.");
  }
  return reassignSeedRow(db, entity,
    { rowId: input.approvalId, toUserId: input.toUserId, reason: input.reason, requestId: input.requestId },
    actor, at,
    { dbKey: "workflows:approval-workflows", personLabel: "Approver", personFallback: 3, kind: "approval-handoff", title: "Approval handed to you" });
}
export async function reassignTask(
  db: ActusDb, entity: string,
  input: { taskId: string; toUserId: string; reason: string; requestId: string },
  actor: Actor, at = nowIso()
) {
  return reassignSeedRow(db, entity,
    { rowId: input.taskId, toUserId: input.toUserId, reason: input.reason, requestId: input.requestId },
    actor, at,
    { dbKey: "projects:tasks", personLabel: "Assigned to", personFallback: 5, kind: "task-handoff", title: "Task handed to you" });
}


/** Apply a departure: transfer open runs to backup/selected person,
 * reassign tasks/approvals, end role assignments (promoting backups),
 * mark matching employee Departed, report leftovers. Manager only. */
export async function applyDeparture(
  db: ActusDb, entity: string,
  input: { userId: string; destinationUserId?: string; reason?: string; requestId?: string },
  actor: Actor, at = nowIso()
) {
  requireManager(actor, "apply a departure");
  const preview = await departurePreview(db, entity, input.userId, at);
  const reason = (input.reason || "Departure handoff").trim();
  const baseRequest = (input.requestId || `departure-${input.userId}-${at}`).trim();
  const fallback = input.destinationUserId || preview.capacity.candidates[0]?.userId || "";
  const result = {
    person: preview.person, transferredRuns: 0, reassignedTasks: 0,
    reassignedApprovals: 0, endedAssignments: 0, promotedBackups: 0,
    employeeMarkedDeparted: false, unassigned: [] as string[],
  };
  const runs = [...preview.queued, ...preview.started, ...preview.paused, ...preview.waitingDecision];
  for (const run of runs) {
    const dest = run.eligible.find((e) => e.isBackup)?.userId || fallback;
    if (!dest) { result.unassigned.push(`Run "${run.stepTitle}" has no eligible replacement.`); continue; }
    try {
      await transferRunVisit(db, entity, {
        runId: run.runId, visitKey: run.visitKey, expectedRevision: run.revision,
        destinationUserId: dest, fromUserId: input.userId, reason,
        requestId: `${baseRequest}-run-${run.runId}-${run.visitKey}`,
      }, actor, at);
      result.transferredRuns += 1;
    } catch (err) {
      result.unassigned.push(`Run "${run.stepTitle}": ${err instanceof Error ? err.message : "transfer failed"}`);
    }
  }
  for (const task of preview.tasks as { id: string; title?: string }[]) {
    if (!fallback) { result.unassigned.push(`Task "${task.title || task.id}" has no replacement.`); continue; }
    try {
      const out = await reassignTask(db, entity, { taskId: task.id, toUserId: fallback, reason, requestId: `${baseRequest}-task-${task.id}` }, actor, at);
      // Keep the visible Assignee custom column in step with Assigned to.
      try {
        await db.prepare("INSERT INTO custom_values (db_key,col_id,row_id,value) VALUES ('projects:tasks','assignee',?,?) ON CONFLICT(db_key,col_id,row_id) DO UPDATE SET value=excluded.value")
          .run(task.id, JSON.stringify(out.toName));
      } catch { /* custom column may not exist on older installs */ }
      result.reassignedTasks += 1;
    } catch (err) { result.unassigned.push(`Task "${task.title || task.id}": ${err instanceof Error ? err.message : "reassign failed"}`); }
  }
  for (const approval of preview.approvals as { id: string; title?: string }[]) {
    if (!fallback) { result.unassigned.push(`Approval "${approval.title || approval.id}" has no replacement.`); continue; }
    try {
      await reassignApproval(db, entity, { approvalId: approval.id, toUserId: fallback, reason, requestId: `${baseRequest}-approval-${approval.id}` }, actor, at);
      result.reassignedApprovals += 1;
    } catch (err) { result.unassigned.push(`Approval "${approval.title || approval.id}": ${err instanceof Error ? err.message : "reassign failed"}`); }
  }
  // Cancel future assignments so a departed person cannot become
  // owner again when a scheduled assignment starts.
  const futureAssignments = (await listRoleAssignments(db, entity))
    .filter((a) => a.userId === input.userId && a.effectiveFrom > at);
  for (const future of futureAssignments) {
    await db.prepare("DELETE FROM role_assignments WHERE id=? AND entity=?").run(future.id, entity);
    await auditEvent(db, entity, future.businessRoleId, future.id, "assignment-ended", actor,
      { effectiveTo: at, reason: "Future assignment cancelled on departure", wasEffectiveFrom: future.effectiveFrom }, at);
    result.endedAssignments += 1;
  }
  for (const role of preview.roles) {
    const assignment = role.assignment;
    await endAssignment(db, entity, assignment.id, { effectiveTo: at, reason }, actor, at);
    result.endedAssignments += 1;
    if (assignment.kind === "primary" && role.backups.length) {
      const eligibleIds = new Set((await listProcessUsers(db, entity)).map((u) => u.id));
      const backup = role.backups.find((b) => eligibleIds.has(b.userId));
      if (!backup) {
        result.unassigned.push(`"${role.roleName}" is vacant after departure; named backups are not active in this business.`);
      } else {
      const assignments = await listRoleAssignments(db, entity);
      const backupAssignment = assignments.find((a) => a.businessRoleId === assignment.businessRoleId && a.userId === backup.userId && a.kind === "backup" && assignmentActiveAt(a, at));
      if (backupAssignment) {
        const nextPrimary = assignments
          .filter((a) => a.businessRoleId === assignment.businessRoleId && a.kind === "primary" && a.effectiveFrom > at && a.userId !== input.userId)
          .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0];
        const promotionEnd = nextPrimary?.effectiveFrom ?? "";
        for (const futureBackup of assignments.filter((a) =>
          a.businessRoleId === assignment.businessRoleId && a.userId === backup.userId &&
          a.kind === "backup" && a.effectiveFrom > at &&
          (!promotionEnd || a.effectiveFrom < promotionEnd))) {
          if (promotionEnd && (!futureBackup.effectiveTo || futureBackup.effectiveTo > promotionEnd)) {
            await db.prepare("UPDATE role_assignments SET effective_from=?,revision=? WHERE id=? AND entity=?")
              .run(promotionEnd, futureBackup.revision + 1, futureBackup.id, entity);
          } else {
            await db.prepare("DELETE FROM role_assignments WHERE id=? AND entity=?").run(futureBackup.id, entity);
          }
          await auditEvent(db, entity, futureBackup.businessRoleId, futureBackup.id, "assignment-ended", actor,
            { effectiveTo: at, reason: "Future backup reconciled with promotion", wasEffectiveFrom: futureBackup.effectiveFrom }, at);
        }
        {
          await endAssignment(db, entity, backupAssignment.id, { effectiveTo: at, reason: "Promoted on departure" }, actor, at);
          await assignRole(db, entity, {
            businessRoleId: assignment.businessRoleId, userId: backup.userId, kind: "primary",
            effectiveFrom: at, effectiveTo: nextPrimary?.effectiveFrom,
            allocationPercent: backupAssignment.allocationPercent, reason: "Promoted on departure",
          }, actor, at);
          result.promotedBackups += 1;
          if (promotionEnd && (!backupAssignment.effectiveTo || backupAssignment.effectiveTo > promotionEnd)) {
            const refreshed = await listRoleAssignments(db, entity);
            const alreadyRestored = refreshed.some((a) =>
              a.businessRoleId === assignment.businessRoleId && a.userId === backup.userId &&
              a.kind === "backup" && a.effectiveFrom <= promotionEnd &&
              (!a.effectiveTo || a.effectiveTo > promotionEnd));
            if (!alreadyRestored) {
              await assignRole(db, entity, {
                businessRoleId: assignment.businessRoleId, userId: backup.userId, kind: "backup",
                effectiveFrom: promotionEnd, effectiveTo: backupAssignment.effectiveTo || undefined,
                allocationPercent: backupAssignment.allocationPercent, reason: "Backup restored after interim promotion",
              }, actor, at);
            }
          }
        }
      }
      }
    } else if (assignment.kind === "primary") {
      result.unassigned.push(`"${role.roleName}" is vacant after departure; no backup was named.`);
    }
  }
  // Mark matching employee record Departed (same business, same name).
  try {
    const employees = await readSeedRows(db, "hr:employees");
    const statusIdx = await seedColumnIndex(db, "hr:employees", "Status", 4);
    const entityIdx = await seedColumnIndex(db, "hr:employees", "Entity", 15);
    for (const emp of employees) {
      if (String(emp.cells[1] ?? "") !== preview.person.name) continue;
      if (String(emp.cells[entityIdx] ?? "Entity 1") !== entity) continue;
      const cells = [...emp.cells]; cells[statusIdx] = "Departed";
      await db.prepare("UPDATE seed_rows SET cells=? WHERE db_key='hr:employees' AND id=?").run(JSON.stringify(cells), emp.id);
      result.employeeMarkedDeparted = true;
    }
  } catch { /* employee table optional */ }
  return result;
}
