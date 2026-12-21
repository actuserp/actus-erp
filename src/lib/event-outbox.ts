// R05 (Dec 16, 2026): transactional event outbox.
//
// Source writes enqueue an immutable event in the same transaction
// as the record change: form submitted, quote accepted, invoice
// overdue, payment received, job completed. The event names its
// business, typed source, record, record revision, type, time, and
// payload, and it never changes after insert (migration 0038 adds
// a trigger that refuses updates and deletes).
//
// Deliveries are separate from the source event: one per
// (business, trigger, source event) for automatic delivery, so a
// duplicate enqueue or a duplicate tick delivers once. A manual
// rerun is a new delivery with its own origin key, never a rewrite
// of the automatic one. Workers claim deliveries under a bounded
// lease, failures retry with backoff and then park as failed, and
// replaying a failed delivery is audited. Paused triggers suppress
// delivery with the paused reason recorded. An event caused by a
// trigger never feeds that same trigger, and causation depth is
// capped, so workflows cannot loop through the outbox.

import crypto from "node:crypto";
import type { ActusDb } from "./db";
import { normalizeEntityTag } from "./company-access";
import {
  evaluateTrigger,
  startRun,
  workflowRowForTrigger,
  type ActorInput,
  type TriggerEventType,
  type WorkflowTrigger,
} from "./process-execution";

export const OUTBOX_EVENT_TYPES = [
  "form-submitted", "quote-accepted", "invoice-overdue",
  "payment-received", "job-completed",
] as const;
export type OutboxEventType = (typeof OUTBOX_EVENT_TYPES)[number];

export const OUTBOX_MAX_ATTEMPTS = 5;
export const OUTBOX_MAX_CLAIM = 50;
export const OUTBOX_MAX_LEASE_SECONDS = 300;
export const OUTBOX_MAX_CAUSATION_DEPTH = 3;

export type OutboxEventInput = {
  entity: string;
  eventType: OutboxEventType;
  /** Typed source: form id for forms, database key for records. */
  sourceId: string;
  recordDbKey: string;
  recordId: string;
  /**
   * Revision of the record this event belongs to. "next" asks the
   * outbox to number this transition inside the enqueue transaction
   * (quote accepted again after a decline is a new revision).
   * Invoice overdue passes "due:<date>", so it fires once per due
   * revision and again only when the due date moves.
   */
  recordRevision: string;
  occurredAt?: string;
  payload?: Record<string, unknown>;
  origin?: string;
  originTriggerId?: string;
  causationDepth?: number;
};

export type OutboxEvent = {
  id: string;
  entity: string;
  sourceKey: string;
  sourceId: string;
  recordDbKey: string;
  recordId: string;
  recordRevision: string;
  eventType: string;
  occurredAt: string;
  payload: Record<string, unknown>;
  origin: string;
  originTriggerId: string;
  causationDepth: number;
};

export type OutboxDelivery = {
  id: string;
  entity: string;
  triggerId: string;
  workflowId: string;
  sourceEventId: string;
  origin: string;
  status: string;
  attempts: number;
  nextAttemptAt: string;
  leaseOwner: string;
  leaseExpiresAt: string;
  lastError: string;
  pausedReason: string;
  runId: string;
  replayCount: number;
  createdAt: string;
  updatedAt: string;
};

const str = (v: unknown) => (v == null ? "" : String(v));
const nowIso = () => new Date().toISOString();
const newId = (p: string) => p + "-" + crypto.randomBytes(8).toString("hex");

export function outboxSourceKey(input: {
  eventType: string; recordDbKey: string; recordId: string; recordRevision: string;
}): string {
  return [input.eventType, input.recordDbKey, input.recordId, input.recordRevision].join(":");
}

export function retryBackoffSeconds(attempt: number): number {
  const n = Math.max(1, Math.floor(attempt) || 1);
  return Math.min(3600, 30 * 2 ** (n - 1));
}

