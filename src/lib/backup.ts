// Backups, basic (Dec 10, 2026, pre-public four, item 2).
//
// A backup is one JSON file holding every data table, in a shape the
// restore can put back exactly. The export dumps the tables wholesale,
// so a private install's extra data (Entity 2, the BPIC workspace,
// private CRM records) is included automatically; a Demo-only
// install's backup holds only Demo data.
//
// Tables NOT backed up, on purpose:
// - integration_secrets, upload_entitlements: encrypted credentials
//   and private-file grants. Secret settings cells, e-sign link
//   tokens, and payroll routing numbers are scrubbed from the tables
//   that are backed up, on export and again on restore, so an old
//   backup cannot replant plaintext (audit Batch 1).
// - meta: the seeded marker and internal counters stay with the install.
// - drive_oauth_attempts: short-lived connect attempts (migration
//   0044). Drive connection identity backs up without tokens, so
//   linked files keep their connection and reconnecting restores
//   access under the same connection id; the tokens themselves
//   never leave the install.
// - social_connections, simplefin_connections: encrypted credentials
//   tied to this install's key; restoring them elsewhere would not
//   work, and a backup file is not a safe place for them.
// - website_preview_tokens: short-lived tokens that expire anyway.
// - login_attempts: a transient security log.
// - schema_migrations: internal migration bookkeeping.
// Restore is transactional: the file is validated in full before any
// row is deleted, and a failure rolls everything back.

import type { ActusDb } from "./db";
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { insertMeta, localToday } from "./crm-server";
import { migrateLegacyIntegrationSecrets, redactSecretText, scrubSecretSeedRows } from "./integration-secrets";
import {
  BUILTIN_WIDGETS,
  manifestChecksumFull,
  validateManifest,
  verifyManifestSignature,
  widgetReleaseId,
  WidgetSigningKeyError,
  type WidgetManifest,
} from "./widgets";

// Backup format v2 (audit F23, Dec 15, 2026) adds the widget
// tables: packages, installs, and widget data, in dependency
// order after workspace_tabs. A v1 backup predates widgets; it
// still restores, explicitly: its widget tables read as empty, so
// restoring it removes the target install's widgets, and the
// restore warnings say so before anything is written. Package
// signatures and checksums are revalidated on restore, so a
// tampered package in a backup file is refused, never planted.
export const BACKUP_VERSION = 2;
export const LEGACY_BACKUP_VERSION = 1;

// Encrypted backups (Dec 10, 2026, item 4).
//
// A backup download is optional-passphrase encrypted: scrypt derives a
// 256-bit key from the passphrase (random 16-byte salt), AES-256-GCM
// encrypts the backup JSON, and a SHA-256 checksum of the plaintext
// is stored in the envelope so a tampered or truncated file is refused
// on restore. The passphrase never leaves the browser's request body
// to be stored anywhere: it is used once to derive the key and then
// dropped. An unencrypted backup is exactly the old plain-JSON format
// and still restores; a wrong passphrase fails the GCM authentication
// and is reported as "wrong passphrase, or the file is damaged"
// (the two cannot be told apart, and neither should be).
export const ENCRYPTED_BACKUP_KIND = "actus-backup-encrypted";
export const ENVELOPE_VERSION = 1;
export const MIN_BACKUP_PASSPHRASE_LENGTH = 8;

export type EncryptedBackupEnvelope = {
  kind: typeof ENCRYPTED_BACKUP_KIND;
  version: number;
  exportedAt: string;
  actusVersion: string;
  checksum: string;
  salt: string;
  iv: string;
  authTag: string;
  data: string;
};

const BACKUP_SCRYPT_OPTS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** Null when the passphrase is usable, else the plain-language reason. */
export function validateBackupPassphrase(passphrase: unknown): string | null {
  if (typeof passphrase !== "string" || passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    return `Passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters`;
  }
  return null;
}

export function isEncryptedBackup(data: unknown): data is EncryptedBackupEnvelope {
  return (
    typeof data === "object" &&
    data !== null &&
    !Array.isArray(data) &&
    (data as Record<string, unknown>).kind === ENCRYPTED_BACKUP_KIND
  );
}

/** Encrypt a backup into its versioned envelope. The plaintext is the exact JSON the plain download serves. */
export function encryptBackup(backup: BackupData, passphrase: string, actusVersion: string): EncryptedBackupEnvelope {
  const plaintext = Buffer.from(JSON.stringify(backup), "utf8");
  const checksum = createHash("sha256").update(plaintext).digest("hex");
  const salt = randomBytes(16);
  const key = scryptSync(passphrase, salt, 32, BACKUP_SCRYPT_OPTS);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    kind: ENCRYPTED_BACKUP_KIND,
    version: ENVELOPE_VERSION,
    exportedAt: backup.exportedAt,
    actusVersion,
    checksum,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    data: ciphertext.toString("base64"),
  };
}

/** Decrypt an encrypted envelope back to a validated backup. Any failure is a plain-language error, never a stack trace. */
export function decryptBackup(
  envelope: unknown,
  passphrase: string
): { ok: true; data: BackupData } | { ok: false; error: string } {
  if (!isEncryptedBackup(envelope)) {
    return { ok: false, error: "This file is not an encrypted Actus backup" };
  }
  const env = envelope as EncryptedBackupEnvelope;
  if (env.version !== ENVELOPE_VERSION) {
    return { ok: false, error: `Unsupported encrypted backup version ${String(env.version)} (expected ${ENVELOPE_VERSION})` };
  }
  let salt: Buffer;
  let iv: Buffer;
  let authTag: Buffer;
  let ciphertext: Buffer;
  try {
    salt = Buffer.from(env.salt, "base64");
    iv = Buffer.from(env.iv, "base64");
    authTag = Buffer.from(env.authTag, "base64");
    ciphertext = Buffer.from(env.data, "base64");
  } catch {
    return { ok: false, error: "This backup file is damaged: its contents are not valid" };
  }
  if (salt.length !== 16 || iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
    return { ok: false, error: "This backup file is damaged: its contents are not valid" };
  }
  let plaintext: Buffer;
  try {
    const key = scryptSync(passphrase, salt, 32, BACKUP_SCRYPT_OPTS);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    return { ok: false, error: "Wrong passphrase, or the file is damaged" };
  }
  const checksum = createHash("sha256").update(plaintext).digest("hex");
  if (checksum !== env.checksum) {
    return { ok: false, error: "This backup file is damaged: its checksum does not match" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext.toString("utf8")) as unknown;
  } catch {
    return { ok: false, error: "This backup file is damaged: its contents are not valid" };
  }
  const checked = validateBackup(parsed);
  if (!checked.ok) {
    return { ok: false, error: "This file is not a valid Actus backup: " + checked.errors.join("; ") };
  }
  return { ok: true, data: checked.data };
}

export type BackupData = {
  version: number;
  kind: "actus-backup";
  exportedAt: string;
  tables: Record<string, Record<string, unknown>[]>;
  /** True for a v1 file that predates widgets: widget tables are empty. */
  legacyPreWidget?: boolean;
};

type ColSpec = { name: string; json?: boolean; num?: boolean; nullable?: boolean };

type TableSpec = { cols: ColSpec[]; orderBy: string };

