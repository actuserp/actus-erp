-- Review B1-B6 workflow fixes (Dec 16, 2026).
-- Stable actor ids on runs, step events, and SOP acks (B4/B5), plus
-- the typed trigger contract and its processed-event ledger (B6):
-- one row per (trigger, event) is what makes a duplicate form event
-- start nothing and a Paused suppression stick on replay.
-- Idempotent; doctor-applied.

ALTER TABLE process_runs ADD COLUMN IF NOT EXISTS started_by_id TEXT NOT NULL DEFAULT '';
ALTER TABLE process_runs ADD COLUMN IF NOT EXISTS workflow_id TEXT NOT NULL DEFAULT '';
ALTER TABLE process_runs ADD COLUMN IF NOT EXISTS trigger_id TEXT NOT NULL DEFAULT '';
ALTER TABLE process_step_events ADD COLUMN IF NOT EXISTS actor_id TEXT NOT NULL DEFAULT '';
ALTER TABLE process_sop_acks ADD COLUMN IF NOT EXISTS person_id TEXT NOT NULL DEFAULT '';
ALTER TABLE process_sop_acks ADD COLUMN IF NOT EXISTS person_name TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS process_workflow_triggers (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, workflow_id TEXT NOT NULL,
  map_id TEXT NOT NULL DEFAULT '', event_type TEXT NOT NULL DEFAULT 'manual',
  source_id TEXT NOT NULL DEFAULT '', filter_json TEXT NOT NULL DEFAULT '{}',
  version_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Paused',
  created_by_id TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, workflow_id)
);
CREATE TABLE IF NOT EXISTS process_trigger_events (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, trigger_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL DEFAULT '', event_id TEXT NOT NULL,
  source_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '',
  run_id TEXT NOT NULL DEFAULT '', payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, trigger_id, event_id)
);
CREATE INDEX IF NOT EXISTS process_trigger_events_entity_idx
  ON process_trigger_events (entity, created_at);