export const OUTBOX_DDL = [
  `CREATE TABLE IF NOT EXISTS event_outbox (
    id TEXT PRIMARY KEY, entity TEXT NOT NULL, source_key TEXT NOT NULL,
    source_id TEXT NOT NULL DEFAULT '', record_db_key TEXT NOT NULL,
    record_id TEXT NOT NULL, record_revision TEXT NOT NULL,
    event_type TEXT NOT NULL, occurred_at TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}', origin TEXT NOT NULL DEFAULT '',
    origin_trigger_id TEXT NOT NULL DEFAULT '',
    causation_depth INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT '',
    UNIQUE (entity, source_key)
  )`,
  `CREATE INDEX IF NOT EXISTS event_outbox_entity_idx ON event_outbox (entity, occurred_at)`,
  `CREATE TABLE IF NOT EXISTS event_deliveries (
    id TEXT PRIMARY KEY, entity TEXT NOT NULL, trigger_id TEXT NOT NULL,
    workflow_id TEXT NOT NULL DEFAULT '', source_event_id TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'auto', origin_key TEXT NOT NULL DEFAULT 'auto',
    rerun_of TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT NOT NULL DEFAULT '',
    lease_owner TEXT NOT NULL DEFAULT '', lease_expires_at TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '', paused_reason TEXT NOT NULL DEFAULT '',
    run_id TEXT NOT NULL DEFAULT '', replay_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '',
    delivered_at TEXT NOT NULL DEFAULT '',
    UNIQUE (entity, trigger_id, source_event_id, origin_key)
  )`,
  `CREATE INDEX IF NOT EXISTS event_deliveries_claim_idx
     ON event_deliveries (status, next_attempt_at, lease_expires_at)`,
  `CREATE TABLE IF NOT EXISTS event_delivery_audit (
    id TEXT PRIMARY KEY, entity TEXT NOT NULL, delivery_id TEXT NOT NULL,
    action TEXT NOT NULL, actor TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT ''
  )`,
];

export async function ensureOutboxTables(db: ActusDb): Promise<void> {
  for (const sql of OUTBOX_DDL) await db.exec(sql);
}

async function inTransaction<T>(db: ActusDb, fn: (tx: ActusDb) => Promise<T>): Promise<T> {
  return typeof db.withTransaction === "function" ? db.withTransaction(fn) : fn(db);
}

function eventFromRow(r: Record<string, unknown>): OutboxEvent {
  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(str(r.payload_json || "{}")); } catch { payload = {}; }
  return {
    id: str(r.id), entity: str(r.entity), sourceKey: str(r.source_key),
    sourceId: str(r.source_id), recordDbKey: str(r.record_db_key),
    recordId: str(r.record_id), recordRevision: str(r.record_revision),
    eventType: str(r.event_type), occurredAt: str(r.occurred_at), payload,
    origin: str(r.origin), originTriggerId: str(r.origin_trigger_id),
    causationDepth: Number(r.causation_depth) || 0,
  };
}

function deliveryFromRow(r: Record<string, unknown>): OutboxDelivery {
  return {
    id: str(r.id), entity: str(r.entity), triggerId: str(r.trigger_id),
    workflowId: str(r.workflow_id), sourceEventId: str(r.source_event_id),
    origin: str(r.origin), status: str(r.status),
    attempts: Number(r.attempts) || 0, nextAttemptAt: str(r.next_attempt_at),
    leaseOwner: str(r.lease_owner), leaseExpiresAt: str(r.lease_expires_at),
    lastError: str(r.last_error), pausedReason: str(r.paused_reason),
    runId: str(r.run_id), replayCount: Number(r.replay_count) || 0,
    createdAt: str(r.created_at), updatedAt: str(r.updated_at),
  };
}

async function auditDelivery(
  db: ActusDb, entity: string, deliveryId: string,
  action: string, actor: string, detail: string, at: string
): Promise<void> {
  await db.prepare(
    `INSERT INTO event_delivery_audit (id,entity,delivery_id,action,actor,detail,created_at)
     VALUES (?,?,?,?,?,?,?)`
  ).run(newId("aud"), entity, deliveryId, action, actor, detail, at);
}

function triggerFromRow(r: Record<string, unknown>): WorkflowTrigger {
  let filter: WorkflowTrigger["filter"] = {};
  try { filter = JSON.parse(str(r.filter_json || "{}")); } catch { filter = {}; }
  return { ...(r as unknown as WorkflowTrigger), filter };
}

