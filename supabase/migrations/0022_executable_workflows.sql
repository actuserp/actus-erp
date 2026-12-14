-- Batch C executable workflows + AI step (Dec 14, 2026, IDs 13-20,32,33,36,38).
-- Immutable published process versions, runs bound to a job/order,
-- step events, SOP acknowledgments, skill versions, AI proposals,
-- and the recorded chosen design alternative. Idempotent; doctor-applied.

CREATE TABLE IF NOT EXISTS process_versions (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, map_id TEXT NOT NULL,
  phase TEXT NOT NULL, version_no INTEGER NOT NULL,
  graph_json TEXT NOT NULL, graph_hash TEXT NOT NULL,
  published_by TEXT NOT NULL DEFAULT '', published_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, map_id, phase, version_no)
);
CREATE TABLE IF NOT EXISTS process_design_choices (
  entity TEXT NOT NULL, map_id TEXT NOT NULL, chosen_phase TEXT NOT NULL,
  chosen_by TEXT NOT NULL DEFAULT '', chosen_at TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', PRIMARY KEY (entity, map_id)
);
CREATE TABLE IF NOT EXISTS process_runs (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, version_id TEXT NOT NULL,
  map_id TEXT NOT NULL, linked_db_key TEXT NOT NULL DEFAULT '',
  linked_record_id TEXT NOT NULL DEFAULT '', linked_title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running', current_node_id TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL, started_by TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL DEFAULT '', completed_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, idempotency_key)
);
CREATE INDEX IF NOT EXISTS process_runs_entity_idx ON process_runs (entity, started_at);
CREATE TABLE IF NOT EXISTS process_step_events (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, entity TEXT NOT NULL,
  node_id TEXT NOT NULL DEFAULT '', step_id TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL, actor TEXT NOT NULL DEFAULT '',
  queue TEXT NOT NULL DEFAULT '', assigned_role TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT '', UNIQUE (run_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS process_step_events_run_idx ON process_step_events (run_id, created_at);
CREATE TABLE IF NOT EXISTS process_sop_acks (
  entity TEXT NOT NULL, sop_id TEXT NOT NULL, sop_version TEXT NOT NULL,
  person TEXT NOT NULL, acked_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, sop_id, sop_version, person)
);
CREATE TABLE IF NOT EXISTS ai_skill_versions (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, skill_id TEXT NOT NULL,
  version_no INTEGER NOT NULL, snapshot_json TEXT NOT NULL,
  examples_json TEXT NOT NULL DEFAULT '[]', approved INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, skill_id, version_no)
);
CREATE TABLE IF NOT EXISTS ai_step_proposals (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, run_id TEXT NOT NULL DEFAULT '',
  node_id TEXT NOT NULL DEFAULT '', step_id TEXT NOT NULL DEFAULT '',
  skill_id TEXT NOT NULL DEFAULT '', skill_version INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL DEFAULT '', before_text TEXT NOT NULL DEFAULT '',
  after_text TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
  reviewer TEXT NOT NULL DEFAULT '', expires_at TEXT NOT NULL DEFAULT '',
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  minutes_saved DOUBLE PRECISION NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '', idempotency_key TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '',
  decided_at TEXT NOT NULL DEFAULT '', UNIQUE (entity, idempotency_key)
);
CREATE INDEX IF NOT EXISTS ai_step_proposals_entity_idx ON ai_step_proposals (entity, created_at);
