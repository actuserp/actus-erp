import { previewWidgetSource } from "./widget-contract";
import { seedRowWriteDenial } from "./write-guards";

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

import { createHash, randomBytes } from "node:crypto";
import type { ActusDb } from "./db";
import { logAuditEvent } from "./audit";
import { insertMeta, localToday } from "./crm-server";
import { startRun } from "./process-execution";
import type { WidgetInstall, WidgetManifest } from "./widgets";
import {
  computeRetainerExceptions,
  invoicesOverThreshold,
  INVOICE_REVIEW_THRESHOLD_CENTS,
  type RetainerAgreement,
  type RetainerException,
  type RetainerTimeEntry,
  type SupplierInvoice,
} from "./widget-apps";

export { computeRetainerExceptions, invoicesOverThreshold };
export type { RetainerException, SupplierInvoice };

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
  customer: string;
  staffing: string;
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

export function widgetAppKind(manifest: WidgetManifest): string {
  const block = manifest.blocks.find((b) => b.appKind);
  if (block?.appKind) return block.appKind;
  return manifest.blocks.some((b) => b.type === "approval-queue") ? "dispatch-approval" : "";
}

function approvalBlock(manifest: WidgetManifest) {
  const block = manifest.blocks.find((b) => b.type === "approval-queue" || b.type === "record-queue");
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
  const customerI = idx("Company") >= 0 ? idx("Company") : idx("Customer");
  const staffingI = idx("Staffing") >= 0 ? idx("Staffing") : idx("Department");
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
      customer: String(cell(customerI) ?? ""),
      staffing: String(cell(staffingI) ?? ""),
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

  if (widgetAppKind(input.manifest) === "invoice-review") {
    const listed = await listInvoiceReview(db, input);
    if (listed.bindingRequired) throw new Error(listed.bindingRequired);
    const invoice = listed.invoices.find((i) => i.id === input.orderId);
    if (!invoice) throw new Error("That invoice is not over the review threshold in this business, or is not in the bound supplier invoice source.");
    const id = newId("approval");
    await db.withTransaction(async (tx) => {
      await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))")
        .get(`widget-approval:${input.entity}:${input.install.slug}:${scope}:${ownerEmail}:${input.orderId}`);
      const pending = (await tx.prepare(
        "SELECT id FROM widget_approvals WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ? AND order_id = ? AND status = 'pending'"
      ).get(input.entity, input.install.slug, scope, ownerEmail, input.orderId)) as { id: string } | undefined;
      if (pending) throw new Error("Review is already requested for this invoice.");
      await tx.prepare(
        "INSERT INTO widget_approvals (id, entity, slug, scope, owner_email, order_id, order_title, status, process_map_id, process_version_id, requested_by, requested_at, request_key) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', '', '', ?, ?, ?)"
      ).run(id, input.entity, input.install.slug, scope, ownerEmail, invoice.id, invoice.title, input.actor, nowIso(), key);
    });
    return { approvalId: id, status: "pending", created: true };
  }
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
    /** Business roles (Dispatcher, Operations Lead, Accounting Reviewer). */
    actorRoles?: string[];
  }
): Promise<{ approvalId: string; status: string; runId: string; decided: boolean }> {
  requireTables(await tablesExist(db));
  approvalBlock(input.manifest);
  if (!input.manifest.permissions.includes("approvals:decide")) {
    throw new Error("This widget did not declare approvals:decide.");
  }
  const appKind = widgetAppKind(input.manifest);
  const roles = new Set([input.role, ...(input.actorRoles ?? [])]);
  const decideRoles = appKind === "invoice-review"
    ? ["Accounting Reviewer", "Finance", "Admin", "Manager"]
    : ["Dispatcher", "Operations Lead", "Admin", "Manager"];
  if (!decideRoles.some((r) => roles.has(r))) {
    throw new Error(appKind === "invoice-review"
      ? "Only the assigned Accounting Reviewer can decide invoice reviews."
      : "Only a Dispatcher or Operations Lead can decide dispatch approvals.");
  }
  const hasOutbox = await db.prepare("SELECT 1 FROM notification_outbox LIMIT 1").all()
    .then(() => true).catch(() => false);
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
    // Reviewer excludes the requester (W02): nobody approves their
    // own dispatch or invoice review.
    const decideDecl = (input.manifest.actions ?? []).find((a) => a.kind === "approval:decide");
    if ((decideDecl?.excludeRequester || appKind) && row.requested_by &&
      row.requested_by.trim().toLowerCase() === input.actor.trim().toLowerCase()) {
      throw new Error("You requested this review, so someone else must decide it.");
    }
    if (!input.approve) {
      const changed = await tx.prepare(
        "UPDATE widget_approvals SET status = 'rejected', decided_by = ?, decided_at = ?, reason = ? WHERE id = ? AND status = 'pending'"
      ).run(input.actor, nowIso(), reason, row.id);
      if (changed.changes !== 1) throw new Error("That request was just decided by someone else. Reload the queue.");
      // Alert the requester with the reason, in the same
      // transaction, deduped by approval id.
      if (hasOutbox && row.requested_by) {
        await tx.prepare(
          "INSERT INTO notification_outbox (id, entity, recipient_user_id, kind, subject, body, payload_json, status, dedupe_key, attempts, created_at, sent_at) VALUES (?, ?, ?, 'widget-approval-rejected', ?, ?, ?, 'pending', ?, 0, ?, '') ON CONFLICT (entity, dedupe_key) DO NOTHING"
        ).run(newId("notif"), input.entity, row.requested_by,
          `Rejected: ${row.order_title}`,
          `${input.actor} rejected ${row.order_title}: ${reason}`,
          JSON.stringify({ approvalId: row.id, slug: input.install.slug }),
          `widget-reject:${row.id}`, nowIso());
      }
      return { approvalId: row.id, status: "rejected", runId: "", decided: true };
    }
    if (appKind === "invoice-review") {
      // Review only. Approving records the review; no payment is
      // issued and no workflow starts.
      const changed = await tx.prepare(
        "UPDATE widget_approvals SET status = 'approved', decided_by = ?, decided_at = ?, reason = ? WHERE id = ? AND status = 'pending'"
      ).run(input.actor, nowIso(), reason, row.id);
      if (changed.changes !== 1) throw new Error("That request was just decided by someone else. Reload the queue.");
      return { approvalId: row.id, status: "approved", runId: "", decided: true };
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

/* ---------------- W01: bindings + action receipts ---------------- */

export type WidgetBinding = {
  bindingKey: string;
  sourceDb: string;
  config: Record<string, unknown>;
  revision: number;
};

async function contractTablesExist(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM widget_install_bindings LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

export async function listWidgetBindings(
  db: ActusDb, entity: string, installId: string
): Promise<WidgetBinding[]> {
  if (!(await contractTablesExist(db))) return [];
  const rows = (await db.prepare(
    "SELECT binding_key, source_db, config_json, revision FROM widget_install_bindings WHERE entity = ? AND install_id = ? ORDER BY binding_key"
  ).all(entity, installId)) as { binding_key: string; source_db: string; config_json: string; revision: number }[];
  return rows.map((r) => ({
    bindingKey: r.binding_key,
    sourceDb: r.source_db,
    config: (() => { try { return JSON.parse(r.config_json) as Record<string, unknown>; } catch { return {}; } })(),
    revision: Number(r.revision) || 1,
  }));
}

/**
 * Choose a stable binding at installation. The source database and
 * every mapped column must exist in this business; optimistic
 * revision stops two managers silently overwriting each other.
 */
export async function saveWidgetBinding(
  db: ActusDb,
  input: {
    entity: string; install: WidgetInstall; manifest: WidgetManifest;
    actor: string; bindingKey: string; sourceDb: string;
    config?: Record<string, unknown>; expectedRevision?: number;
  }
): Promise<WidgetBinding> {
  if (!(await contractTablesExist(db))) {
    throw new Error("Widget bindings are not migrated yet. Run the doctor, then try again.");
  }
  if (!input.install.enabled) throw new Error("That widget is disabled here. Enable it before changing bindings.");
  if(input.bindingKey==="supplier-watch-v1")throw Error("Use the administrator supplier notice controls.");
  const declared = (input.manifest.dataSources ?? []).some((s) => s.binding === input.bindingKey);
  if (!declared) {
    throw new Error(`This widget does not declare a "${input.bindingKey}" binding. Declared: ${(input.manifest.dataSources ?? []).map((s) => s.binding).join(", ") || "none"}.`);
  }
  const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(input.sourceDb)) as
    | { cols: string } | undefined;
  if (!dbRow) throw new Error(`Source database "${input.sourceDb}" does not exist in this install. Pick an existing database for the binding.`);
  const cols = (JSON.parse(dbRow.cols) as [string, string?][]).map((c) => c[0]);
  const config = input.config ?? {};
  const fieldMap = (config.fields && typeof config.fields === "object" ? config.fields : {}) as Record<string, unknown>;
  for (const [field, label] of Object.entries(fieldMap)) {
    if (!cols.some((c) => c.toLowerCase() === String(label).toLowerCase())) {
      throw new Error(`Binding field "${field}" maps to column "${String(label)}", which is not in ${input.sourceDb}. Columns: ${cols.join(", ")}.`);
    }
  }
  const existing = (await listWidgetBindings(db, input.entity, input.install.id))
    .find((b) => b.bindingKey === input.bindingKey);
  if (input.expectedRevision !== undefined && existing && existing.revision !== input.expectedRevision) {
    throw new Error("That binding was just changed by someone else. Reload and check it before saving.");
  }
  const revision = (existing?.revision ?? 0) + 1;
  await db.prepare(
    "INSERT INTO widget_install_bindings (entity, install_id, binding_key, source_db, config_json, revision, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
    "ON CONFLICT (entity, install_id, binding_key) DO UPDATE SET source_db = EXCLUDED.source_db, config_json = EXCLUDED.config_json, revision = EXCLUDED.revision, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at"
  ).run(input.entity, input.install.id, input.bindingKey, input.sourceDb, JSON.stringify(config), revision, input.actor, nowIso());
  return { bindingKey: input.bindingKey, sourceDb: input.sourceDb, config, revision };
}

export type WidgetActionReceipt = {
  receiptId: string;
  actionId: string;
  status: string;
  result: Record<string, unknown>;
  revision: number;
  replayed: boolean;
};

/**
 * Privileged action through a server handler, bound to the signed
 * release, current install, business, and actor. The receipt row
 * commits in the same transaction as the work; an idempotent retry
 * returns the recorded receipt and does not act twice. Callers
 * show success only after this resolves (acknowledgement).
 */
export async function executeWidgetActionWithReceipt(
  db: ActusDb,
  input: {
    entity: string; install: WidgetInstall; manifest: WidgetManifest;
    actor: string; actionId: string; idempotencyKey: string;
  },
  work: (tx: ActusDb) => Promise<Record<string, unknown>>
): Promise<WidgetActionReceipt> {
  if (!(await contractTablesExist(db))) {
    throw new Error("Widget action receipts are not migrated yet. Run the doctor, then try again.");
  }
  if (!input.install.enabled) throw new Error("That widget is disabled here. A disabled widget cannot execute actions.");
  const declared = (input.manifest.actions ?? []).find((a) => a.id === input.actionId);
  if ((input.manifest.manifestVersion ?? 1) >= 2 && !declared) {
    throw new Error(`Action "${input.actionId}" is not declared in this widget's signed manifest. Declared: ${(input.manifest.actions ?? []).map((a) => a.id).join(", ") || "none"}.`);
  }
  const key = String(input.idempotencyKey || "").trim().slice(0, 160);
  if (!key) throw new Error("This action is missing its idempotency key. Reload the widget and try again.");
  return db.withTransaction(async (tx) => {
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))")
      .get(`widget-action:${input.entity}:${input.install.id}:${key}`);
    const prior = (await tx.prepare(
      "SELECT id, action_id, status, result_json, revision FROM widget_action_receipts WHERE entity = ? AND install_id = ? AND idempotency_key = ?"
    ).get(input.entity, input.install.id, key)) as
      | { id: string; action_id: string; status: string; result_json: string; revision: number } | undefined;
    if (prior) {
      return {
        receiptId: prior.id, actionId: prior.action_id, status: prior.status,
        result: JSON.parse(prior.result_json) as Record<string, unknown>,
        revision: Number(prior.revision) || 1, replayed: true,
      };
    }
    const result = await work(tx);
    const receiptId = newId("receipt");
    await tx.prepare(
      "INSERT INTO widget_action_receipts (id, entity, install_id, release_id, action_id, idempotency_key, status, result_json, revision, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, 'committed', ?, 1, ?, ?)"
    ).run(receiptId, input.entity, input.install.id, input.install.releaseId, input.actionId, key,
      JSON.stringify(result), input.actor, nowIso());
    return { receiptId, actionId: input.actionId, status: "committed", result, revision: 1, replayed: false };
  });
}