/** The backed-up tables, in dependency (export and insert) order. */
export const BACKUP_TABLES: Record<string, TableSpec> = {
  seed_dbs: {
    cols: [{ name: "key" }, { name: "module" }, { name: "sub_key" }, { name: "cols", json: true }],
    orderBy: "key",
  },
  seed_rows: {
    cols: [{ name: "db_key" }, { name: "id" }, { name: "cells", json: true }, { name: "position", num: true }],
    orderBy: "db_key, position",
  },
  record_meta: {
    cols: [
      { name: "db_key" },
      { name: "row_id" },
      { name: "created_at" },
      { name: "created_by" },
      { name: "updated_at" },
      { name: "updated_by" },
    ],
    orderBy: "db_key, row_id",
  },
  custom_cols: {
    cols: [
      { name: "db_key" },
      { name: "col_id" },
      { name: "label" },
      { name: "type" },
      { name: "options", nullable: true },
      { name: "target", nullable: true },
      { name: "multi", num: true, nullable: true },
      { name: "position", num: true },
    ],
    orderBy: "db_key, position",
  },
  col_labels: {
    cols: [{ name: "db_key" }, { name: "col_id" }, { name: "label" }],
    orderBy: "db_key, col_id",
  },
  hidden_cols: {
    cols: [{ name: "db_key" }, { name: "col_id" }],
    orderBy: "db_key, col_id",
  },
  custom_values: {
    cols: [
      { name: "db_key" },
      { name: "col_id" },
      { name: "row_id" },
      { name: "value", json: true, nullable: true },
    ],
    orderBy: "db_key, col_id, row_id",
  },
  views: {
    cols: [
      { name: "db_key" },
      { name: "view_id" },
      { name: "name" },
      { name: "type" },
      { name: "group_by", nullable: true },
      { name: "date_by", nullable: true },
      { name: "end_by", nullable: true },
      { name: "cover_by", nullable: true },
      { name: "address_by", nullable: true },
      { name: "settings", json: true, nullable: true },
      { name: "position", num: true },
    ],
    orderBy: "db_key, position",
  },
  active_views: {
    cols: [{ name: "db_key" }, { name: "view_id" }],
    orderBy: "db_key",
  },
  user_dbs: {
    cols: [{ name: "module" }, { name: "sub_key" }, { name: "label" }, { name: "icon" }, { name: "description" }],
    orderBy: "module, sub_key",
  },
  crm_records: {
    cols: [{ name: "db" }, { name: "id" }, { name: "data", json: true }, { name: "position", num: true }],
    orderBy: "db, position",
  },
  saved_searches: {
    cols: [
      { name: "id" },
      { name: "kind" },
      { name: "name" },
      { name: "definition", json: true },
      { name: "schedule" },
      { name: "last_run", nullable: true },
      { name: "position", num: true },
      { name: "entity", nullable: true },
    ],
    orderBy: "position",
  },
  dashboard_layouts: {
    cols: [
      { name: "id" },
      { name: "name" },
      { name: "owner" },
      { name: "chart_ids", json: true },
      { name: "position", num: true },
      { name: "entity", nullable: true },
      { name: "blocks", json: true, nullable: true },
    ],
    orderBy: "position",
  },
  automation_runs: {
    cols: [
      { name: "id" },
      { name: "rule_id" },
      { name: "rule_name" },
      { name: "trigger_event" },
      { name: "status" },
      { name: "detail" },
      { name: "target", nullable: true },
      { name: "created_at" },
    ],
    orderBy: "created_at, id",
  },
  automation_state: {
    cols: [{ name: "key" }, { name: "value" }],
    orderBy: "key",
  },
  bank_feed_txns: {
    cols: [
      { name: "id" },
      { name: "bank_account" },
      { name: "date" },
      { name: "payee" },
      { name: "description" },
      { name: "amount", num: true },
      { name: "status" },
      { name: "suggested_account", nullable: true },
      { name: "suggested_confidence", num: true, nullable: true },
      { name: "suggested_rule_id", nullable: true },
      { name: "suggested_source", nullable: true },
      { name: "account_id", nullable: true },
      { name: "matched_entry", nullable: true },
      { name: "matched_kind", nullable: true },
      { name: "dismissed_match", nullable: true },
      { name: "posted_entry", nullable: true },
      { name: "source_id", nullable: true },
      { name: "source", nullable: true },
      { name: "created_at" },
    ],
    orderBy: "created_at, id",
  },
  bank_feed_rules: {
    cols: [{ name: "id" }, { name: "keyword" }, { name: "account_id" }, { name: "position", num: true }],
    orderBy: "position",
  },
  esign_envelopes: {
    cols: [
      { name: "id" },
      { name: "seed_row_id", nullable: true },
      { name: "title" },
      { name: "company_id", nullable: true },
      { name: "deal_id", nullable: true },
      { name: "quote_id", nullable: true },
      { name: "file_name", nullable: true },
      { name: "status" },
      { name: "token", nullable: true },
      { name: "entity", nullable: true },
      { name: "token_hash", nullable: true },
      { name: "expires_at", nullable: true },
      { name: "declined_at", nullable: true },
      { name: "decline_reason", nullable: true },
      { name: "last_reminded_at", nullable: true },
      { name: "reminder_count", num: true, nullable: true },
      { name: "created_by", nullable: true },
      { name: "signer_name", nullable: true },
      { name: "signer_email", nullable: true },
      { name: "created_at" },
      { name: "sent_at", nullable: true },
      { name: "viewed_at", nullable: true },
      { name: "signed_at", nullable: true },
      { name: "signer_ip", nullable: true },
      { name: "content_hash", nullable: true },
      { name: "signed_file_name", nullable: true },
    ],
    orderBy: "created_at, id",
  },
  esign_fields: {
    cols: [
      { name: "id" },
      { name: "envelope_id" },
      { name: "type" },
      { name: "page", num: true },
      { name: "x", num: true },
      { name: "y", num: true },
      { name: "width", num: true },
      { name: "height", num: true },
      { name: "value", nullable: true },
    ],
    orderBy: "envelope_id, id",
  },
  esign_audit: {
    cols: [
      { name: "id" },
      { name: "envelope_id" },
      { name: "event" },
      { name: "actor" },
      { name: "detail" },
      { name: "ip", nullable: true },
      { name: "created_at" },
    ],
    orderBy: "created_at, id",
  },
  process_maps: {
    cols: [
      { name: "id" },
      { name: "title" },
      { name: "seed_key", nullable: true },
      { name: "current_json", json: true },
      { name: "after_a_json", json: true, nullable: true },
      { name: "after_b_json", json: true, nullable: true },
      { name: "after_c_json", json: true, nullable: true },
      { name: "updated_at" },
      { name: "entity" },
      { name: "revision", num: true, nullable: true },
    ],
    orderBy: "updated_at, id",
  },
  // Collect items 10 and 11: legacy alternate designs archived out
  // of Actus ride along in backups so restoring never loses them.
  // The process_maps after_* columns above stay in the format for
  // the same reason: a pre-consolidation backup restores whole, and
  // the Doctor archives what it finds.
  process_design_archive: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "map_id" },
      { name: "map_title" }, { name: "design_key" },
      { name: "graph_json", json: true }, { name: "archived_at" },
    ],
    orderBy: "entity, map_id, design_key",
  },
  // Batch A P0 (migration 0020): period closes, payroll originator
  // settings, and recovery rehearsal records restore with the books.
  period_closes: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "period_start" }, { name: "period_end" },
      { name: "status" }, { name: "closed_by" }, { name: "closed_at" },
      { name: "reopened_by" }, { name: "reopened_at" }, { name: "reopen_reason" },
    ],
    orderBy: "entity, period_start",
  },
  payroll_originator_settings: {
    cols: [
      { name: "entity" }, { name: "routing_number" }, { name: "company_id" }, { name: "bank_name" },
      { name: "bank_test_verified_at" }, { name: "bank_test_verified_by" },
      { name: "provider_name" }, { name: "provider_reviewed_at" }, { name: "provider_reviewed_by" },
      { name: "updated_at" },
    ],
    orderBy: "entity",
  },
  recovery_rehearsals: {
    cols: [
      { name: "id" }, { name: "started_at" }, { name: "finished_at" },
      { name: "duration_ms", num: true }, { name: "status" }, { name: "detail" },
    ],
    orderBy: "started_at",
  },
  // Batch B constraints (migration 0021): stage meanings, experiments
  // with baselines, and owner overrides restore with the books.
  constraint_stage_meanings: {
    cols: [
      { name: "entity" }, { name: "source" }, { name: "stage_key" }, { name: "stage_label" },
      { name: "meaning" }, { name: "updated_by" }, { name: "updated_at" },
    ],
    orderBy: "entity, source, stage_key",
  },
  constraint_experiments: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "title" }, { name: "side" },
      { name: "bottleneck_stage" }, { name: "owner" }, { name: "target_metric" },
      { name: "target_value", num: true }, { name: "baseline_value", num: true },
      { name: "baseline_detail" }, { name: "status" }, { name: "review_date" },
      { name: "intervention" }, { name: "result_value", num: true, nullable: true },
      { name: "result_note" }, { name: "created_by" }, { name: "created_at" },
      { name: "completed_at" },
    ],
    orderBy: "entity, created_at",
  },
  constraint_verdict_overrides: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "verdict" }, { name: "cause" },
      { name: "evidence" }, { name: "review_date" }, { name: "owner" },
      { name: "created_by" }, { name: "created_at" }, { name: "active", num: true },
    ],
    orderBy: "entity, created_at",
  },
  // Batch C executable workflows (migration 0022).
  process_versions: { cols: [{name:"id"},{name:"entity"},{name:"map_id"},{name:"phase"},{name:"version_no",num:true},{name:"graph_json"},{name:"graph_hash"},{name:"published_by"},{name:"published_at"}], orderBy: "entity, map_id, phase, version_no" },
  process_design_choices: { cols: [{name:"entity"},{name:"map_id"},{name:"chosen_phase"},{name:"chosen_by"},{name:"chosen_at"},{name:"note"}], orderBy: "entity, map_id" },
  process_runs: { cols: [{name:"id"},{name:"entity"},{name:"version_id"},{name:"map_id"},{name:"linked_db_key"},{name:"linked_record_id"},{name:"linked_title"},{name:"status"},{name:"current_node_id"},{name:"idempotency_key"},{name:"started_by"},{name:"started_by_id",nullable:true},{name:"workflow_id",nullable:true},{name:"trigger_id",nullable:true},{name:"started_at"},{name:"completed_at"},{name:"revision",num:true,nullable:true},{name:"holder_user_id",nullable:true},{name:"holder_business_role_id",nullable:true}], orderBy: "entity, started_at" },
  process_step_events: { cols: [{name:"id"},{name:"run_id"},{name:"entity"},{name:"node_id"},{name:"step_id"},{name:"event_type"},{name:"actor"},{name:"actor_id",nullable:true},{name:"queue"},{name:"assigned_role"},{name:"note"},{name:"idempotency_key"},{name:"created_at"}], orderBy: "run_id, created_at" },
  process_sop_acks: { cols: [{name:"entity"},{name:"sop_id"},{name:"sop_version"},{name:"person"},{name:"person_id",nullable:true},{name:"person_name",nullable:true},{name:"acked_at"}], orderBy: "entity, sop_id, person" },
  // Review B6 typed triggers (migration 0031).
  process_workflow_triggers: { cols: [{name:"id"},{name:"entity"},{name:"workflow_id"},{name:"map_id"},{name:"event_type"},{name:"source_id"},{name:"filter_json"},{name:"version_id"},{name:"status"},{name:"created_by_id"},{name:"updated_at"},{name:"previous_version_id",nullable:true},{name:"paused_reason",nullable:true}], orderBy: "entity, workflow_id" },
  // R03 home preference (migration 0037). The R05 event outbox
  // tables stay out of backup on purpose: source events are
  // immutable and refuse DELETE, so the wipe-and-restore path
  // cannot carry them without a dedicated restore design.
  user_home_preferences: { cols: [{name:"entity"},{name:"user_key"},{name:"home"},{name:"updated_at"}], orderBy: "entity, user_key" },
  process_trigger_events: { cols: [{name:"id"},{name:"entity"},{name:"trigger_id"},{name:"workflow_id"},{name:"event_id"},{name:"source_id"},{name:"status"},{name:"run_id"},{name:"payload_json"},{name:"created_at"}], orderBy: "entity, created_at" },
  ai_skill_versions: { cols: [{name:"id"},{name:"entity"},{name:"skill_id"},{name:"version_no",num:true},{name:"snapshot_json"},{name:"examples_json"},{name:"approved",num:true},{name:"created_by"},{name:"created_at"}], orderBy: "entity, skill_id, version_no" },
  ai_step_proposals: { cols: [{name:"id"},{name:"entity"},{name:"run_id"},{name:"node_id"},{name:"step_id"},{name:"skill_id"},{name:"skill_version",num:true},{name:"model"},{name:"before_text"},{name:"after_text"},{name:"status"},{name:"reviewer"},{name:"expires_at"},{name:"cost_usd",num:true},{name:"minutes_saved",num:true},{name:"error"},{name:"idempotency_key"},{name:"created_by"},{name:"created_at"},{name:"decided_at"},{name:"provider"},{name:"provider_key_id"},{name:"prompt_version"},{name:"evidence_json"},{name:"owner"},{name:"requested_action"},{name:"source_revision"},{name:"latency_ms",num:true},{name:"input_tokens",num:true},{name:"output_tokens",num:true}], orderBy: "entity, created_at" },
  stripe_webhook_events: {
    cols: [
      { name: "event_id" },
      { name: "type", nullable: true },
      { name: "invoice_id", nullable: true },
      { name: "payment_id", nullable: true },
      { name: "received_at", nullable: true },
    ],
    orderBy: "received_at, event_id",
  },
  purchase_movements: {
    cols: [
      { name: "entity" }, { name: "request_id" }, { name: "sequence_no", num: true },
      { name: "po_id" }, { name: "actor_id" }, { name: "entry_json" },
    ],
    orderBy: "entity, sequence_no",
  },
  stripe_refund_reconciliations: {
    cols: [
      { name: "stripe_payment_id" },
      { name: "invoice_id", nullable: true },
      { name: "cumulative_cents", num: true, nullable: true },
      { name: "snapshot_seconds", num: true, nullable: true },
      { name: "last_attempt_at", nullable: true },
      { name: "retry_status", nullable: true },
      { name: "updated_at", nullable: true },
    ],
    orderBy: "stripe_payment_id",
  },
  import_history: {
    cols: [
      { name: "id" },
      { name: "db_key" },
      { name: "kind" },
      { name: "label" },
      { name: "created_at" },
      { name: "created_by" },
      { name: "status" },
      { name: "rows_created", num: true },
      { name: "rows_skipped", num: true },
      { name: "rows_invalid", num: true },
      { name: "duplicates", num: true },
      { name: "snapshot", json: true, nullable: true },
      { name: "detail" },
    ],
    orderBy: "created_at, id",
  },
  // AI section (Dec 10, 2026, migration 0006). Skills, settings, and
  // task links are backed up like any other company data. ai_api_keys
  // is deliberately NOT here, the same as the social and SimpleFIN
  // credential tables: a restore never carries keys, and the owner
  // re-enters them after a restore.
  ai_skills: {
    cols: [
      { name: "id" },
      { name: "entity_id" },
      { name: "name" },
      { name: "instructions" },
      { name: "examples" },
      { name: "context_notes" },
      { name: "memory_notes" },
      { name: "tools" },
      { name: "created_by" },
      { name: "created_at" },
      { name: "updated_at" },
    ],
    orderBy: "entity_id, name",
  },
  ai_settings: {
    cols: [
      { name: "entity_id" },
      { name: "approval_mode" },
      { name: "default_api_key_id" },
      { name: "chatbot_api_key_id" },
      { name: "mcp_enabled", num: true },
      { name: "ai_enabled", num: true },
      { name: "mcp_writes_enabled", num: true },
      { name: "allowed_models" },
      { name: "daily_request_budget", num: true },
      // Migration 0043. Nullable so a backup taken before the
      // floating chat widget switch existed still restores; it
      // reads back as on, the migration default.
      { name: "chat_widget_enabled", num: true, nullable: true },
      { name: "updated_at" },
    ],
    orderBy: "entity_id",
  },
  ai_task_links: {
    cols: [
      { name: "id" },
      { name: "entity_id" },
      { name: "task_id" },
      { name: "skill_id" },
      { name: "api_key_id" },
      { name: "updated_at" },
    ],
    orderBy: "entity_id, task_id",
  },
  // Actus Drive (Dec 18, 2026, migration 0043). Metadata backs up
  // with the install; file bytes live in Supabase Storage and a
  // restore points back at the same storage objects. Share rows
  // carry token hashes only, never a usable token.
  drive_folders: {
    cols: [
      { name: "id" }, { name: "entity_id" }, { name: "parent_id" }, { name: "name" },
      { name: "created_by" }, { name: "created_at" }, { name: "updated_at" }, { name: "trashed_at" },
    ],
    orderBy: "entity_id, name, id",
  },
  drive_files: {
    cols: [
      { name: "id" }, { name: "entity_id" }, { name: "folder_id" }, { name: "name" },
      { name: "storage_name" }, { name: "content_type" }, { name: "size_bytes", num: true },
      { name: "owner_id" }, { name: "owner_name" }, { name: "link_kind" }, { name: "link_id" },
      { name: "link_label" }, { name: "current_version", num: true }, { name: "created_at" },
      { name: "updated_at" }, { name: "trashed_at" },
      // Migration 0044 provider columns. Nullable so a backup taken
      // before Google/OneDrive linking existed still restores; rows
      // read back as Actus Drive files with no remote link.
      { name: "provider", nullable: true }, { name: "connection_id", nullable: true },
      { name: "remote_id", nullable: true }, { name: "remote_version", nullable: true },
      { name: "remote_modified_at", nullable: true }, { name: "web_url", nullable: true },
    ],
    orderBy: "entity_id, name, id",
  },
  // Drive connections (migration 0044): identity metadata only.
  // Token columns are deliberately absent from this spec, so a
  // backup can never carry them. Restored rows read as
  // needs_reauth (scrubBackupSecrets) until the owner reconnects,
  // which reuses the same connection id and revives linked files.
  drive_connections: {
    cols: [
      { name: "id" }, { name: "entity_id" }, { name: "provider" }, { name: "scope" },
      { name: "owner_user_id" }, { name: "owner_name" }, { name: "account_label" },
      { name: "state" }, { name: "sync_mode" }, { name: "root_folder_remote_id" },
      { name: "created_at" }, { name: "updated_at" },
    ],
    orderBy: "entity_id, provider, scope, owner_user_id",
  },
  // Drive provider policy (migration 0044).
  drive_provider_settings: {
    cols: [
      { name: "entity_id" }, { name: "google_enabled", num: true },
      { name: "microsoft_enabled", num: true }, { name: "updated_by" }, { name: "updated_at" },
    ],
    orderBy: "entity_id",
  },
  drive_file_versions: {
    cols: [
      { name: "id" }, { name: "file_id" }, { name: "entity_id" }, { name: "version", num: true },
      { name: "storage_name" }, { name: "content_type" }, { name: "size_bytes", num: true },
      { name: "uploaded_by" }, { name: "created_at" },
    ],
    orderBy: "file_id, version",
  },
  drive_shares: {
    cols: [
      { name: "id" }, { name: "file_id" }, { name: "entity_id" }, { name: "token_hash" },
      { name: "expires_at" }, { name: "created_by" }, { name: "created_at" },
      { name: "revoked_at" }, { name: "download_count", num: true },
    ],
    orderBy: "file_id, created_at, id",
  },
  drive_events: {
    cols: [
      { name: "id" }, { name: "entity_id" }, { name: "file_id" }, { name: "action" },
      { name: "actor" }, { name: "detail" }, { name: "created_at" },
    ],
    orderBy: "entity_id, created_at, id",
  },
  // Page visibility settings (Dec 10, 2026, constraint feature). A
  // restore carries the owner's settings with the rest of the install.
  page_visibility: {
    cols: [
      { name: "entity_id" },
      { name: "item_key" },
      { name: "subject_type" },
      { name: "subject_id" },
      { name: "visible", num: true },
      { name: "updated_at" },
    ],
    orderBy: "entity_id, item_key, subject_type, subject_id",
  },
  // Custom tabs and workspace modes (Dec 13, 2026, migration 0014).
  // A restore carries the tabs a user added and each entity starter
  // or full choice with the rest of the install.
  workspace_tabs: {
    cols: [
      { name: "id" },
      { name: "entity" },
      { name: "parent_key" },
      { name: "kind" },
      { name: "label" },
      { name: "icon" },
      { name: "target" },
      { name: "config", json: true },
      { name: "position", num: true },
      { name: "visible", num: true },
      { name: "created_by" },
      { name: "created_at" },
      { name: "updated_at" },
    ],
    orderBy: "entity, parent_key, position",
  },
  entity_workspace: {
    cols: [{ name: "entity" }, { name: "mode" }, { name: "updated_at" }],
    orderBy: "entity",
  },
  // Widget Library (migrations 0025, 0026, 0029; backup v2, audit
  // F23). Packages first, then installs pinned to a release, then
  // widget data, after the workspace tabs installs point at.
  // release_id and checksum are nullable in the spec so a backup
  // taken before migration 0029 still exports; validation fills
  // the defaults and revalidates every signature.
  widget_packages: {
    cols: [
      { name: "personal_owner", nullable: true }, { name: "audience", nullable: true },
      { name: "slug" }, { name: "version" }, { name: "manifest", json: true },
      { name: "signature" }, { name: "status" }, { name: "created_by" },
      { name: "created_at" }, { name: "tier" }, { name: "source_url" },
      { name: "owner_entity" }, { name: "review_note" },
      { name: "checks_json", json: true }, { name: "screenshots_json", json: true },
      { name: "release_id", nullable: true }, { name: "checksum", nullable: true },
    ],
    orderBy: "slug, owner_entity, version",
  },
  widget_installs: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "slug" }, { name: "version" },
      { name: "scope" }, { name: "owner_email" }, { name: "enabled", num: true },
      { name: "tab_id" }, { name: "installed_by" }, { name: "installed_at" },
      { name: "updated_at" }, { name: "tier", nullable: true },
      { name: "owner_entity", nullable: true }, { name: "release_id", nullable: true },
      { name: "checksum", nullable: true },
    ],
    orderBy: "entity, slug, scope, owner_email",
  },
  widget_data: {
    cols: [
      { name: "entity" }, { name: "slug" }, { name: "scope" },
      { name: "owner_email" }, { name: "key" }, { name: "value", json: true },
      { name: "updated_at" },
    ],
    orderBy: "entity, slug, scope, owner_email, key",
  },
  // Review C1/G2/G3 (migration 0031): personal layouts, the
  // record-create idempotency ledger, approval history, and
  // private widget drafts travel with the install.
  user_active_views: {
    cols: [
      { name: "entity" }, { name: "user_key" }, { name: "db_key" },
      { name: "view_id" }, { name: "updated_at" },
    ],
    orderBy: "entity, user_key, db_key",
  },
  user_layouts: {
    cols: [
      { name: "entity" }, { name: "user_key" },
      { name: "pinned_json", json: true }, { name: "updated_at" },
    ],
    orderBy: "entity, user_key",
  },
  widget_record_creates: {
    cols: [
      { name: "entity" }, { name: "install_id" }, { name: "idempotency_key" },
      { name: "db_key" }, { name: "record_id" }, { name: "created_by" },
      { name: "created_at" },
    ],
    orderBy: "entity, install_id, idempotency_key",
  },
  widget_approvals: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "slug" }, { name: "scope" },
      { name: "owner_email" }, { name: "order_id" }, { name: "order_title" },
      { name: "status" }, { name: "process_map_id" }, { name: "process_version_id" },
      { name: "run_id" }, { name: "requested_by" }, { name: "requested_at" },
      { name: "decided_by" }, { name: "decided_at" }, { name: "reason" },
      { name: "request_key" },
    ],
    orderBy: "entity, slug, requested_at",
  },
  widget_drafts: {
    cols: [
      { name: "entity" }, { name: "user_key" },
      { name: "manifest_json", json: true }, { name: "updated_at" },
    ],
    orderBy: "entity, user_key",
  },
  // Widget contract v2 (migration 0039): install bindings and
  // action receipts travel with the install they belong to.
  widget_install_bindings: {
    cols: [
      { name: "entity" }, { name: "install_id" }, { name: "binding_key" },
      { name: "source_db" }, { name: "config_json", json: true },
      { name: "revision", num: true }, { name: "updated_by" }, { name: "updated_at" },
    ],
    orderBy: "entity, install_id, binding_key",
  },
  widget_action_receipts: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "install_id" },
      { name: "release_id" }, { name: "action_id" }, { name: "idempotency_key" },
      { name: "status" }, { name: "result_json", json: true },
      { name: "revision", num: true }, { name: "actor" }, { name: "created_at" },
    ],
    orderBy: "entity, install_id, created_at",
  },
  // Team channels (Dec 13, 2026, migration 0015). A restore carries
  // channels, members, messages, reactions, and read state with the
  // rest of the install.
  team_channels: {
    cols: [
      { name: "id" },
      { name: "entity" },
      { name: "name" },
      { name: "topic" },
      { name: "description" },
      { name: "visibility" },
      { name: "archived", num: true },
      { name: "linked_kind" },
      { name: "linked_db_key" },
      { name: "linked_record_id" },
      { name: "linked_title" },
      { name: "created_by_id" },
      { name: "created_by_name" },
      { name: "created_at" },
      { name: "updated_at" },
    ],
    orderBy: "entity, name",
  },
  team_channel_members: {
    cols: [
      { name: "channel_id" },
      { name: "user_id" },
      { name: "user_name" },
      { name: "added_by" },
      { name: "added_at" },
    ],
    orderBy: "channel_id, user_name",
  },
  team_channel_messages: {
    cols: [
      { name: "id" },
      { name: "channel_id" },
      { name: "entity" },
      { name: "parent_id" },
      { name: "author_id" },
      { name: "author_name" },
      { name: "body" },
      { name: "mentions", json: true },
      { name: "edited_at", nullable: true },
      { name: "deleted_at", nullable: true },
      { name: "created_at" },
    ],
    orderBy: "channel_id, created_at",
  },
  team_channel_reactions: {
    cols: [
      { name: "message_id" },
      { name: "user_id" },
      { name: "user_name" },
      { name: "reaction" },
      { name: "created_at" },
    ],
    orderBy: "message_id, reaction, user_name",
  },
  team_channel_reads: {
    cols: [{ name: "channel_id" }, { name: "user_id" }, { name: "last_read_at" }],
    orderBy: "channel_id, user_id",
  },
  // Waitlist signups (Dec 13, 2026, migration 0016). A restore
  // carries the public waitlist with the rest of the install.
  waitlist_signups: {
    cols: [{ name: "id" }, { name: "email" }, { name: "source" }, { name: "page" }, { name: "referrer" }, { name: "utm_source" }, { name: "utm_medium" }, { name: "utm_campaign" }, { name: "created_at" }],
    orderBy: "created_at, email",
  },
  // Batch D portable templates (migration 0023): which templates a
  // business carries restores with the rest of the install.
  // Website builder approval queue (migration 0024).
  website_proposals: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "kind" }, { name: "title" },
      { name: "detail" }, { name: "status" }, { name: "page_id" },
      { name: "experiment_id" }, { name: "payload_json" }, { name: "created_by" },
      { name: "created_at" }, { name: "decided_by" }, { name: "decided_at" },
    ],
    orderBy: "entity, created_at",
  },
  template_installs: {
    cols: [
      { name: "entity" }, { name: "template_id" }, { name: "template_name" },
      { name: "template_version", num: true }, { name: "content_hash" },
      { name: "installed_by" }, { name: "installed_at" },
      { name: "last_installed_at" }, { name: "counts_json" },
    ],
    orderBy: "entity, template_id",
  },
  // Referral program foundation (migration 0033): partners,
  // referrals, and the commission ledger travel with the install.
  referral_partners: {
    cols: [{ name: "id" }, { name: "entity" }, { name: "name" }, { name: "email" }, { name: "code" }, { name: "status" }, { name: "created_at" }],
    orderBy: "entity, created_at",
  },
  referrals: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "partner_id" }, { name: "referred_name" },
      { name: "referred_email" }, { name: "plan" }, { name: "monthly_cents", num: true },
      { name: "status" }, { name: "started_at" }, { name: "ended_at" }, { name: "created_at" },
    ],
    orderBy: "entity, created_at",
  },
  referral_commissions: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "referral_id" }, { name: "partner_id" },
      { name: "period" }, { name: "plan_cents", num: true }, { name: "commission_cents", num: true },
      { name: "status" }, { name: "created_at" },
    ],
    orderBy: "entity, period",
  },
  // Accounting Reports and locations (migration 0035): named
  // locations, per-user location grants, and saved report card
  // layouts travel with the install. A backup taken before 0035
  // has none of the three; they read as empty in validateBackup.
  accounting_locations: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "name" }, { name: "status" },
      { name: "notes" }, { name: "created_at" }, { name: "updated_at" },
    ],
    orderBy: "entity, name",
  },
  location_access_grants: {
    cols: [
      { name: "entity" }, { name: "user_key" }, { name: "location_name" }, { name: "created_at" },
    ],
    orderBy: "entity, user_key, location_name",
  },
  accounting_report_layouts: {
    cols: [
      { name: "entity" }, { name: "user_key" },
      { name: "layout_json", json: true }, { name: "updated_at" },
    ],
    orderBy: "entity, user_key",
  },
  // Brand Kit (migration 0036): one brand board per business
  // travels with the install. A backup taken before 0036 has no
  // brand_kits; it reads as empty in validateBackup.
  brand_kits: {
    cols: [
      { name: "entity" }, { name: "data_json", json: true },
      { name: "created_at" }, { name: "updated_at" }, { name: "updated_by" },
    ],
    orderBy: "entity",
  },
  // Business roles + handoff (migration 0037): jobs, assignments,
  // their audit events, the transfer ledger, and the notification
  // outbox travel with the install. A backup taken before 0037 has
  // none of them; they read as empty in validateBackup.
  business_roles: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "name" }, { name: "description" },
      { name: "status" }, { name: "archived_at" }, { name: "created_by_id" },
      { name: "created_at" }, { name: "updated_at" }, { name: "revision", num: true },
    ],
    orderBy: "entity, name",
  },
  role_assignments: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "business_role_id" }, { name: "user_id" },
      { name: "kind" }, { name: "effective_from" }, { name: "effective_to" },
      { name: "allocation_percent", num: true }, { name: "reason" },
      { name: "created_by_id" }, { name: "created_at" }, { name: "ended_by_id" },
      { name: "ended_at" }, { name: "revision", num: true },
    ],
    orderBy: "entity, business_role_id, effective_from",
  },
  business_role_events: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "business_role_id" },
      { name: "assignment_id" }, { name: "event_type" }, { name: "actor_id" },
      { name: "detail_json", json: true }, { name: "created_at" },
    ],
    orderBy: "entity, created_at",
  },
  process_run_transfers: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "request_id" }, { name: "run_id" },
      { name: "node_id" }, { name: "step_id" }, { name: "visit_key" },
      { name: "from_user_id" }, { name: "destination_user_id" },
      { name: "destination_business_role_id" }, { name: "reason" }, { name: "status" },
      { name: "expected_revision", num: true }, { name: "resulting_revision", num: true },
      { name: "intent_hash" }, { name: "accept_by" }, { name: "created_by_id" },
      { name: "created_at" }, { name: "accepted_by_id" }, { name: "accepted_at" },
      { name: "escalated_at" },
    ],
    orderBy: "entity, created_at",
  },
  notification_outbox: {
    cols: [
      { name: "id" }, { name: "entity" }, { name: "recipient_user_id" }, { name: "kind" },
      { name: "subject" }, { name: "body" }, { name: "payload_json", json: true },
      { name: "status" }, { name: "dedupe_key" }, { name: "attempts", num: true },
      { name: "created_at" }, { name: "sent_at" },
    ],
    orderBy: "entity, created_at",
  },
  // Hosted lab H01-H08 (migration 0041): platform metadata only,
  // synthetic in lab. Pre-0041 backups read empty.
  hosted_installations: { cols: [{name:"id"},{name:"request_id"},{name:"state"},{name:"phase"},{name:"region"},{name:"release_digest"},{name:"schema_level",num:true},{name:"provider_refs_json"},{name:"owner_email"},{name:"synthetic",num:true},{name:"created_at"},{name:"updated_at"}], orderBy: "id" },
  hosted_support_grants: { cols: [{name:"id"},{name:"installation_id"},{name:"approver"},{name:"support_identity"},{name:"reason"},{name:"case_id"},{name:"resources_json"},{name:"actions_json"},{name:"approved_at"},{name:"expires_at"},{name:"revoked_at"}], orderBy: "installation_id, approved_at" },
  hosted_billing_events: { cols: [{name:"provider"},{name:"event_id"},{name:"type"},{name:"subscription_id"},{name:"installation_id"},{name:"plan"},{name:"invoice_id"},{name:"amount_cents",num:true},{name:"created_at"}], orderBy: "provider, event_id" },
  hosted_usage_events: { cols: [{name:"event_key"},{name:"installation_id"},{name:"metric"},{name:"quantity",num:true},{name:"unit"},{name:"period"},{name:"source"},{name:"correction_of"},{name:"created_at"}], orderBy: "installation_id, period, metric" },
  hosted_referral_accruals: { cols: [{name:"accrual_key"},{name:"subscription_id"},{name:"invoice_id"},{name:"invoice_line"},{name:"terms_version"},{name:"basis_cents",num:true},{name:"accrued_cents",num:true},{name:"status"},{name:"created_at"}], orderBy: "subscription_id, invoice_id" },
  hosted_pilot_decisions: { cols: [{name:"id"},{name:"decided_at"},{name:"decision"},{name:"evidence_json"},{name:"cost_per_installation_cents",num:true},{name:"decided_by"}], orderBy: "decided_at, id" },
  // AI request ledger (migration 0042): chat budget counts.
  // References only, never a key value, prompt, or reply.
  ai_request_log: { cols: [{name:"id"},{name:"entity"},{name:"kind"},{name:"provider"},{name:"provider_key_id"},{name:"model"},{name:"actor"},{name:"created_at"}], orderBy: "entity, created_at" },
};