/**
 * Enqueue one immutable source event and its automatic deliveries.
 * Call inside the source write's transaction: the nested
 * withTransaction passes the same client through, so the record
 * and its event commit or roll back together. A duplicate source
 * key returns the existing event and creates no second delivery.
 */
export async function enqueueOutboxEvent(
  db: ActusDb,
  input: OutboxEventInput,
  opts: { alreadyInTransaction?: boolean } = {}
): Promise<{
  event: OutboxEvent | null;
  created: boolean;
  deliveries: OutboxDelivery[];
  suppressedLoop: boolean;
}> {
  const depth = input.causationDepth ?? 0;
  if (depth >= OUTBOX_MAX_CAUSATION_DEPTH) {
    return { event: null, created: false, deliveries: [], suppressedLoop: true };
  }
  if (!(OUTBOX_EVENT_TYPES as readonly string[]).includes(input.eventType)) {
    throw new Error("Unknown outbox event type: " + input.eventType);
  }
  const occurredAt = input.occurredAt ?? nowIso();
  const run = async (tx: ActusDb) => {
    let recordRevision = input.recordRevision;
    if (recordRevision === "next") {
      if (typeof tx.withTransaction === "function") {
        await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get(
          "outbox:" + input.entity + ":" + input.eventType + ":" + input.recordDbKey + ":" + input.recordId
        );
      }
      const counted = (await tx.prepare(
        "SELECT COUNT(*) AS c FROM event_outbox WHERE entity=? AND event_type=? AND record_db_key=? AND record_id=?"
      ).get(input.entity, input.eventType, input.recordDbKey, input.recordId)) as { c: number } | undefined;
      recordRevision = String((Number(counted?.c) || 0) + 1);
    }
    const sourceKey = outboxSourceKey({ ...input, recordRevision });
    const id =
      "evt-" +
      crypto.createHash("sha256").update(input.entity + ":" + sourceKey).digest("hex").slice(0, 24);
    const inserted = await tx.prepare(
      `INSERT INTO event_outbox (id,entity,source_key,source_id,record_db_key,record_id,record_revision,event_type,occurred_at,payload_json,origin,origin_trigger_id,causation_depth,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (entity, source_key) DO NOTHING`
    ).run(
      id, input.entity, sourceKey, input.sourceId, input.recordDbKey, input.recordId,
      recordRevision, input.eventType, occurredAt,
      JSON.stringify(input.payload ?? {}).slice(0, 8000),
      input.origin ?? "", input.originTriggerId ?? "", depth, occurredAt
    );
    const row = (await tx.prepare(
      "SELECT * FROM event_outbox WHERE entity=? AND source_key=?"
    ).get(input.entity, sourceKey)) as Record<string, unknown> | undefined;
    if (!row) throw new Error("Outbox event could not be recorded.");
    const event = eventFromRow(row);
    const created = inserted.changes > 0;

    // Automatic deliveries: one per matching trigger in this
    // business. Source mismatch creates none; conditions and pause
    // state are judged at dispatch, when they are current.
    let triggers: Record<string, unknown>[] = [];
    try {
      triggers = (await tx.prepare(
        "SELECT * FROM process_workflow_triggers WHERE entity=? AND event_type=?"
      ).all(input.entity, input.eventType)) as Record<string, unknown>[];
    } catch {
      triggers = [];
    }
    const deliveries: OutboxDelivery[] = [];
    for (const t of triggers) {
      const trigger = triggerFromRow(t);
      if (
        trigger.source_id && trigger.source_id !== "*" &&
        trigger.source_id !== input.sourceId && trigger.source_id !== input.recordDbKey
      ) continue;
      const deliveryId =
        "del-" +
        crypto.createHash("sha256")
          .update(input.entity + ":" + trigger.id + ":" + event.id + ":auto")
          .digest("hex").slice(0, 24);
      await tx.prepare(
        `INSERT INTO event_deliveries (id,entity,trigger_id,workflow_id,source_event_id,origin,origin_key,status,attempts,next_attempt_at,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (entity, trigger_id, source_event_id, origin_key) DO NOTHING`
      ).run(
        deliveryId, input.entity, trigger.id, trigger.workflow_id, event.id,
        "auto", "auto", "pending", 0, occurredAt, occurredAt, occurredAt
      );
      const dRow = (await tx.prepare(
        "SELECT * FROM event_deliveries WHERE entity=? AND trigger_id=? AND source_event_id=? AND origin_key=?"
      ).get(input.entity, trigger.id, event.id, "auto")) as Record<string, unknown> | undefined;
      if (dRow) deliveries.push(deliveryFromRow(dRow));
    }
    return { event, created, deliveries, suppressedLoop: false };
  };
  return opts.alreadyInTransaction ? run(db) : inTransaction(db, run);
}