/* ---------------- W02: bound source adapters ---------------- */

type SeedRecord = { id: string; values: Record<string, unknown> };

async function readBoundRecords(
  db: ActusDb, binding: WidgetBinding, entity: string
): Promise<SeedRecord[]> {
  const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(binding.sourceDb)) as
    | { cols: string } | undefined;
  if (!dbRow) return [];
  const cols = (JSON.parse(dbRow.cols) as [string, string?][]).map((c) => c[0]);
  const rows = (await db.prepare(
    "SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC"
  ).all(binding.sourceDb)) as { id: string; cells: string }[];
  return rows.flatMap((r) => {
    try {
      const cells = JSON.parse(r.cells) as unknown[];
      const values: Record<string, unknown> = {};
      cols.forEach((label, i) => { values[label] = cells[i + 1]; });
      if (values.Entity !== entity) return [];
      return [{ id: r.id, values }];
    } catch {
      return [];
    }
  });
}

function mapped(
  record: SeedRecord, binding: WidgetBinding, field: string, fallbackLabels: string[]
): unknown {
  const fieldMap = (binding.config.fields && typeof binding.config.fields === "object"
    ? binding.config.fields : {}) as Record<string, unknown>;
  const labels = [fieldMap[field] ? String(fieldMap[field]) : "", ...fallbackLabels].filter(Boolean);
  for (const label of labels) {
    const key = Object.keys(record.values).find((k) => k.toLowerCase() === label.toLowerCase());
    if (key && record.values[key] !== undefined && record.values[key] !== "") return record.values[key];
  }
  return undefined;
}