function parseJsonColumn(value: unknown): unknown {
  if (value == null) return null;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function toDbValue(spec: ColSpec, value: unknown): string | number | null {
  if (value == null) return null;
  if (spec.json) return typeof value === "string" ? value : JSON.stringify(value);
  if (spec.num) return typeof value === "number" ? value : Number(value);
  return String(value);
}

function isMissingTableError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  if (e?.code === "42P01") return true; // Postgres: undefined_table
  return /relation .* does not exist|no such table/i.test(e?.message ?? "");
}

function isMissingColumnError(err: unknown): string | null {
  const e = err as { code?: string; message?: string };
  if (e?.code !== "42703" && !/column .* does not exist/i.test(e?.message ?? "")) return null;
  const m = /column "([^"]+)" does not exist/i.exec(e?.message ?? "");
  return m ? m[1] : null;
}

/**
 * Read one backed-up table, tolerating a missing import_history table.
 * A database that predates migration 0004 has no such table; export
 * and counts must still work there (the table reads as empty) instead
 * of crashing, because a pre-0004 install backs up first, migrates,
 * then restores. The same tolerance covers page_visibility (migration
 * 0007) and the AI section's ai_* tables (migration 0006): a database
 * that predates those migrations reads them as empty. The same
 * covers waitlist_signups (migration 0016) and the Drive tables
 * (migration 0043). Any other
 * missing table means the database is genuinely broken and still
 * fails loudly. Restore itself does NOT tolerate it (it deletes from
 * the table), so a restore onto a pre-migration database fails safely
 * and rolls back.
 *
 * A missing nullable column is tolerated the same way: a database
 * that predates migration 0008 has esign_envelopes without quote_id,
 * and export and counts must still work there (the column reads as
 * null) so the install can back up first, migrate, then restore.
 * A missing required column still fails loudly.
 */
