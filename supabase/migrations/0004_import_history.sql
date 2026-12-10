-- Import history and rollback snapshots (Dec 10, 2026, pre-public
-- four, item 4: import/export safety).
--
-- Every CSV import records one row here with its outcome counts and a
-- snapshot of the target database as it was before the import, so the
-- import can be rolled back exactly. Restores (backups, item 2) also
-- log a row here (kind 'restore', no snapshot: a restore replaces the
-- whole database, and its own undo is a fresh backup taken first).
-- The table is idempotent (IF NOT EXISTS) and the runner records the
-- file in schema_migrations, like the other migrations.

CREATE TABLE IF NOT EXISTS import_history (
  id TEXT PRIMARY KEY,
  db_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'completed',
  rows_created INTEGER NOT NULL DEFAULT 0,
  rows_skipped INTEGER NOT NULL DEFAULT 0,
  rows_invalid INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  snapshot JSONB,
  detail TEXT NOT NULL DEFAULT ''
);