/** Bounded lease claim: at most 50 deliveries, lease at most 300s.
 *  The conditional update is the lock: two workers racing one
 *  delivery, exactly one sees changes=1. */
export async function claimDeliveries(
  db: ActusDb,
  opts: { limit?: number; workerId: string; now?: string; leaseSeconds?: number; entity?: string }
): Promise<OutboxDelivery[]> {
  const now = opts.now ?? nowIso();
  const limit = Math.min(OUTBOX_MAX_CLAIM, Math.max(1, Math.floor(opts.limit ?? 10) || 10));
  const leaseSeconds = Math.min(
    OUTBOX_MAX_LEASE_SECONDS, Math.max(5, Math.floor(opts.leaseSeconds ?? 60) || 60)
  );
  const leaseExpiresAt = new Date(Date.parse(now) + leaseSeconds * 1000).toISOString();
  const candidates = (await db.prepare(
    opts.entity
      ? `SELECT * FROM event_deliveries WHERE entity=? AND next_attempt_at<=?
         AND (status='pending' OR (status='claimed' AND lease_expires_at<?))
         ORDER BY created_at, id LIMIT ?`
      : `SELECT * FROM event_deliveries WHERE next_attempt_at<=?
         AND (status='pending' OR (status='claimed' AND lease_expires_at<?))
         ORDER BY created_at, id LIMIT ?`
  ).all(...(opts.entity ? [opts.entity, now, now, limit] : [now, now, limit]))) as Record<string, unknown>[];
  const claimed: OutboxDelivery[] = [];
  for (const row of candidates) {
    const res = await db.prepare(
      `UPDATE event_deliveries SET status='claimed', lease_owner=?, lease_expires_at=?,
       attempts=attempts+1, updated_at=?
       WHERE id=? AND next_attempt_at<=?
       AND (status='pending' OR (status='claimed' AND lease_expires_at<?))`
    ).run(opts.workerId, leaseExpiresAt, now, str(row.id), now, now);
    if (res.changes === 1) {
      claimed.push({
        ...deliveryFromRow(row),
        status: "claimed", leaseOwner: opts.workerId, leaseExpiresAt,
        attempts: (Number(row.attempts) || 0) + 1, updatedAt: now,
      });
    }
  }
  return claimed;
}

async function finishDelivery(
  db: ActusDb, delivery: OutboxDelivery,
  patch: { status: string; runId?: string; pausedReason?: string; lastError?: string },
  at: string
): Promise<void> {
  await db.prepare(
    `UPDATE event_deliveries SET status=?, run_id=?, paused_reason=?, last_error=?,
     lease_owner='', lease_expires_at='', delivered_at=?, updated_at=? WHERE id=?`
  ).run(
    patch.status, patch.runId ?? delivery.runId, patch.pausedReason ?? "",
    patch.lastError ?? "", patch.status === "delivered" ? at : "", at, delivery.id
  );
}

export type OutboxDispatchResult = {
  deliveryId: string;
  status: string;
  runId: string;
  reason: string;
};

/** Claim and dispatch a bounded batch. Safe to call after every
 *  enqueue and from the cron tick; leases and dedupe make repeats
 *  harmless. */