async function selectTableRows(
  db: ActusDb,
  table: string,
  spec: TableSpec,
  ordered: boolean
): Promise<Record<string, unknown>[]> {
  const colList = spec.cols.map((c) => c.name).join(", ");
  const sql = ordered ? `SELECT ${colList} FROM ${table} ORDER BY ${spec.orderBy}` : `SELECT ${colList} FROM ${table}`;
  let rows: Record<string, unknown>[];
  try {
    rows = (await db.prepare(sql).all()) as Record<string, unknown>[];
  } catch (err) {
    if (table === "purchase_movements" && isMissingTableError(err)) return [];
    if ((table === "import_history" || table.startsWith("ai_") || table === "page_visibility" || table === "workspace_tabs" || table === "entity_workspace" || table === "user_active_views" || table === "user_layouts" || table === "user_home_preferences" || table === "waitlist_signups" || table.startsWith("team_channel") || table === "period_closes" || table === "payroll_originator_settings" || table === "recovery_rehearsals" || table.startsWith("constraint_") || table.startsWith("process_") || table === "ai_skill_versions" || table === "ai_step_proposals" || table === "template_installs" || table.startsWith("widget_") || table === "website_proposals" || table.startsWith("referral") || table.startsWith("drive_") || table === "stripe_refund_reconciliations") && isMissingTableError(err)) return [];
    // Accounting Reports tables (migration 0035) read as empty on
    // a database that predates them, the same tolerance as above.
    if ((table === "accounting_locations" || table === "location_access_grants" || table === "accounting_report_layouts" || table === "brand_kits" || table === "business_roles" || table === "role_assignments" || table === "business_role_events" || table === "process_run_transfers" || table === "notification_outbox" || table.startsWith("hosted_")) && isMissingTableError(err)) return [];
    // A column added by a later migration (quote_id, migration 0008)
    // does not exist yet on an older database: retry without it and
    // read it as null, so export and counts keep working there. Only
    // nullable columns are tolerated; a missing required column is a
    // genuinely broken database and still fails loudly.
    const missingColumn = isMissingColumnError(err);
    const missingSpec = missingColumn ? spec.cols.find((c) => c.name === missingColumn) : undefined;
    if (missingColumn && missingSpec?.nullable) {
      const reduced = { ...spec, cols: spec.cols.filter((c) => c.name !== missingColumn) };
      const partial = await selectTableRows(db, table, reduced, ordered);
      return partial.map((row) => ({ ...row, [missingColumn]: null }));
    }
    throw err;
  }
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const col of spec.cols) {
      // Outbox payloads are non-null TEXT. Preserve legacy scalar JSON
      // verbatim, including the literal string "null", across a restore.
      const parsed = col.json ? parseJsonColumn(row[col.name]) : (row[col.name] ?? null);
      const raw = table==="notification_outbox" && col.name==="payload_json" &&
        (parsed===null || typeof parsed!=="object") ? row[col.name] : parsed;
      // Postgres returns TIMESTAMPTZ columns as Date objects. A backup is
      // JSON, so export the ISO string, the same value a file round-trip
      // would produce; otherwise validateBackup (which rightly demands
      // text) refuses an in-process export/restore.
      out[col.name] = raw instanceof Date ? raw.toISOString() : raw;
    }
    return out;
  });
}

