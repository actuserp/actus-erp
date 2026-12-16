// Typed widget actions (review G2 and G3, Dec 16, 2026).
//
// G2 records:create: a form block that declares targetDb
// "crm:deals" and the records:create permission creates exactly
// one real deal through this typed action. The server validates
// the declared block, the fields, the business, and the caller's
// role; the client-supplied idempotency key is ledgered in
// widget_record_creates so a retry (double click, network retry,
// refresh and resubmit of the same form instance) returns the
// same durable record id instead of a duplicate. Rejected writes
// throw before anything is inserted, so the form keeps its input.
//
// G3 approval queue: the generic approval-queue block lists
// eligible sales orders for the business, staff request approval
// (choosing the published process to start), only a Manager or
// Admin decides, approval starts that process exactly once
// (startRun idempotency key = the approval id), and rejection
// returns the order to the eligible list with its reason.
// Approval rows key on entity + slug + scope + owner, the same
// keying as widget_data, so reinstalling a prior widget version
// preserves data and history.

import { randomBytes } from "node:crypto";
import type { ActusDb } from "./db";
import { logAuditEvent } from "./audit";
import { insertMeta, localToday } from "./crm-server";
import { startRun } from "./process-execution";
import type { WidgetInstall, WidgetManifest } from "./widgets";

const newId = (p: string) => p + "-" + randomBytes(8).toString("hex");
const nowIso = () => new Date().toISOString();

/** Roles that may create CRM records through a widget form. */
export const WIDGET_CREATE_ROLES = ["Admin", "Finance", "Manager", "Field lead", "Staff", "Showroom"] as const;
/** Roles that may request an approval. Viewer and Contractor read. */
export const APPROVAL_REQUEST_ROLES = ["Admin", "Finance", "Manager", "Field lead", "Staff", "Showroom"] as const;
/** Only a manager decides; Admin is the manager's stand-in. */
export const APPROVAL_DECIDE_ROLES = ["Admin", "Manager"] as const;

export const DEAL_STAGES = ["New lead", "Contacted", "Qualified", "Proposal", "Negotiation", "Won", "Lost"] as const;