export async function processOutbox(
  db: ActusDb,
  opts: {
    limit?: number; workerId?: string; now?: string; entity?: string;
    actor?: ActorInput;
  } = {}
): Promise<OutboxDispatchResult[]> {
  const now = opts.now ?? nowIso();
  let claimed: OutboxDelivery[] = [];
  try {
    claimed = await claimDeliveries(db, {
      limit: opts.limit, workerId: opts.workerId ?? "outbox-worker",
      now, entity: opts.entity,
    });
  } catch {
    return []; // pre-migration install: nothing to dispatch yet
  }
  const results: OutboxDispatchResult[] = [];
  for (const delivery of claimed) {
    try {
      const eventRow = (await db.prepare("SELECT * FROM event_outbox WHERE id=?")
        .get(delivery.sourceEventId)) as Record<string, unknown> | undefined;
      if (!eventRow) throw new Error("Source event is missing for this delivery.");
      const event = eventFromRow(eventRow);
      const triggerRow = (await db.prepare("SELECT * FROM process_workflow_triggers WHERE id=?")
        .get(delivery.triggerId)) as Record<string, unknown> | undefined;
      if (!triggerRow) throw new Error("The trigger for this delivery no longer exists.");
      const trigger = triggerFromRow(triggerRow);
      if (event.originTriggerId && event.originTriggerId === trigger.id) {
        const reason = "Loop suppressed: this event was caused by the same trigger.";
        await finishDelivery(db, delivery, { status: "suppressed", pausedReason: reason }, now);
        await auditDelivery(db, delivery.entity, delivery.id, "suppressed-loop", "outbox", reason, now).catch(() => undefined);
        results.push({ deliveryId: delivery.id, status: "suppressed", runId: "", reason });
        continue;
      }
      const wf = await workflowRowForTrigger(db, trigger.workflow_id).catch(() => null);
      const verdict = evaluateTrigger(trigger, {
        eventId: event.id,
        eventType: event.eventType,
        sourceId: event.sourceId,
        payload: event.payload,
      }, wf?.status ?? "");
      if (!verdict.wouldStart) {
        const paused = /^Paused/.test(verdict.reason);
        const status = paused ? "suppressed" : "no-match";
        await finishDelivery(db, delivery, {
          status, pausedReason: paused ? verdict.reason : "", lastError: paused ? "" : verdict.reason,
        }, now);
        await auditDelivery(db, delivery.entity, delivery.id, status, "outbox", verdict.reason, now).catch(() => undefined);
        results.push({ deliveryId: delivery.id, status, runId: "", reason: verdict.reason });
        continue;
      }
      const title = str(event.payload.title) || str(event.payload.name) || event.recordId;
      const { run } = await startRun(db, delivery.entity, {
        versionId: trigger.version_id,
        linkedDbKey: event.recordDbKey,
        linkedRecordId: event.recordId,
        linkedTitle: title,
        workflowId: trigger.workflow_id,
        triggerId: trigger.id,
        idempotencyKey: deliveryEffectKey(delivery.id),
      }, opts.actor ?? { id: "", name: "Event outbox", role: "" }, now);
      await finishDelivery(db, delivery, { status: "delivered", runId: str(run.id) }, now);
      await auditDelivery(db, delivery.entity, delivery.id, "delivered", "outbox",
        `Started run ${str(run.id)} from ${event.eventType} ${event.sourceKey}.`, now).catch(() => undefined);
      results.push({ deliveryId: delivery.id, status: "delivered", runId: str(run.id), reason: verdict.reason });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const exhausted = delivery.attempts >= OUTBOX_MAX_ATTEMPTS;
      const nextAttemptAt = new Date(
        Date.parse(now) + retryBackoffSeconds(delivery.attempts) * 1000
      ).toISOString();
      await db.prepare(
        `UPDATE event_deliveries SET status=?, next_attempt_at=?, lease_owner='',
         lease_expires_at='', last_error=?, updated_at=? WHERE id=?`
      ).run(exhausted ? "failed" : "pending", exhausted ? delivery.nextAttemptAt : nextAttemptAt,
        message, now, delivery.id).catch(() => undefined);
      await auditDelivery(db, delivery.entity, delivery.id,
        exhausted ? "failed" : "retry", "outbox", message, now).catch(() => undefined);
      results.push({
        deliveryId: delivery.id, status: exhausted ? "failed" : "pending",
        runId: "", reason: message,
      });
    }
  }
  return results;
}

/** A09 effect key: the one external effect a delivery may cause
 *  (starting its run) is keyed by the delivery itself, persisted
 *  on the run before dispatch finishes. A worker that dies after
 *  starting the run and retries the same delivery replays this
 *  key and gets the same run back, never a second effect. */