/** Blank credential values in a backup's tables, in place. */
export function scrubBackupSecrets(tables: Record<string, Record<string, unknown>[]>): void {
  for (const row of tables.seed_rows ?? []) {
    if (Array.isArray(row.cells)) {
      row.cells = scrubSecretSeedRows(String(row.db_key ?? ""), [row.cells as unknown[]])[0];
    }
  }
  for (const row of tables.esign_envelopes ?? []) {
    row.token = null;
    row.token_hash = null;
  }
  for (const row of tables.drive_connections ?? []) {
    // Identity only: a restored connection has no tokens, so it
    // must not claim to be connected.
    if (row.state === "connected" || row.state === "connecting") row.state = "needs_reauth";
    delete row.access_token_enc;
    delete row.refresh_token_enc;
    delete row.access_token_expires_at;
  }
  for (const row of tables.payroll_originator_settings ?? []) {
    row.routing_number = "";
  }
  for (const table of ["custom_values", "crm_records", "automation_runs", "esign_audit"]) {
    for (const row of tables[table] ?? []) {
      for (const [key, value] of Object.entries(row)) {
        if (typeof value === "string") row[key] = redactSecretText(value);
        else if (value && typeof value === "object") row[key] = JSON.parse(redactSecretText(JSON.stringify(value)));
      }
    }
  }
}