async function tablesExist(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM widget_approvals LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

function requireTables(ok: boolean): void {
  if (!ok) throw new Error("Widget actions are not migrated yet. Run the doctor, then try again.");
}

/* ---------------- G2: records:create ---------------- */

export type WidgetRecordCreateResult = {
  recordId: string;
  dbKey: string;
  created: boolean;
};

/** Validate and clean deal fields from a widget form submission. */
export function cleanDealFields(values: Record<string, unknown>): Record<string, unknown> {
  const text = (k: string, max = 200) => String(values[k] ?? "").trim().slice(0, max);
  const name = text("name") || text("title");
  if (!name) throw new Error("Enter a title for the deal.");
  const stageRaw = text("stage", 60);
  const stage = DEAL_STAGES.find((s) => s.toLowerCase() === stageRaw.toLowerCase()) || "New lead";
  if (stageRaw && !DEAL_STAGES.some((s) => s.toLowerCase() === stageRaw.toLowerCase())) {
    throw new Error(`Stage must be one of: ${DEAL_STAGES.join(", ")}.`);
  }
  let value = 0;
  if (values.value !== undefined && String(values.value).trim() !== "") {
    value = Number(values.value);
    if (!Number.isFinite(value) || value < 0) throw new Error("Value must be a number of 0 or more.");
  }
  const next = text("next", 20) || text("due", 20);
  if (next && !/^\d{4}-\d{2}-\d{2}$/.test(next)) throw new Error("Next step date must look like 2026-12-20.");
  return {
    name,
    company: text("company"),
    contact: text("contact"),
    stage,
    value,
    next: next || localToday(),
    note: text("note", 1000),
  };
}

export async function createWidgetRecord(
  db: ActusDb,
  input: {
    entity: string;
    install: WidgetInstall;
    manifest: WidgetManifest;
    actor: string;
    role: string;
    values: Record<string, unknown>;
    idempotencyKey: string;
  }
): Promise<WidgetRecordCreateResult> {
  requireTables(await tablesExist(db));
  if (!input.manifest.permissions.includes("records:create")) {
    throw new Error("This widget did not declare records:create.");
  }
  const block = input.manifest.blocks.find((b) => b.type === "form" && b.targetDb);
  if (!block || block.targetDb !== "crm:deals") {
    throw new Error("This widget does not declare a supported record target. Supported: crm:deals.");
  }
  if (!(WIDGET_CREATE_ROLES as readonly string[]).includes(input.role)) {
    throw new Error("Your role cannot create deals. Ask a manager to create it, or save it to the widget list.");
  }
  const key = String(input.idempotencyKey || "").trim().slice(0, 160);
  if (!key) throw new Error("This form is missing its save key. Reload the widget and try again.");
  // Only declared form fields may be written.
  const declared = new Set((block.fields || []).map((f) => f.key));
  const values: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input.values || {})) {
    if (declared.size && !declared.has(k)) continue;
    values[k] = v;
  }
  const fields = cleanDealFields(values);

  const existing = (await db
    .prepare("SELECT record_id, db_key FROM widget_record_creates WHERE entity = ? AND install_id = ? AND idempotency_key = ?")
    .get(input.entity, input.install.id, key)) as { record_id: string; db_key: string } | undefined;
  if (existing) return { recordId: existing.record_id, dbKey: existing.db_key, created: false };

  const recordId = newId("deal");
  const record: Record<string, unknown> = {
    id: recordId,
    ...fields,
    entity: input.entity,
    owner: 0,
  };
  const created = await db.withTransaction(async (tx) => {
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))")
      .get(`widget-create:${input.entity}:${input.install.id}:${key}`);
    const prior = (await tx
      .prepare("SELECT record_id, db_key FROM widget_record_creates WHERE entity = ? AND install_id = ? AND idempotency_key = ?")
      .get(input.entity, input.install.id, key)) as { record_id: string; db_key: string } | undefined;
    if (prior) return { recordId: prior.record_id, dbKey: prior.db_key, created: false };
    await tx.prepare("UPDATE crm_records SET position = position + 1 WHERE db = 'deals'").run();
    await tx.prepare("INSERT INTO crm_records (db, id, data, position) VALUES ('deals', ?, ?, 0)")
      .run(recordId, JSON.stringify(record));
    await insertMeta(tx, "crm:deals", recordId, String(fields.next || localToday()), input.actor);
    await tx.prepare(
      "INSERT INTO widget_record_creates (entity, install_id, idempotency_key, db_key, record_id, created_by, created_at) VALUES (?, ?, ?, 'crm:deals', ?, ?, ?)"
    ).run(input.entity, input.install.id, key, recordId, input.actor, nowIso());
    return { recordId, dbKey: "crm:deals", created: true };
  });
  if (created.created) {
    try {
      await logAuditEvent(db, {
        dbKey: "crm:deals", dbLabel: "Deals", rowId: recordId,
        title: "Deal created from widget",
        detail: `Created deal "${String(fields.name)}" from the "${input.manifest.name}" widget in ${input.entity}.`,
        actor: input.actor, entity: input.entity, before: "", after: String(fields.name),
      });
    } catch { /* audit best-effort */ }
  }
  return created;
}

/* ---------------- G3: approval queue ---------------- */

export type ApprovalOrder = {
  id: string;
  title: string;
  status: string;
  total: number | null;
  due: string;
  eligible: boolean;
  approval: {
    id: string;
    status: string;
    requestedBy: string;
    requestedAt: string;
    decidedBy: string;
    decidedAt: string;
    reason: string;
    runId: string;
    processMapId: string;
  } | null;
};

export type ApprovalProcess = { mapId: string; title: string; versionId: string; versionNo: number };

type ApprovalRow = {
  id: string; order_id: string; order_title: string; status: string;
  process_map_id: string; process_version_id: string; run_id: string;
  requested_by: string; requested_at: string; decided_by: string;
  decided_at: string; reason: string;
};

const APPROVAL_COLS =
  "id, order_id, order_title, status, process_map_id, process_version_id, run_id, " +
  "requested_by, requested_at, decided_by, decided_at, reason";

function approvalScope(install: WidgetInstall): { scope: string; ownerEmail: string } {
  return { scope: install.scope, ownerEmail: install.scope === "user" ? install.ownerEmail : "" };
}

function approvalBlock(manifest: WidgetManifest) {
  const block = manifest.blocks.find((b) => b.type === "approval-queue");
  if (!block) throw new Error("This widget does not declare an approval queue.");
  if (!manifest.permissions.includes("approvals:request")) {
    throw new Error("This widget did not declare approvals:request.");
  }
  return block;
}

