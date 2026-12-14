-- Batch B constraints centerpiece (Dec 14, 2026, scorecard IDs 21 to 30).
-- Stage meaning mappings per business, constraint experiments with a
-- retained baseline, and owner-confirmed verdict overrides.
-- Idempotent; the doctor applies pending migrations.

CREATE TABLE IF NOT EXISTS constraint_stage_meanings (
  entity TEXT NOT NULL,
  source TEXT NOT NULL,
  stage_key TEXT NOT NULL,
  stage_label TEXT NOT NULL,
  meaning TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, source, stage_key)
);

CREATE TABLE IF NOT EXISTS constraint_experiments (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  title TEXT NOT NULL,
  side TEXT NOT NULL DEFAULT '',
  bottleneck_stage TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL DEFAULT '',
  target_metric TEXT NOT NULL DEFAULT '',
  target_value DOUBLE PRECISION NOT NULL DEFAULT 0,
  baseline_value DOUBLE PRECISION NOT NULL DEFAULT 0,
  baseline_detail TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active',
  review_date TEXT NOT NULL DEFAULT '',
  intervention TEXT NOT NULL DEFAULT '',
  result_value DOUBLE PRECISION,
  result_note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  completed_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS constraint_experiments_entity_idx ON constraint_experiments (entity, created_at);

CREATE TABLE IF NOT EXISTS constraint_verdict_overrides (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  verdict TEXT NOT NULL,
  cause TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '',
  review_date TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS constraint_verdict_overrides_entity_idx ON constraint_verdict_overrides (entity, active);
