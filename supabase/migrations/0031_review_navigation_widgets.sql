-- Review fixes N1/C1/G1-G3 (Dec 16, 2026).
--
-- C1: personal customization is separate from team defaults.
-- user_active_views holds one person's chosen view per business
-- and database; active_views stays the team default. user_layouts
-- holds one person's private pins (label, href, icon, order) per
-- business. Neither table is ever read for another user.
--
-- G2: widget_record_creates is the idempotency ledger for the
-- typed records:create action: one row per install + request key,
-- naming the durable record it created, so a retry returns the
-- same record instead of creating a duplicate.
--
-- G3: widget_approvals is the generic approval queue behind an
-- approval-queue block. Rows key on entity + slug + scope + owner
-- (the same keying as widget_data), never on a version, so
-- reinstalling a prior widget version preserves approval history.
-- widget_drafts holds one private, unpublished manifest draft per
-- user and business for the draft editor.
--
-- Idempotent (IF NOT EXISTS); the doctor applies pending
-- migrations on launch.

CREATE TABLE IF NOT EXISTS user_active_views (
  entity TEXT NOT NULL,
  user_key TEXT NOT NULL,
  db_key TEXT NOT NULL,
  view_id TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, user_key, db_key)
);

CREATE TABLE IF NOT EXISTS user_layouts (
  entity TEXT NOT NULL,
  user_key TEXT NOT NULL,
  pinned_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, user_key)
);

CREATE TABLE IF NOT EXISTS widget_record_creates (
  entity TEXT NOT NULL,
  install_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  db_key TEXT NOT NULL,
  record_id TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, install_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS widget_approvals (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  slug TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'business',
  owner_email TEXT NOT NULL DEFAULT '',
  order_id TEXT NOT NULL,
  order_title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  process_map_id TEXT NOT NULL DEFAULT '',
  process_version_id TEXT NOT NULL DEFAULT '',
  run_id TEXT NOT NULL DEFAULT '',
  requested_by TEXT NOT NULL DEFAULT '',
  requested_at TEXT NOT NULL DEFAULT '',
  decided_by TEXT NOT NULL DEFAULT '',
  decided_at TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  request_key TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS widget_approvals_request_key_idx
  ON widget_approvals (entity, slug, scope, owner_email, request_key)
  WHERE request_key <> '';

CREATE INDEX IF NOT EXISTS widget_approvals_queue_idx
  ON widget_approvals (entity, slug, scope, owner_email, status, requested_at);

CREATE TABLE IF NOT EXISTS widget_drafts (
  entity TEXT NOT NULL,
  user_key TEXT NOT NULL,
  manifest_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, user_key)
);