/** Published processes a request may start, newest version each. */
export async function listApprovalProcesses(db: ActusDb, entity: string): Promise<ApprovalProcess[]> {
  let rows: Record<string, unknown>[];
  try {
    rows = (await db.prepare(
      "SELECT v.id AS version_id, v.map_id, v.version_no, v.published_at, m.title " +
        "FROM process_versions v LEFT JOIN process_maps m ON m.id = v.map_id " +
        "WHERE v.entity = ? ORDER BY v.published_at DESC"
    ).all(entity)) as Record<string, unknown>[];
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const out: ApprovalProcess[] = [];
  for (const r of rows) {
    const mapId = String(r.map_id || "");
    if (!mapId || seen.has(mapId)) continue;
    seen.add(mapId);
    out.push({
      mapId,
      title: String(r.title || mapId),
      versionId: String(r.version_id || ""),
      versionNo: Number(r.version_no) || 0,
    });
  }
  return out;
}

/** Eligible orders for this business, with their approval state. */
export async function listApprovalOrders(
  db: ActusDb,
  input: { entity: string; install: WidgetInstall; manifest: WidgetManifest }
): Promise<{ orders: ApprovalOrder[]; processes: ApprovalProcess[] }> {
  requireTables(await tablesExist(db));
  const block = approvalBlock(input.manifest);
  const eligible = (block.eligibleStatuses && block.eligibleStatuses.length
    ? block.eligibleStatuses
    : ["Confirmed", "In production", "Awaiting parts"]).map((s) => s.toLowerCase());
  const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = 'sales:sales-orders'").get()) as
    | { cols: string } | undefined;
  const cols = (dbRow ? (JSON.parse(dbRow.cols) as [string, string?][]) : []) as [string, string?][];
  const idx = (label: string) => cols.findIndex((c) => c[0].toLowerCase() === label.toLowerCase());
  const titleI = Math.max(0, idx("Order"));
  const statusI = idx("Status");
  const totalI = idx("Total");
  const dueI = idx("Delivery due");
  const entityI = idx("Entity");
  const rows = (await db
    .prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'sales:sales-orders' ORDER BY position ASC")
    .all()) as { id: string; cells: string }[];
  const { scope, ownerEmail } = approvalScope(input.install);
  const approvals = (await db
    .prepare(
      `SELECT ${APPROVAL_COLS} FROM widget_approvals ` +
        "WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ? ORDER BY requested_at DESC"
    )
    .all(input.entity, input.install.slug, scope, ownerEmail)) as unknown as ApprovalRow[];
  const latest = new Map<string, ApprovalRow>();
  for (const a of approvals) if (!latest.has(a.order_id)) latest.set(a.order_id, a);

  const orders: ApprovalOrder[] = [];
  for (const r of rows) {
    let cells: unknown[];
    try {
      cells = JSON.parse(r.cells) as unknown[];
    } catch {
      continue;
    }
    const cell = (i: number) => (i >= 0 ? cells[i + 1] : undefined);
    const rowEntity = String(cell(entityI) ?? "").trim();
    if (rowEntity && rowEntity !== input.entity) continue;
    const status = String(cell(statusI) ?? "").trim();
    const a = latest.get(r.id);
    const isEligible = eligible.includes(status.toLowerCase()) && (!a || a.status === "rejected");
    orders.push({
      id: r.id,
      title: String(cell(titleI) ?? r.id),
      status,
      total: totalI >= 0 && cell(totalI) !== "" && cell(totalI) != null ? Number(cell(totalI)) : null,
      due: String(cell(dueI) ?? ""),
      eligible: isEligible,
      approval: a
        ? {
            id: a.id, status: a.status, requestedBy: a.requested_by, requestedAt: a.requested_at,
            decidedBy: a.decided_by, decidedAt: a.decided_at, reason: a.reason,
            runId: a.run_id, processMapId: a.process_map_id,
          }
        : null,
    });
  }
  return { orders, processes: await listApprovalProcesses(db, input.entity) };
}

/** Staff request approval for one eligible order. Idempotent by key. */
export async function requestWidgetApproval(
  db: ActusDb,
  input: {
    entity: string; install: WidgetInstall; manifest: WidgetManifest;
    actor: string; role: string; orderId: string;
    processMapId?: string; idempotencyKey: string;
  }
): Promise<{ approvalId: string; status: string; created: boolean }> {
  requireTables(await tablesExist(db));
  const block = approvalBlock(input.manifest);
  if (!(APPROVAL_REQUEST_ROLES as readonly string[]).includes(input.role)) {
    throw new Error("Your role cannot request approval. Ask a teammate to request it.");
  }
  const key = String(input.idempotencyKey || "").trim().slice(0, 160);
  if (!key) throw new Error("This request is missing its save key. Reload the widget and try again.");
  const { scope, ownerEmail } = approvalScope(input.install);
  const prior = (await db
    .prepare(
      "SELECT id, status FROM widget_approvals WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ? AND request_key = ?"
    )
    .get(input.entity, input.install.slug, scope, ownerEmail, key)) as { id: string; status: string } | undefined;
  if (prior) return { approvalId: prior.id, status: prior.status, created: false };

  const { orders, processes } = await listApprovalOrders(db, input);
  const order = orders.find((o) => o.id === input.orderId);
  if (!order) throw new Error("That order is not in this business.");
  if (!order.eligible) {
    throw new Error(
      order.approval?.status === "pending"
        ? "Approval is already requested for this order."
        : order.approval?.status === "approved"
          ? "This order is already approved."
          : `Orders in "${order.status}" cannot request dispatch approval.`
    );
  }
  const wantedMap = String(input.processMapId || block.processMapId || "").trim();
  const process = wantedMap ? processes.find((p) => p.mapId === wantedMap) : processes[0];
  if (wantedMap && !process) {
    throw new Error("That process has no published version in this business. Publish it, then request approval.");
  }
  const id = newId("approval");
  await db.withTransaction(async (tx) => {
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))")
      .get(`widget-approval:${input.entity}:${input.install.slug}:${scope}:${ownerEmail}:${input.orderId}`);
    const pending = (await tx
      .prepare(
        "SELECT id FROM widget_approvals WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ? AND order_id = ? AND status = 'pending'"
      )
      .get(input.entity, input.install.slug, scope, ownerEmail, input.orderId)) as { id: string } | undefined;
    if (pending) throw new Error("Approval is already requested for this order.");
    await tx.prepare(
      "INSERT INTO widget_approvals (id, entity, slug, scope, owner_email, order_id, order_title, status, " +
        "process_map_id, process_version_id, requested_by, requested_at, request_key) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)"
    ).run(id, input.entity, input.install.slug, scope, ownerEmail, order.id, order.title,
      process?.mapId || "", process?.versionId || "", input.actor, nowIso(), key);
  });
  try {
    await logAuditEvent(db, {
      dbKey: "sales:sales-orders", dbLabel: "Sales orders", rowId: order.id,
      title: "Dispatch approval requested",
      detail: `${input.actor} requested dispatch approval for order ${order.title} in ${input.entity} through "${input.manifest.name}".`,
      actor: input.actor, entity: input.entity, before: "", after: "pending",
    });
  } catch { /* audit best-effort */ }
  return { approvalId: id, status: "pending", created: true };
}