/** Dump every backed-up table. Deterministic order, so two backups of the same data match. */
export async function exportBackup(db: ActusDb): Promise<BackupData> {
  await migrateLegacyIntegrationSecrets(db);
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const [table, spec] of Object.entries(BACKUP_TABLES)) {
    tables[table] = await selectTableRows(db, table, spec, true);
  }
  scrubBackupSecrets(tables);
  return { version: BACKUP_VERSION, kind: "actus-backup", exportedAt: new Date().toISOString(), tables };
}

/** Full structural validation of an uploaded backup. Nothing is written until this passes. */
export function validateBackup(data: unknown): { ok: true; data: BackupData } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, errors: ["Backup file is not a JSON object"] };
  }
  const obj = data as Record<string, unknown>;
  if (obj.kind !== "actus-backup") errors.push('Not an Actus backup (missing kind "actus-backup")');
  const legacyPreWidget = obj.version === LEGACY_BACKUP_VERSION;
  if (obj.version !== BACKUP_VERSION && !legacyPreWidget) {
    errors.push(`Unsupported backup version ${String(obj.version)} (expected ${BACKUP_VERSION}, or legacy ${LEGACY_BACKUP_VERSION})`);
  }
  if (typeof obj.exportedAt !== "string" || obj.exportedAt === "") errors.push("Backup is missing its export date");
  if (typeof obj.tables !== "object" || obj.tables === null || Array.isArray(obj.tables)) {
    errors.push("Backup is missing its tables");
    return { ok: false, errors };
  }
  const tables = obj.tables as Record<string, unknown>;
  for (const name of Object.keys(tables)) {
    if (!BACKUP_TABLES[name]) errors.push(`Unexpected table "${name}" in backup`);
  }
  for (const [name, spec] of Object.entries(BACKUP_TABLES)) {
    const rows = tables[name];
    if (rows === undefined) {
      // A v1 backup predates widgets (audit F23): the omission is
      // explicit, the tables read as empty, and restoring removes
      // the target install's widgets with a warning first. Every
      // other missing table, and any missing table in a v2 file,
      // is refused.
      if (legacyPreWidget && name.startsWith("widget_")) {
        tables[name] = [];
        continue;
      }
      // A backup taken before migrations 0031-0033 has none of the
      // tables those migrations introduced; they read as empty,
      // like the pre-widget tables above, in v2 and legacy v1
      // files alike (Codex PR46: only the trigger tables were
      // normalized, so pre-upgrade backups failed validation).
      if ([
        "process_workflow_triggers", "process_trigger_events",
        "user_active_views", "user_layouts", "user_home_preferences",
        "widget_record_creates", "widget_approvals", "widget_drafts",
        "widget_install_bindings", "widget_action_receipts",
        "referral_partners", "referrals", "referral_commissions",
        // Migration 0034 (process design archive), 0035 (locations,
        // grants, report layouts), and 0036 (brand kits): a backup
        // taken before any of them has none of these tables. They
        // read as empty here, and restoreWarnings names the loss
        // when the current install has rows the backup lacks, so
        // restoring an older backup is never a silent wipe of the
        // newer tables (security review highs 1 and 11).
        "process_design_archive",
        "accounting_locations", "location_access_grants", "accounting_report_layouts", "brand_kits",
        // Migration 0037 (business roles and handoff) likewise.
        "business_roles", "role_assignments", "business_role_events",
        "process_run_transfers", "notification_outbox",
        "hosted_installations", "hosted_support_grants", "hosted_billing_events",
        "hosted_usage_events", "hosted_referral_accruals", "hosted_pilot_decisions",
        // Migration 0042 (AI request ledger) likewise.
        "ai_request_log",
        // Migration 0043 (Actus Drive) likewise.
        "drive_folders", "drive_files", "drive_file_versions", "drive_shares", "drive_events",
        // Migration 0044 (Drive providers) likewise.
        "drive_connections", "drive_provider_settings",
        // Refund reconciliation (migration 0045) likewise.
        "stripe_refund_reconciliations", "purchase_movements",
      ].includes(name)) {
        tables[name] = [];
        continue;
      }
      errors.push(`Backup is missing table "${name}"`);
      continue;
    }
    if (!Array.isArray(rows)) {
      errors.push(`Table "${name}" is not a list`);
      continue;
    }
    rows.forEach((row, i) => {
      if (typeof row !== "object" || row === null || Array.isArray(row)) {
        errors.push(`Table "${name}" row ${i + 1} is not an object`);
        return;
      }
      const r = row as Record<string, unknown>;
      for (const key of Object.keys(r)) {
        if (!spec.cols.some((c) => c.name === key)) errors.push(`Table "${name}" row ${i + 1} has unexpected column "${key}"`);
      }
      for (const col of spec.cols) {
        const v = r[col.name];
        if (v === undefined) {
          // A backup taken before a nullable column existed restores
          // with that column empty, so older backups stay usable
          // after a migration adds columns.
          if (col.nullable) {
            // Columns the database keeps non-null with a default
            // restore to that default in place of null.
            r[col.name] =
              name === "esign_envelopes" && col.name === "entity"
                ? "Entity 1"
                : name === "esign_envelopes" && col.name === "reminder_count"
                  ? 0
                  : name === "ai_settings" && col.name === "chat_widget_enabled"
                    ? 1
                    : name === "drive_files" && col.name === "provider"
                      ? "actus"
                      : name === "drive_files"
                        ? ""
                  : name.startsWith("widget_")
                    ? ""
                    : null;
            continue;
          }
          errors.push(`Table "${name}" row ${i + 1} is missing column "${col.name}"`);
          continue;
        }
        if (v === null) {
          if (!col.nullable) errors.push(`Table "${name}" row ${i + 1} has null in required column "${col.name}"`);
          else if (name.startsWith("widget_") || name.startsWith("process_")) r[col.name] = "";
          else if (name === "drive_files") r[col.name] = col.name === "provider" ? "actus" : "";
          continue;
        }
        if (col.num && typeof v !== "number") errors.push(`Table "${name}" row ${i + 1} column "${col.name}" must be a number`);
        if (!col.num && !col.json && typeof v !== "string")
          errors.push(`Table "${name}" row ${i + 1} column "${col.name}" must be text`);
      }
    });
  }
  if (errors.length === 0) validateWidgetBackupTables(tables, errors);
  if (errors.length > 0) return { ok: false, errors };
  const out = data as BackupData;
  if (legacyPreWidget) out.legacyPreWidget = true;
  return { ok: true, data: out };
}

