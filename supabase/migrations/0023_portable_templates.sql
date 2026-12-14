-- Batch D portable templates (Dec 14, 2026, IDs 3 and 10).
-- One row per template installed into one business, so the install
-- is recorded, a second install is provably the same template, and
-- the templates page can list what a business already carries.
-- The setup itself lives in the ordinary setup tables (workspace
-- tabs, schemas, views, maps, skills, dashboards, stage meanings)
-- with deterministic ids; this table is the record, not the data.
-- Idempotent; the doctor applies pending migrations.

CREATE TABLE IF NOT EXISTS template_installs (
  entity TEXT NOT NULL,
  template_id TEXT NOT NULL,
  template_name TEXT NOT NULL DEFAULT '',
  template_version INTEGER NOT NULL DEFAULT 1,
  content_hash TEXT NOT NULL DEFAULT '',
  installed_by TEXT NOT NULL DEFAULT '',
  installed_at TEXT NOT NULL DEFAULT '',
  last_installed_at TEXT NOT NULL DEFAULT '',
  counts_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (entity, template_id)
);
