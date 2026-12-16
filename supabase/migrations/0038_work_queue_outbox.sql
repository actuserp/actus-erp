-- R03/R04/R05 (Dec 16, 2026): work-queue home preference, typed
-- trigger sources, and the transactional event outbox.
--
-- The work queue itself is a projection over process_runs,
-- process_versions, and process_step_events, so it needs no table.
-- What persists here: one person's home preference per business
-- (process tree for operations leads by default, My Day otherwise,
-- saved choice wins), the trigger's previous version and paused
-- reason, immutable source events, their deliveries under bounded
-- leases, and the delivery audit trail. Idempotent; doctor-applied.

CREATE TABLE IF NOT EXISTS user_home_preferences (
  entity TEXT NOT NULL,
  user_key TEXT NOT NULL,
  home TEXT NOT NULL DEFAULT 'my-day',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, user_key)
);

ALTER TABLE process_workflow_triggers
  ADD COLUMN IF NOT EXISTS previous_version_id TEXT NOT NULL DEFAULT '';
ALTER TABLE process_workflow_triggers
  ADD COLUMN IF NOT EXISTS paused_reason TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS event_outbox (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  source_key TEXT NOT NULL,
  source_id TEXT NOT NULL DEFAULT '',
  record_db_key TEXT NOT NULL,
  record_id TEXT NOT NULL,
  record_revision TEXT NOT NULL,
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  origin TEXT NOT NULL DEFAULT '',
  origin_trigger_id TEXT NOT NULL DEFAULT '',
  causation_depth INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, source_key)
);
CREATE INDEX IF NOT EXISTS event_outbox_entity_idx
  ON event_outbox (entity, occurred_at);

CREATE TABLE IF NOT EXISTS event_deliveries (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  trigger_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL DEFAULT '',
  source_event_id TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'auto',
  origin_key TEXT NOT NULL DEFAULT 'auto',
  rerun_of TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL DEFAULT '',
  lease_owner TEXT NOT NULL DEFAULT '',
  lease_expires_at TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  paused_reason TEXT NOT NULL DEFAULT '',
  run_id TEXT NOT NULL DEFAULT '',
  replay_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  delivered_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, trigger_id, source_event_id, origin_key)
);
CREATE INDEX IF NOT EXISTS event_deliveries_claim_idx
  ON event_deliveries (status, next_attempt_at, lease_expires_at);
CREATE INDEX IF NOT EXISTS event_deliveries_workflow_idx
  ON event_deliveries (entity, workflow_id, created_at);

CREATE TABLE IF NOT EXISTS event_delivery_audit (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS event_delivery_audit_delivery_idx
  ON event_delivery_audit (delivery_id, created_at);

-- Source events are immutable: deliveries carry every state change,
-- the event row itself never updates and never deletes.
CREATE OR REPLACE FUNCTION event_outbox_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'event_outbox rows are immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS event_outbox_no_update ON event_outbox;
CREATE TRIGGER event_outbox_no_update
  BEFORE UPDATE OR DELETE ON event_outbox
  FOR EACH ROW EXECUTE FUNCTION event_outbox_immutable();