function moneyCents(value: unknown, binding: WidgetBinding): number {
  const n = Number(String(value ?? "").replace(/[$,]/g, ""));
  if (!Number.isFinite(n)) return 0;
  return binding.config.amountUnit === "cents" ? Math.round(n) : Math.round(n * 100);
}

export type InvoiceReviewList = {
  invoices: (SupplierInvoice & { approval: ApprovalOrder["approval"] })[];
  thresholdCents: number;
  currency: string;
  bindingRequired: string;
};

/**
 * Supplier invoices over threshold from the bound source only.
 * No binding (or a binding to a missing source) returns the
 * binding step. Sales orders are never substituted.
 */
export async function listInvoiceReview(
  db: ActusDb,
  input: { entity: string; install: WidgetInstall; manifest: WidgetManifest }
): Promise<InvoiceReviewList> {
  const block = input.manifest.blocks.find((b) => b.type === "record-queue");
  const thresholdCents = block?.thresholdCents ?? INVOICE_REVIEW_THRESHOLD_CENTS;
  const bindings = await listWidgetBindings(db, input.entity, input.install.id);
  const binding = bindings.find((b) => b.bindingKey === "supplierInvoices");
  if (!binding || !binding.sourceDb) {
    return {
      invoices: [], thresholdCents, currency: "USD",
      bindingRequired: "Bind a supplier invoice source to finish setup: choose the database that holds supplier invoices and map its amount, supplier, status, and due columns. Sales orders are never substituted for supplier invoices.",
    };
  }
  const currency = String(binding.config.currency || "USD");
  const records = await readBoundRecords(db, binding, input.entity);
  const all: SupplierInvoice[] = records.map((r) => ({
    id: r.id,
    title: String(mapped(r, binding, "title", ["Invoice", "Title", "Name"]) ?? r.id),
    supplier: String(mapped(r, binding, "supplier", ["Supplier", "Vendor", "Company"]) ?? ""),
    status: String(mapped(r, binding, "status", ["Status"]) ?? ""),
    due: String(mapped(r, binding, "due", ["Due date", "Due"]) ?? ""),
    amountCents: moneyCents(mapped(r, binding, "amountCents", ["Amount cents", "Amount", "Total"]), binding),
    currency: String(mapped(r, binding, "currency", ["Currency"]) ?? currency),
    entity: String(mapped(r, binding, "entity", ["Entity"]) ?? input.entity),
  }));
  const over = invoicesOverThreshold(all, { thresholdCents, currency, entity: input.entity });
  const { scope, ownerEmail } = approvalScope(input.install);
  const approvals = (await db.prepare(
    `SELECT ${APPROVAL_COLS} FROM widget_approvals WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ? ORDER BY requested_at DESC`
  ).all(input.entity, input.install.slug, scope, ownerEmail)) as unknown as ApprovalRow[];
  const latest = new Map<string, ApprovalRow>();
  for (const a of approvals) if (!latest.has(a.order_id)) latest.set(a.order_id, a);
  return {
    thresholdCents, currency, bindingRequired: "",
    invoices: over.map((inv) => {
      const a = latest.get(inv.id);
      return {
        ...inv,
        approval: a ? {
          id: a.id, status: a.status, requestedBy: a.requested_by, requestedAt: a.requested_at,
          decidedBy: a.decided_by, decidedAt: a.decided_at, reason: a.reason,
          runId: a.run_id, processMapId: a.process_map_id,
        } : null,
      };
    }),
  };
}

