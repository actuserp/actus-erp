-- Dec 18, 2026 collect batch items 2 and 3.
--
-- Actus Drive: file manager metadata on the existing Supabase
-- Storage uploads foundation (bucket actus-uploads, migration
-- 0003). The bytes stay in Storage under bare object names; these
-- tables hold folders, file records, versions, expiring external
-- share links (token hashes only, never the token), and the Drive
-- audit log. Every row is scoped to one business (entity_id), the
-- same entity tag the rest of the ERP uses.
--
-- Floating chatbot widget: one per-business switch on ai_settings.
-- Default on; the widget only appears when a chatbot AI is
-- connected, and an admin can turn it off company-wide.
--
-- Additive and idempotent; doctor-applied. Rollback: drop the five
-- drive tables and the chat_widget_enabled column; no existing
-- table or row changes shape.

CREATE TABLE IF NOT EXISTS drive_folders (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL DEFAULT '',
  parent_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  trashed_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS drive_folders_entity_idx
  ON drive_folders (entity_id, parent_id, trashed_at);

CREATE TABLE IF NOT EXISTS drive_files (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL DEFAULT '',
  folder_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  storage_name TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT '',
  size_bytes BIGINT NOT NULL DEFAULT 0,
  owner_id TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  link_kind TEXT NOT NULL DEFAULT '',
  link_id TEXT NOT NULL DEFAULT '',
  link_label TEXT NOT NULL DEFAULT '',
  current_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  trashed_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS drive_files_entity_idx
  ON drive_files (entity_id, folder_id, trashed_at);
CREATE INDEX IF NOT EXISTS drive_files_link_idx
  ON drive_files (entity_id, link_kind, link_id);

CREATE TABLE IF NOT EXISTS drive_file_versions (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  storage_name TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT '',
  size_bytes BIGINT NOT NULL DEFAULT 0,
  uploaded_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS drive_file_versions_file_idx
  ON drive_file_versions (file_id, version);

CREATE TABLE IF NOT EXISTS drive_shares (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  download_count INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS drive_shares_token_idx
  ON drive_shares (token_hash);
CREATE INDEX IF NOT EXISTS drive_shares_file_idx
  ON drive_shares (file_id);

CREATE TABLE IF NOT EXISTS drive_events (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL DEFAULT '',
  file_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS drive_events_entity_idx
  ON drive_events (entity_id, created_at);

ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS chat_widget_enabled INTEGER NOT NULL DEFAULT 1;