/**
 * Revalidate the widget tables in a backup (audit F23): every
 * package manifest is well formed, its signature verifies under
 * the deployment signing key (or the previous key during a
 * rotation), and its stored checksum and release id agree with
 * the manifest. Every install references a package in the file or
 * a built-in core release, at the exact version and owner scope,
 * so a clean restore brings back the same owner, entry, and
 * version, disabled installs included, and nothing unrelated.
 */
function validateWidgetBackupTables(
  tables: Record<string, unknown>,
  errors: string[]
): void {
  const packages = (tables.widget_packages ?? []) as Record<string, unknown>[];
  const installs = (tables.widget_installs ?? []) as Record<string, unknown>[];
  const dataRows = (tables.widget_data ?? []) as Record<string, unknown>[];
  const releaseKeys = new Set<string>();
  const byIdentity = new Map<string, { checksum: string; releaseId: string }>();
  for (const builtin of BUILTIN_WIDGETS) {
    byIdentity.set(`${builtin.slug}@${builtin.version}#`, {
      checksum: manifestChecksumFull(builtin),
      releaseId: widgetReleaseId(builtin, ""),
    });
  }
  packages.forEach((row, i) => {
    const label = `Widget package row ${i + 1} (${String(row.slug)} ${String(row.version)})`;
    const manifestRaw = typeof row.manifest === "string"
      ? (() => { try { return JSON.parse(row.manifest as string) as unknown; } catch { return null; } })()
      : row.manifest;
    const checked = validateManifest(manifestRaw);
    if (!checked.ok) {
      errors.push(`${label} has an invalid manifest: ${checked.errors.join(" ")}`);
      return;
    }
    const manifest: WidgetManifest = checked.manifest;
    if (manifest.slug !== row.slug || manifest.version !== row.version) {
      errors.push(`${label} does not match its manifest slug and version.`);
      return;
    }
    const tier = String(row.tier || "community");
    const ownerEntity = String(row.owner_entity || "");
    if (!["core", "community", "private"].includes(tier)) {
      errors.push(`${label} has unknown tier "${tier}".`);
    }
    if (tier === "private" && !ownerEntity) {
      errors.push(`${label} is private but names no owning business.`);
    }
    if (tier !== "private" && ownerEntity) {
      errors.push(`${label} is a library release but names an owning business.`);
    }
    if (!["approved", "pending-review", "rejected", "changes-requested", "private"].includes(String(row.status))) {
      errors.push(`${label} has unknown status "${String(row.status)}".`);
    }
    try {
      if (!verifyManifestSignature(manifest, String(row.signature || ""))) {
        errors.push(`${label} failed signature verification. The backup may be tampered, or it was signed with a different widget signing key.`);
        return;
      }
    } catch (err) {
      if (err instanceof WidgetSigningKeyError) {
        errors.push(err.message);
        return;
      }
      throw err;
    }
    const checksum = manifestChecksumFull(manifest);
    if (row.checksum && row.checksum !== checksum) {
      errors.push(`${label} checksum does not match its manifest.`);
      return;
    }
    const releaseId = widgetReleaseId(manifest, ownerEntity);
    if (row.release_id && row.release_id !== releaseId) {
      errors.push(`${label} release id does not match its manifest.`);
      return;
    }
    const identity = `${manifest.slug}@${manifest.version}#${ownerEntity}`;
    if (releaseKeys.has(identity)) {
      errors.push(`${label} duplicates another release with the same slug, version, and owner scope.`);
      return;
    }
    releaseKeys.add(identity);
    byIdentity.set(identity, { checksum, releaseId });
  });
  installs.forEach((row, i) => {
    const label = `Widget install row ${i + 1} (${String(row.slug)} ${String(row.version)} in ${String(row.entity)})`;
    if (!["business", "user"].includes(String(row.scope))) {
      errors.push(`${label} has unknown scope "${String(row.scope)}".`);
    }
    if (row.scope === "user" && !String(row.owner_email || "")) {
      errors.push(`${label} is a personal install with no owner.`);
    }
    if (row.scope === "business" && String(row.owner_email || "")) {
      errors.push(`${label} is a business install but names a personal owner.`);
    }
    const identity = `${String(row.slug)}@${String(row.version)}#${String(row.owner_entity || "")}`;
    const release = byIdentity.get(identity);
    if (!release) {
      errors.push(`${label} references a widget release that is not in the backup.`);
      return;
    }
    if (row.checksum && row.checksum !== release.checksum) {
      errors.push(`${label} checksum does not match its release.`);
    }
    if (row.release_id && row.release_id !== release.releaseId) {
      errors.push(`${label} release id does not match its release.`);
    }
  });
  dataRows.forEach((row, i) => {
    if (!["business", "user"].includes(String(row.scope))) {
      errors.push(`Widget data row ${i + 1} has unknown scope "${String(row.scope)}".`);
    }
    if (row.scope === "user" && !String(row.owner_email || "")) {
      errors.push(`Widget data row ${i + 1} is personal data with no owner.`);
    }
  });
}

export type BackupCounts = {
  databases: number;
  seedRows: number;
  crmRecords: number;
  auditEntries: number;
  entities: string[];
  views: number;
  importHistory: number;
  widgetPackages: number;
  widgetInstalls: number;
  widgetData: number;
  /** Rows in the tables migrations 0034-0036 added. An older backup
   *  reads them as zero, which restoreWarnings turns into a named
   *  loss warning instead of a silent wipe. */
  processDesignArchive: number;
  accountingLocations: number;
  locationAccessGrants: number;
  accountingReportLayouts: number;
  brandKits: number;
  businessRoles: number;
  roleAssignments: number;
  processRunTransfers: number;
  /** Stock movement ledger (0047) and pending Stripe refund
   *  reconciliations (0045/0046). Older backups read them as
   *  zero, which restoreWarnings names instead of silently
   *  wiping the current rows on restore. */
  purchaseMovements: number;
  stripeRefundReconciliations: number;
  totalRows: number;
};

function countsFromTables(tables: Record<string, Record<string, unknown>[]>): BackupCounts {
  const seedDbs = tables.seed_dbs ?? [];
  const seedRows = tables.seed_rows ?? [];
  const crm = tables.crm_records ?? [];
  const entities = seedRows
    .filter((r) => r.db_key === "users:entities")
    .map((r) => {
      const cells = r.cells as unknown[];
      return Array.isArray(cells) && cells.length > 1 ? String(cells[1]) : "";
    })
    .filter(Boolean);
  let total = 0;
  for (const rows of Object.values(tables)) total += rows.length;
  return {
    databases: seedDbs.length,
    seedRows: seedRows.length,
    crmRecords: crm.length,
    auditEntries: seedRows.filter((r) => r.db_key === "users:audit-trail").length,
    entities,
    views: (tables.views ?? []).length,
    importHistory: (tables.import_history ?? []).length,
    widgetPackages: (tables.widget_packages ?? []).length,
    widgetInstalls: (tables.widget_installs ?? []).length,
    widgetData: (tables.widget_data ?? []).length,
    processDesignArchive: (tables.process_design_archive ?? []).length,
    accountingLocations: (tables.accounting_locations ?? []).length,
    locationAccessGrants: (tables.location_access_grants ?? []).length,
    accountingReportLayouts: (tables.accounting_report_layouts ?? []).length,
    brandKits: (tables.brand_kits ?? []).length,
    businessRoles: (tables.business_roles ?? []).length,
    roleAssignments: (tables.role_assignments ?? []).length,
    processRunTransfers: (tables.process_run_transfers ?? []).length,
    purchaseMovements: (tables.purchase_movements ?? []).length,
    stripeRefundReconciliations: (tables.stripe_refund_reconciliations ?? []).length,
    totalRows: total,
  };
}

export function backupCounts(data: BackupData): BackupCounts {
  return countsFromTables(data.tables);
}

export async function currentCounts(db: ActusDb): Promise<BackupCounts> {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const name of Object.keys(BACKUP_TABLES)) {
    tables[name] = await selectTableRows(db, name, BACKUP_TABLES[name], false);
  }
  return countsFromTables(tables);
}