/**
 * Manager decision. Approval starts the selected published
 * process exactly once; rejection requires a reason and returns
 * the order to the eligible list. A second decision on the same
 * request returns the recorded outcome without starting again.
 */
export async function decideWidgetApproval(
  db: ActusDb,
  input: {
    entity: string; install: WidgetInstall; manifest: WidgetManifest;
    actor: string; role: string; approvalId: string;
    approve: boolean; reason?: string;
  }
): Promise<{ approvalId: string; status: string; runId: string; decided: boolean }> {
  requireTables(await tablesExist(db));
  approvalBlock(input.manifest);
  if (!input.manifest.permissions.includes("approvals:decide")) {
    throw new Error("This widget did not declare approvals:decide.");
  }
  if (!(APPROVAL_DECIDE_ROLES as readonly string[]).includes(input.role)) {
    throw new Error("Only a manager can decide dispatch approvals.");
  }
  const reason = String(input.reason || "").trim().slice(0, 1000);
  if (!input.approve && !reason) throw new Error("Give a reason so the order can be fixed and resubmitted.");
  const { scope, ownerEmail } = approvalScope(input.install);

  const result = await db.withTransaction(async (tx) => {
    const row = (await tx
      .prepare(
        `SELECT ${APPROVAL_COLS} FROM widget_approvals ` +
          "WHERE id = ? AND entity = ? AND slug = ? AND scope = ? AND owner_email = ? FOR UPDATE"
      )
      .get(input.approvalId, input.entity, input.install.slug, scope, ownerEmail)) as unknown as ApprovalRow | undefined;
    if (!row) throw new Error("That approval request is not in this queue.");
    if (row.status !== "pending") {
      return { approvalId: row.id, status: row.status, runId: row.run_id || "", decided: false };
    }
    if (!input.approve) {
      const changed = await tx.prepare(
        "UPDATE widget_approvals SET status = 'rejected', decided_by = ?, decided_at = ?, reason = ? WHERE id = ? AND status = 'pending'"
      ).run(input.actor, nowIso(), reason, row.id);
      if (changed.changes !== 1) throw new Error("That request was just decided by someone else. Reload the queue.");
      return { approvalId: row.id, status: "rejected", runId: "", decided: true };
    }
    // Resolve the process at decision time: the pinned version if
    // it still exists, else the newest published version of the
    // selected map. No published process, no approval, and the
    // request stays pending with its input intact.
    let versionId = row.process_version_id || "";
    if (versionId) {
      const v = (await tx.prepare("SELECT id FROM process_versions WHERE id = ? AND entity = ?")
        .get(versionId, input.entity)) as { id: string } | undefined;
      if (!v) versionId = "";
    }
    if (!versionId && row.process_map_id) {
      const v = (await tx.prepare(
        "SELECT id FROM process_versions WHERE entity = ? AND map_id = ? ORDER BY published_at DESC LIMIT 1"
      ).get(input.entity, row.process_map_id)) as { id: string } | undefined;
      versionId = v?.id || "";
    }
    if (!versionId) {
      throw new Error("No published process is selected for this request. Publish the process, then approve.");
    }
    const started = await startRun(tx, input.entity, {
      versionId,
      linkedDbKey: "sales:sales-orders",
      linkedRecordId: row.order_id,
      linkedTitle: row.order_title,
      idempotencyKey: `widget-approval:${row.id}`,
    }, input.actor);
    const runId = String((started.run as Record<string, unknown>).id || "");
    const changed = await tx.prepare(
      "UPDATE widget_approvals SET status = 'approved', decided_by = ?, decided_at = ?, reason = ?, run_id = ?, process_version_id = ? WHERE id = ? AND status = 'pending'"
    ).run(input.actor, nowIso(), reason, runId, versionId, row.id);
    if (changed.changes !== 1) throw new Error("That request was just decided by someone else. Reload the queue.");
    return { approvalId: row.id, status: "approved", runId, decided: true };
  });
  if (result.decided) {
    try {
      await logAuditEvent(db, {
        dbKey: "sales:sales-orders", dbLabel: "Sales orders", rowId: input.approvalId,
        title: result.status === "approved" ? "Dispatch approved" : "Dispatch rejected",
        detail: result.status === "approved"
          ? `${input.actor} approved dispatch in ${input.entity}; process run ${result.runId} started.`
          : `${input.actor} rejected dispatch in ${input.entity}: ${reason}`,
        actor: input.actor, entity: input.entity, before: "pending", after: result.status,
      });
    } catch { /* audit best-effort */ }
  }
  return result;
}

/* ---------------- G3: private drafts ---------------- */

export async function saveWidgetDraft(
  db: ActusDb,
  input: { entity: string; userKey: string; manifest: unknown }
): Promise<void> {
  requireTables(await tablesExist(db));
  const encoded = JSON.stringify(input.manifest ?? {});
  if (encoded.length > 100_000) throw new Error("Draft is too large (100 KB).");
  await db.prepare(
    "INSERT INTO widget_drafts (entity, user_key, manifest_json, updated_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT (entity, user_key) DO UPDATE SET manifest_json = EXCLUDED.manifest_json, updated_at = EXCLUDED.updated_at"
  ).run(input.entity, input.userKey, encoded, nowIso());
}

export async function loadWidgetDraft(
  db: ActusDb,
  input: { entity: string; userKey: string }
): Promise<unknown | null> {
  if (!(await tablesExist(db))) return null;
  try {
    const row = (await db
      .prepare("SELECT manifest_json FROM widget_drafts WHERE entity = ? AND user_key = ?")
      .get(input.entity, input.userKey)) as { manifest_json: string } | undefined;
    return row ? (JSON.parse(row.manifest_json) as unknown) : null;
  } catch {
    return null;
  }
}
