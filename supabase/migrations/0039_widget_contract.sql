-- Widget contract v2 (W01-W03, Dec 16, 2026).
--
-- widget_install_bindings: stable business bindings chosen at
-- installation (which database feeds a manifest binding slot, and
-- which columns map to the typed fields). Bindings live server-side
-- per install; exported manifests carry slot names only, never
-- business/customer IDs or keys. Revision supports optimistic
-- concurrency on binding changes.
--
-- widget_action_receipts: transaction receipts for privileged
-- widget actions, bound to the signed release + install. The
-- unique idempotency key makes retry safe: a replay returns the
-- recorded receipt instead of acting twice. No success state is
-- shown before the receipt row commits.
--
-- Idempotent (IF NOT EXISTS); the doctor applies pending
-- migrations on launch. Existing widget tables, installs, data,
-- approvals, projects, and tasks are untouched.

CREATE TABLE IF NOT EXISTS widget_install_bindings (
  entity TEXT NOT NULL,
  install_id TEXT NOT NULL,
  binding_key TEXT NOT NULL,
  source_db TEXT NOT NULL DEFAULT '',
  config_json TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, install_id, binding_key)
);

CREATE TABLE IF NOT EXISTS widget_action_receipts (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  install_id TEXT NOT NULL,
  release_id TEXT NOT NULL DEFAULT '',
  action_id TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'committed',
  result_json TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1,
  actor TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, install_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS widget_action_receipts_install_idx
  ON widget_action_receipts (entity, install_id, created_at);