export function deliveryEffectKey(deliveryId: string): string {
  return "outbox:" + deliveryId;
}

/** Manual rerun: a separate delivery for the same trigger and
 *  source event. The automatic delivery keeps its own outcome.
 *  With a request key, the rerun is idempotent: a double click or
 *  a retried request returns the same delivery instead of
 *  queueing a second run. A new request key is a new rerun. */
export async function rerunDelivery(
  db: ActusDb, entity: string, deliveryId: string, actor: string,
  at: string = nowIso(), requestKey = "",
): Promise<OutboxDelivery> {
  return inTransaction(db, async (tx) => {
    const row = (await tx.prepare("SELECT * FROM event_deliveries WHERE id=? AND entity=?")
      .get(deliveryId, entity)) as Record<string, unknown> | undefined;
    if (!row) throw new Error("That delivery does not belong to this business.");
    const original = deliveryFromRow(row);
    const key = String(requestKey ?? "").trim();
    const digest = key
      ? crypto.createHash("sha256")
          .update([entity, original.id, key].join("\u0000")).digest("hex").slice(0, 32)
      : "";
    const id = digest ? "del-rerun-" + digest : newId("del");
    const originKey = digest ? "manual:" + digest : "manual:" + id;
    const before = digest
      ? (await tx.prepare("SELECT * FROM event_deliveries WHERE id=? AND entity=?")
          .get(id, entity)) as Record<string, unknown> | undefined
      : undefined;
    if (before) return deliveryFromRow(before);
    await tx.prepare(
      `INSERT INTO event_deliveries (id,entity,trigger_id,workflow_id,source_event_id,origin,origin_key,rerun_of,status,attempts,next_attempt_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`
    ).run(
      id, entity, original.triggerId, original.workflowId, original.sourceEventId,
      "manual", originKey, original.id, "pending", 0, at, at, at
    );
    const fresh = (await tx.prepare("SELECT * FROM event_deliveries WHERE id=?").get(id)) as Record<string, unknown> | undefined;
    if (!fresh) throw new Error("The manual rerun could not be queued. Try again.");
    if (String(fresh.created_at ?? "") === at && String(fresh.updated_at ?? "") === at) {
      await auditDelivery(tx, entity, id, "manual-rerun", actor,
        `Manual rerun of delivery ${original.id} (${original.status}).`, at);
    }
    return deliveryFromRow(fresh);
  });
}

/** Replay a failed delivery in place. Audited; only failed
 *  deliveries replay, everything else reruns manually instead. */
export async function replayDelivery(
  db: ActusDb, entity: string, deliveryId: string, actor: string, at: string = nowIso()
): Promise<OutboxDelivery> {
  return inTransaction(db, async (tx) => {
    const row = (await tx.prepare("SELECT * FROM event_deliveries WHERE id=? AND entity=?")
      .get(deliveryId, entity)) as Record<string, unknown> | undefined;
    if (!row) throw new Error("That delivery does not belong to this business.");
    const delivery = deliveryFromRow(row);
    if (delivery.status !== "failed") {
      throw new Error(`Only a failed delivery can replay. This one is ${delivery.status}; use a manual rerun instead.`);
    }
    await tx.prepare(
      `UPDATE event_deliveries SET status='pending', attempts=0, next_attempt_at=?,
       lease_owner='', lease_expires_at='', last_error='', replay_count=replay_count+1,
       updated_at=? WHERE id=?`
    ).run(at, at, deliveryId);
    await auditDelivery(tx, entity, deliveryId, "replay", actor,
      `Replayed after ${delivery.attempts} attempts. Last error: ${delivery.lastError || "none recorded"}.`, at);
    const fresh = (await tx.prepare("SELECT * FROM event_deliveries WHERE id=?").get(deliveryId)) as Record<string, unknown>;
    return deliveryFromRow(fresh);
  });
}