function mondayOf(dateText: string): string {
  const d = new Date(dateText + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) return dateText;
  const day = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - ((day + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export type RetainerList = {
  exceptions: RetainerException[];
  currency: string;
  bindingRequired: string;
};

/** Retainer exceptions from bound time + agreement sources. Read-only. */
export async function listRetainerExceptions(
  db: ActusDb,
  input: { entity: string; install: WidgetInstall; manifest: WidgetManifest }
): Promise<RetainerList> {
  const bindings = await listWidgetBindings(db, input.entity, input.install.id);
  const timeBinding = bindings.find((b) => b.bindingKey === "retainerTime");
  const agreementBinding = bindings.find((b) => b.bindingKey === "retainerAgreements");
  if (!timeBinding?.sourceDb || !agreementBinding?.sourceDb) {
    return {
      exceptions: [], currency: "USD",
      bindingRequired: "Bind the retainer time source and the client agreements source to finish setup. Approved hours join to the agreement and reporting week; unapproved time is excluded.",
    };
  }
  const currency = String(timeBinding.config.currency || agreementBinding.config.currency || "USD");
  const timeRecords = await readBoundRecords(db, timeBinding, input.entity);
  const time: RetainerTimeEntry[] = timeRecords
    .filter((r) => {
      const entity = String(mapped(r, timeBinding, "entity", ["Entity"]) ?? input.entity);
      return entity === input.entity;
    })
    .map((r) => {
      const approvedRaw = mapped(r, timeBinding, "approved", ["Approved", "Status"]);
      const rateRaw = mapped(r, timeBinding, "rateCentsPerHour", ["Rate cents", "Rate", "Labor rate"]);
      const weekRaw = String(mapped(r, timeBinding, "weekStart", ["Week start", "Week", "Date"]) ?? "");
      return {
        id: r.id,
        client: String(mapped(r, timeBinding, "client", ["Client", "Customer", "Company"]) ?? ""),
        agreementId: String(mapped(r, timeBinding, "agreementId", ["Agreement", "Agreement id"]) ?? ""),
        weekStart: /^\d{4}-\d{2}-\d{2}$/.test(weekRaw) ? mondayOf(weekRaw) : weekRaw,
        hours: Number(mapped(r, timeBinding, "hours", ["Hours"])) || 0,
        approved: approvedRaw === true || /^(approved|yes|true)$/i.test(String(approvedRaw ?? "")),
        rateCentsPerHour: rateRaw === undefined || rateRaw === ""
          ? null
          : timeBinding.config.rateUnit === "cents"
            ? Math.round(Number(rateRaw))
            : Math.round(Number(rateRaw) * 100),
        currency: String(mapped(r, timeBinding, "currency", ["Currency"]) ?? currency),
      };
    });
  const agreementRecords = await readBoundRecords(db, agreementBinding, input.entity);
  const agreements: RetainerAgreement[] = agreementRecords.map((r) => ({
    id: String(mapped(r, agreementBinding, "id", ["Agreement", "Agreement id"]) ?? r.id),
    client: String(mapped(r, agreementBinding, "client", ["Client", "Customer", "Company"]) ?? ""),
    allocationCents: moneyCents(mapped(r, agreementBinding, "allocationCents", ["Allocation cents", "Allocation", "Amount"]), agreementBinding),
    currency: String(mapped(r, agreementBinding, "currency", ["Currency"]) ?? currency),
  }));
  return { exceptions: computeRetainerExceptions({ time, agreements, currency }), currency, bindingRequired: "" };
}

/**
 * One follow-up task per client + agreement + period, written only
 * on explicit human confirmation. Deterministic task id plus the
 * action receipt make retries safe. Existing projects/tasks rows
 * are never modified.
 */
export function retainerTaskDenial(role: string | undefined) {
  return seedRowWriteDenial("projects:tasks", role?.trim() ?? "") ||
    ((WIDGET_CREATE_ROLES as readonly string[]).includes(role ?? "") ? null : "Your role cannot create widget tasks.");
}

export async function createRetainerFollowUpTask(
  db: ActusDb,
  input: {
    entity: string; install: WidgetInstall; manifest: WidgetManifest;
    actor: string; role: string; confirmed: boolean;
    exception: RetainerException; idempotencyKey: string;
  }
): Promise<WidgetActionReceipt> {
  const denial = retainerTaskDenial(input.role);
  if (denial) throw new Error(denial);
  if (!input.confirmed) {
    throw new Error("Nothing is written until a person confirms. Confirm the follow-up task first.");
  }
  if (!input.manifest.permissions.includes("tasks:create")) {
    throw new Error("This widget did not declare tasks:create.");
  }
  return executeWidgetActionWithReceipt(db, {
    entity: input.entity, install: input.install, manifest: input.manifest,
    actor: input.actor, actionId: "follow-up-task",
    idempotencyKey: input.idempotencyKey.length > 160
      ? createHash("sha256").update(input.idempotencyKey).digest("hex") : input.idempotencyKey,
  }, async (tx) => {
    const title = `Retainer follow-up: ${input.exception.client} ${input.exception.agreementId} week of ${input.exception.weekStart} (margin ${input.exception.marginCents} cents)`;
    return insertFollowUp(tx, {entity:input.entity, taskKey:input.exception.taskKey, title, assignee:input.actor});
  });
}

async function insertFollowUp(tx: ActusDb, input: {entity:string; taskKey:string; title:string; assignee:string}) {
    const taskId = "wtask-" + createHash("sha256")
      .update(JSON.stringify([input.entity, input.taskKey])).digest("hex").slice(0, 24);
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get(taskId);
    const prior = (await tx.prepare(
      "SELECT id FROM seed_rows WHERE db_key = 'projects:tasks' AND id = ?"
    ).get(taskId)) as { id: string } | undefined;
    if (prior) return { taskId, created: false, taskKey: input.taskKey };
    const dbRow = (await tx.prepare("SELECT cols FROM seed_dbs WHERE key = 'projects:tasks'").get()) as
      | { cols: string } | undefined;
    if (!dbRow) throw new Error("The tasks database does not exist in this install.");
    const cols = (JSON.parse(dbRow.cols) as [string, string?][]).map((c) => c[0]);
    if (!cols.includes("Entity") || !cols.some(c => c === "Task" || c === "Title")) {
      throw new Error("Tasks must have an Entity and a Task or Title field.");
    }
    // Before entity-scoped IDs, one retainer key could resolve to a
    // task in another business. Reuse only a legacy row owned here.
    if (input.taskKey.startsWith("retainer-followup:")) {
      const oldId = "wtask-" + createHash("sha256").update(input.taskKey).digest("hex").slice(0,24);
      const old = await tx.prepare("SELECT cells FROM seed_rows WHERE db_key = 'projects:tasks' AND id = ?").get(oldId) as {cells:string}|undefined;
      if (old && JSON.parse(old.cells)[cols.indexOf("Entity")+1] === input.entity) {
        return {taskId:oldId, created:false, taskKey:input.taskKey};
      }
    }
    const byLabel: Record<string, unknown> = {
      Task: input.title, Title: input.title, Status: "To do", Entity: input.entity,
      "Assigned to": input.assignee, Priority: "Medium",
    };
    const cells = [taskId, ...cols.map((label) => byLabel[label] ?? "")];
    const pos = (await tx.prepare(
      "SELECT COALESCE(MAX(position), 0) + 1 AS next FROM seed_rows WHERE db_key = 'projects:tasks'"
    ).get()) as { next: number };
    await tx.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('projects:tasks', ?, ?, ?)")
      .run(taskId, JSON.stringify(cells), Number(pos.next) || 1);
    return { taskId, created: true, taskKey: input.taskKey };
}

type QueueInput = { entity: string; install: WidgetInstall; manifest: WidgetManifest; role: string };

// The package chooses the condition and task label. Only the server
// resolves source columns, tenant, record identity and elapsed days.
export async function listFollowUps(db: ActusDb, input: QueueInput, page = 1) {
  const source = input.manifest.dataSources?.find(s => s.kind === "warranty-claims");
  if (!source || !source.operations.includes("list") || !input.manifest.permissions.includes("records:read") ||
      !input.install.enabled || widgetAppKind(input.manifest) !== "follow-up-queue" ||
      !["Admin","Manager"].includes(input.role)) throw new Error("This queue requires manager access and an enabled records source.");
  const dbKey = "crm:warranty-and-returns";
  const dateColumns = await db.prepare("SELECT col_id FROM custom_cols WHERE db_key=? AND label=?")
    .all(dbKey, "Last activity") as {col_id:string}[];
  if (dateColumns.length !== 1) return {followUps: [], total: 0, page: 1, pageSize: source.pageSize ?? 50, totalPages: 1, hasPrev: false, hasNext: false, bindingRequired:"Add one Last activity date column to CRM Warranty and returns. Enter the last contact date for each open claim."};
  const dates = await db.prepare("SELECT row_id, value FROM custom_values WHERE db_key=? AND col_id=?")
    .all(dbKey, dateColumns[0].col_id) as {row_id:string;value:string}[];
  const byId = new Map(dates.map(r => [r.row_id, r.value]));
  const records = await readBoundRecords(db, {bindingKey: source.binding,sourceDb:dbKey,config:{},revision:1}, input.entity);
  const data = records.flatMap(record => {
    const last = (byId.get(record.id) ?? "").replace(/^"|"$/g,"");
    const time = Date.parse(last);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(last) || !Number.isFinite(time) ||
        new Date(time).toISOString().slice(0,10) !== last || time > Date.now()) return [];
    return [{id: record.id, title:record.values.Claim, status:record.values.Status,
      idleDays:Math.floor((Date.now() - time) / 86400000)}];
  });
  const wanted = Number.isInteger(page) && page > 0 ? page : 1;
  const probe = previewWidgetSource(source, data, wanted);
  const totalPages = Math.max(1, Math.ceil(probe.total / probe.pageSize));
  const result = wanted > totalPages ? previewWidgetSource(source, data, totalPages) : probe;
  return {followUps: result.rows, total: result.total, page: result.page, pageSize: result.pageSize,
    totalPages, hasPrev: result.page > 1, hasNext: result.page < totalPages, bindingRequired:""};
}

export async function confirmFollowUp(db: ActusDb, input: QueueInput & { actor:string; confirmed:boolean; recordId:string }) {
  const source = input.manifest.dataSources?.find(s => s.kind === "warranty-claims");
  const action = input.manifest.actions?.find(a => a.kind === "task:create" && a.sourceId === source?.id);
  const label = input.manifest.blocks.find(b => b.appKind === "follow-up-queue")?.title;
  if (!source || !action || !label || !input.confirmed || !input.recordId || !input.install.enabled ||
      !input.manifest.permissions.includes("tasks:create") || !input.manifest.permissions.includes("records:read") ||
      !["Manager","Admin"].includes(input.role) || (action.role && action.role !== input.role) ||
      retainerTaskDenial(input.role)) throw new Error("A permitted manager must confirm this task.");
  const key = createHash("sha256").update(JSON.stringify([input.manifest.slug, source.kind, action.id, input.recordId])).digest("hex");
  return executeWidgetActionWithReceipt(db, {...input, actionId:action.id, idempotencyKey:key}, async tx => {
    // Search every page: a claim past the first page stays confirmable.
    let current: Record<string, unknown> | undefined;
    for (let p = 1; !current; p += 1) {
      const listed = await listFollowUps(tx, input, p);
      current = listed.followUps.find(row => row.id === input.recordId);
      if (!listed.hasNext) break;
    }
    if (!current) throw new Error("This record no longer matches the queue. Refresh and try again.");
    return insertFollowUp(tx, {entity:input.entity, taskKey:key, assignee:"Returns",
      title:label + " - " + String(current.title || input.recordId)});
  });
}
