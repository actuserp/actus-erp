-- Batch A P0 production readiness (Dec 14, 2026).
-- Map revisions for stale-edit rejection, period closes by business,
-- payroll originator settings with a bank-test gate, and recovery
-- rehearsal records. MCP also defaults off for new settings rows.
-- Idempotent; the doctor applies pending migrations.

ALTER TABLE process_maps ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS period_closes (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'closed',
  closed_by TEXT NOT NULL DEFAULT '',
  closed_at TEXT NOT NULL DEFAULT '',
  reopened_by TEXT NOT NULL DEFAULT '',
  reopened_at TEXT NOT NULL DEFAULT '',
  reopen_reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS period_closes_entity_idx ON period_closes (entity, period_start, period_end);

CREATE TABLE IF NOT EXISTS payroll_originator_settings (
  entity TEXT PRIMARY KEY,
  routing_number TEXT NOT NULL DEFAULT '',
  company_id TEXT NOT NULL DEFAULT '',
  bank_name TEXT NOT NULL DEFAULT '',
  bank_test_verified_at TEXT NOT NULL DEFAULT '',
  bank_test_verified_by TEXT NOT NULL DEFAULT '',
  provider_name TEXT NOT NULL DEFAULT '',
  provider_reviewed_at TEXT NOT NULL DEFAULT '',
  provider_reviewed_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS recovery_rehearsals (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',
  detail TEXT NOT NULL DEFAULT '{}'
);

-- New AI settings rows start with MCP off. Existing rows keep the
-- choice an admin already made; a company with no row is off in code.
ALTER TABLE ai_settings ALTER COLUMN mcp_enabled SET DEFAULT 0;