export async function listDeliveries(
  db: ActusDb, entity: string, workflowId: string, limit = 50
): Promise<(OutboxDelivery & { eventType: string; sourceKey: string; runHref: string })[]> {
  try {
    const rows = (await db.prepare(
      `SELECT d.*, e.event_type AS event_type, e.source_key AS source_key
       FROM event_deliveries d JOIN event_outbox e ON e.id = d.source_event_id
       WHERE d.entity=? AND d.workflow_id=? ORDER BY d.created_at DESC, d.id DESC LIMIT ?`
    ).all(entity, workflowId, Math.min(100, Math.max(1, limit)))) as Record<string, unknown>[];
    return rows.map((r) => ({
      ...deliveryFromRow(r),
      eventType: str(r.event_type),
      sourceKey: str(r.source_key),
      runHref: str(r.run_id) ? "/erp#/workflows/workflows/" + workflowId + "?run=" + str(r.run_id) : "",
    }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Source detection for seed-row writes, plus the overdue scan.
// ---------------------------------------------------------------------------

function cellsByLabel(cols: [string, string?][], cells: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  cols.forEach((col, i) => { out[col[0]] = cells[i + 1] ?? ""; });
  return out;
}

/**
 * The outbox event one seed-row write represents, or null. Pure, so
 * the cell, create, and append routes all detect the same
 * transitions. beforeCells null means the row was created in this
 * state. The caller enqueues inside its write transaction.
 */
export function detectSeedRowOutboxEvent(input: {
  dbKey: string;
  rowId: string;
  cols: [string, string?][];
  beforeCells: unknown[] | null;
  afterCells: unknown[];
  entityFallback?: string;
  origin?: string;
  originTriggerId?: string;
  causationDepth?: number;
}): OutboxEventInput | null {
  const after = cellsByLabel(input.cols, input.afterCells);
  const before = input.beforeCells ? cellsByLabel(input.cols, input.beforeCells) : null;
  const entity = normalizeEntityTag(after["Entity"] ?? input.entityFallback);
  const base = {
    entity,
    sourceId: input.dbKey,
    recordDbKey: input.dbKey,
    recordId: input.rowId,
    origin: input.origin ?? "",
    originTriggerId: input.originTriggerId ?? "",
    causationDepth: input.causationDepth ?? 0,
    payload: {
      ...Object.fromEntries(
        Object.entries(after).map(([k, v]) => [k, typeof v === "object" ? str(v) : v])
      ),
      title: str(input.afterCells[1] ?? input.rowId),
      status: str(after["Status"] ?? ""),
    },
  };
  const status = str(after["Status"] ?? "");
  const beforeStatus = before ? str(before["Status"] ?? "") : "";
  if (input.dbKey === "sales:quotes-and-proposals" && status === "Accepted" && beforeStatus !== "Accepted") {
    return { ...base, eventType: "quote-accepted", recordRevision: before ? "next" : "1" };
  }
  if (
    input.dbKey === "projects:jobs" &&
    (status === "Complete" || status === "Completed") &&
    beforeStatus !== "Complete" && beforeStatus !== "Completed"
  ) {
    return { ...base, eventType: "job-completed", recordRevision: before ? "next" : "1" };
  }
  if (input.dbKey === "accounting:payments" && before === null) {
    return {
      ...base,
      eventType: "payment-received",
      recordRevision: "1",
      payload: {
        ...base.payload,
        invoice: str(after["Invoice"] ?? ""),
        amount: Number(after["Amount"]) || 0,
        date: str(after["Date"] ?? ""),
      },
    };
  }
  return null;
}

/**
 * Invoice overdue scan for the tick: once per due revision. Moving
 * the due date creates a new revision and can fire again; repeated
 * ticks on the same due date dedupe on the source key.
 */
export async function scanOverdueInvoices(
  db: ActusDb,
  opts: { now?: string; entity?: string } = {}
): Promise<{ scanned: number; enqueued: number; deliveries: number }> {
  const now = opts.now ?? nowIso();
  const today = now.slice(0, 10);
  let cols: [string, string?][] = [];
  let rows: { id: string; cells: string }[] = [];
  try {
    const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key=?")
      .get("accounting:invoices-and-payments")) as { cols: string } | undefined;
    if (!dbRow) return { scanned: 0, enqueued: 0, deliveries: 0 };
    cols = JSON.parse(dbRow.cols) as [string, string?][];
    rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key=?")
      .all("accounting:invoices-and-payments")) as { id: string; cells: string }[];
  } catch {
    return { scanned: 0, enqueued: 0, deliveries: 0 };
  }
  let enqueued = 0;
  let deliveries = 0;
  for (const row of rows) {
    const cells = JSON.parse(row.cells) as unknown[];
    const values = cellsByLabel(cols, cells);
    const entity = normalizeEntityTag(values["Entity"]);
    if (opts.entity && entity !== opts.entity) continue;
    const status = str(values["Status"] ?? "");
    if (["Paid", "Draft", "Void", "Cancelled", "Canceled", "Written off"].includes(status)) continue;
    const due = str(values["Due date"] ?? "").slice(0, 10);
    const owed = Number(values["Amount owed"]) || 0;
    if (!due || due >= today || owed <= 0) continue;
    const result = await enqueueOutboxEvent(db, {
      entity,
      eventType: "invoice-overdue",
      sourceId: "accounting:invoices-and-payments",
      recordDbKey: "accounting:invoices-and-payments",
      recordId: row.id,
      recordRevision: "due:" + due,
      occurredAt: now,
      payload: {
        title: str(cells[1] ?? row.id), status, dueDate: due,
        amountOwed: owed, company: str(values["Company"] ?? ""),
      },
      origin: "tick",
    });
    if (result.created) enqueued += 1;
    deliveries += result.deliveries.length;
  }
  return { scanned: rows.length, enqueued, deliveries };
}

export type { TriggerEventType };

// A-plan 30 guards (Dec 20, 2026): delivery receipts, opt-outs, and
// unknown-outcome reconciliation. External sends stay disabled by
// default; each connector is labeled by demonstrated capability.

export type DeliveryReceipt = {
  destinationKey: string;
  providerReceiptId: string;
  status: "accepted" | "delivered" | "failed" | "unknown";
  at: string;
};

/** One receipt per intended destination. A retry after a timeout
 * that the provider already accepted returns the first receipt
 * instead of sending again; an unknown outcome queues for
 * reconciliation rather than a blind resend. */
export function deliveryReceiptDecision(input: {
  receipts: DeliveryReceipt[];
  destinationKey: string;
  optedOut: boolean;
  connectionRevoked?: boolean;
  tokenExpiresAt?: string;
  now: string;
  externalSendsEnabled?: boolean;
}) {
  if (input.externalSendsEnabled !== true) {
    return { send: false, reason: "external sends are disabled by default", duplicate: false, reconcile: false };
  }
  if (input.optedOut) return { send: false, reason: "recipient opted out", duplicate: false, reconcile: false };
  if (input.connectionRevoked) return { send: false, reason: "connection revoked", duplicate: false, reconcile: false };
  if (input.tokenExpiresAt) {
    const expiry = Date.parse(input.tokenExpiresAt);
    const now = Date.parse(input.now);
    if (!Number.isFinite(expiry) || !Number.isFinite(now) || now >= expiry) {
      return { send: false, reason: "connection token expired", duplicate: false, reconcile: false };
    }
  }
  const prior = input.receipts.find((r) => r.destinationKey === input.destinationKey);
  if (prior && (prior.status === "accepted" || prior.status === "delivered")) {
    return { send: false, reason: "already accepted by the provider", duplicate: true, reconcile: false, receipt: prior };
  }
  if (prior && prior.status === "unknown") {
    return { send: false, reason: "delivery outcome unknown, reconcile before resending", duplicate: false, reconcile: true, receipt: prior };
  }
  return { send: true, reason: "no prior receipt for this destination", duplicate: false, reconcile: false };
}

/** Failed-job context for the recovery view: identifiers and error
 * class only, never message bodies, tokens, or addresses. */
export function redactDeliveryContext(input: { destination: string; error: string; provider?: string }) {
  const errorClass = /timeout/i.test(input.error) ? "timeout"
    : /rate|429/i.test(input.error) ? "rate-limited"
    : /auth|401|403|token/i.test(input.error) ? "auth"
    : "provider-error";
  return {
    destinationFingerprint: crypto.createHash("sha256").update(input.destination).digest("hex").slice(0, 12),
    provider: input.provider ?? "unknown",
    errorClass,
    bodyIncluded: false,
  };
}