/**
 * Warnings when a backup does not match the install. A restore with
 * warnings needs an explicit acknowledgment; it is never silent.
 * Entity loss is called out by name, because a Demo-only backup
 * restored onto a private install would wipe Entity 2 and its BPIC
 * workspace.
 */
export function restoreWarnings(current: BackupCounts, backup: BackupCounts): string[] {
  const warnings: string[] = [];
  for (const entity of current.entities) {
    if (!backup.entities.includes(entity)) {
      warnings.push(`Backup does not include ${entity}. Restoring will remove ${entity} and its workspace data.`);
    }
  }
  for (const entity of backup.entities) {
    if (!current.entities.includes(entity)) {
      warnings.push(`Backup includes ${entity}, which this install does not have. Restoring will add it.`);
    }
  }
  if (backup.databases < current.databases) {
    warnings.push(
      `Backup has ${backup.databases} databases; this install has ${current.databases}. Restoring will remove ${current.databases - backup.databases} databases.`
    );
  } else if (backup.databases > current.databases) {
    warnings.push(
      `Backup has ${backup.databases} databases; this install has ${current.databases}. Restoring will add ${backup.databases - current.databases} databases.`
    );
  }
  if (backup.crmRecords < current.crmRecords) {
    warnings.push(
      `Backup has ${backup.crmRecords} CRM records; this install has ${current.crmRecords}. Restoring will remove ${current.crmRecords - backup.crmRecords} records.`
    );
  }
  if (backup.seedRows < current.seedRows) {
    warnings.push(
      `Backup has ${backup.seedRows} seeded rows; this install has ${current.seedRows}. Restoring will remove ${current.seedRows - backup.seedRows} rows.`
    );
  }
  if (current.widgetInstalls > 0 && backup.widgetInstalls === 0) {
    warnings.push(
      `Backup has no widget installs (it may predate widgets); this install has ${current.widgetInstalls}. ` +
        `Restoring will remove those widgets, their tabs, and their saved data.`
    );
  } else if (backup.widgetInstalls < current.widgetInstalls) {
    warnings.push(
      `Backup has ${backup.widgetInstalls} widget installs; this install has ${current.widgetInstalls}. Restoring will remove ${current.widgetInstalls - backup.widgetInstalls} widget installs.`
    );
  }
  if (current.widgetData > 0 && backup.widgetData === 0 && backup.widgetInstalls > 0) {
    warnings.push(
      `Backup has widget installs but no widget data; this install has ${current.widgetData} widget data rows. Restoring will remove that saved widget data.`
    );
  }
  // Tables migrations 0034-0036 added: an older backup has none of
  // them, and restore deletes before inserting, so any rows here
  // would vanish. Name each loss so the acknowledgment covers it.
  const newerTables: [keyof BackupCounts, string][] = [
    ["processDesignArchive", "archived legacy process designs"],
    ["accountingLocations", "accounting locations"],
    ["locationAccessGrants", "location access grants"],
    ["accountingReportLayouts", "saved report layouts"],
    ["brandKits", "brand kits"],
    ["businessRoles", "business roles"],
    ["roleAssignments", "business role assignments"],
    ["processRunTransfers", "handoff transfers"],
    ["purchaseMovements", "purchase stock movements"],
    ["stripeRefundReconciliations", "pending Stripe refund reconciliations"],
  ];
  for (const [key, label] of newerTables) {
    const have = Number(current[key] ?? 0);
    const incoming = Number(backup[key] ?? 0);
    if (incoming < have) {
      warnings.push(
        incoming === 0
          ? `Backup has no ${label} (it may predate them); this install has ${have}. Restoring will remove ${have === 1 ? "it" : `all ${have}`}.`
          : `Backup has ${incoming} ${label}; this install has ${have}. Restoring will remove ${have - incoming}.`
      );
    }
  }
  return warnings;
}

/**
 * Replace every backed-up table with the backup's rows, in one transaction.
 * The file is validated in full before anything is deleted: a backup that
 * is missing a table (or has any other structural problem) is refused
 * outright, instead of the restore silently wiping the tables it does
 * not mention. The route validates first too; this is the second line
 * of defence for any other caller.
 */
// Exact rows installed by migrations 0005, 0035 and 0036. A renamed
// location, customized brand or additional column must block replacement.
function migrationDefault(table:string,row:Record<string,unknown>){
  if(table==="hidden_cols")return Object.keys(row).length===2 && row.db_key==="users:audit-trail" && row.col_id==="c4";
  if(row.entity!=="Entity 1" || row.created_at!=="" || row.updated_at!=="")return false;
  if(table==="accounting_locations")return Object.keys(row).length===7 && row.status==="Active" && row.notes==="" &&
    ((row.id==="loc-entity-1-fort-mill" && row.name==="Fort Mill") || (row.id==="loc-entity-1-remote" && row.name==="Remote"));
  return table==="brand_kits" && Object.keys(row).length===5 && row.updated_by==="" && typeof row.data_json==="string" &&
    createHash("sha256").update(row.data_json).digest("hex")==="901e5503945eadfad92e68f0ca999e10f00fc837a39b1955f541fd56cc9451ec";
}

export async function restoreBackup(db: ActusDb, data: BackupData, blankOnly = false): Promise<void> {
  const checked = validateBackup(data);
  if (!checked.ok) {
    throw new Error("Refusing to restore an invalid backup: " + checked.errors.join("; "));
  }
  scrubBackupSecrets(data.tables);
  await db.exec("BEGIN");
  try {
    // Dependency order (audit F23): delete in reverse table order
    // (widget data, installs, packages, then tabs and the rest),
    // insert in forward order, all in one transaction.
    const entries = Object.entries(BACKUP_TABLES);
    if(blankOnly){
      // Hold all target tables through the restore, including the gap between
      // the operator's initial blank check and the first replacement write.
      await db.exec("LOCK TABLE "+entries.map(([name])=>name).join(", ")+" IN SHARE ROW EXCLUSIVE MODE");
      for(const [table] of entries){
        const rows=await db.prepare("SELECT * FROM "+table+" LIMIT 3").all<Record<string,unknown>>();
        if(rows.length>2 || rows.some(row=>!migrationDefault(table,row)))
          throw Error("Rehearsal requires a blank target. Found existing rows in "+table+".");
      }
    }
    for (const [table] of [...entries].reverse()) {
      await db.prepare(`DELETE FROM ${table}`).run();
    }
    for (const [table, spec] of entries) {
      const colList = spec.cols.map((c) => c.name).join(", ");
      const placeholders = spec.cols.map(() => "?").join(", ");
      const insert = db.prepare(`INSERT INTO ${table} (${colList}) VALUES (${placeholders})`);
      for (const row of data.tables[table] ?? []) {
        await insert.run(...spec.cols.map((c) => toDbValue(c, row[c.name])));
      }
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
}

// Backup recording (Dec 11, 2026, Batch 5).
//
// The Dec 10 audit found /backup saying the last backup was Dec 7
// while the Backup and retention table's latest row was Dec 8, and the
// page's own text contradicted itself about whether downloads are
// recorded at all. Downloads were logged to the audit trail but never
// written to the table, so the two sources drifted. Every download is
// now recorded as a row in databases:backup-and-retention, and that
// table is the single source of truth for the last backup:
// latestBackup reads its latest When, and /backup shows that date.
export const BACKUP_RETENTION_DB = "databases:backup-and-retention";

export function formatBackupSize(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(1) + " GB";
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
  return n + " B";
}

/**
 * Record a backup download in Backup and retention. Best effort by
 * design: the caller wraps this in try/catch so a recording failure
 * can never break the download itself.
 */
export async function recordBackupDownload(
  db: ActusDb,
  opts: { name: string; sizeBytes: number; actor?: string }
): Promise<void> {
  const id = "bk-dl-" + Date.now().toString(36) + "-" + randomBytes(3).toString("hex");
  const cells = [id, opts.name, "Download", formatBackupSize(opts.sizeBytes), localToday()];
  const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(
    BACKUP_RETENTION_DB
  )) as { m: number };
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
    .run(BACKUP_RETENTION_DB, id, JSON.stringify(cells), pos.m + 1);
  await insertMeta(db, BACKUP_RETENTION_DB, id, localToday(), opts.actor || "Ron Burgundy");
}

export type LatestBackup = { name: string; location: string; size: string; when: string };

/** The most recent backup in Backup and retention, by When (ties go to the last row). */
export async function latestBackup(db: ActusDb): Promise<LatestBackup | null> {
  const rows = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(BACKUP_RETENTION_DB)) as { cells: string }[];
  let best: LatestBackup | null = null;
  for (const r of rows) {
    const cells = JSON.parse(r.cells) as unknown[];
    const when = String(cells[4] || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(when)) continue;
    if (!best || when >= best.when) {
      best = { name: String(cells[1] || ""), location: String(cells[2] || ""), size: String(cells[3] || ""), when };
    }
  }
  return best;
}
