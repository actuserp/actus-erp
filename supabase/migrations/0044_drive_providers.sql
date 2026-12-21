-- Dec 21, 2026: Drive provider choice.
--
-- A business can keep files in Actus Drive (migration 0043, bytes in
-- Supabase Storage), or connect Google Drive or Microsoft OneDrive by
-- OAuth and link, import, or export copies. External bytes stay with
-- the provider and never count toward the included 10 GB.
--
-- drive_connections holds one OAuth connection per business +
-- provider + scope + owner. Scope is 'user' (private to that person
-- inside the business) or 'business' (an Admin connects one shared
-- drive for the whole business). Tokens are stored encrypted with
-- the app key family (ACTUS_AI_KEY, src/lib/ai-crypto.ts), never
-- returned by an API, never logged, and the table is deliberately
-- absent from backups, the same rule as integration_secrets.
--
-- drive_oauth_attempts holds short-lived connect attempts: only the
-- SHA-256 hash of the state value, the PKCE verifier encrypted, one
-- use, ten minute expiry.
--
-- drive_provider_settings is the Admin policy: which external
-- providers a business allows. Actus Drive is always available.
--
-- drive_files gains provider columns. Existing rows keep
-- provider='actus' and their storage_name exactly as today. External
-- rows carry connection_id + remote_id + the provider web link and
-- no storage object, so quota (which sums drive_file_versions) is
-- untouched.
--
-- Additive and idempotent; doctor-applied. Rollback: drop the three
-- new tables and the six drive_files columns; no existing row
-- changes meaning.

CREATE TABLE IF NOT EXISTS drive_connections (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '' CHECK (provider IN ('google', 'microsoft')),
  scope TEXT NOT NULL DEFAULT 'user' CHECK (scope IN ('user', 'business')),
  owner_user_id TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  account_label TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (state IN ('disconnected', 'connecting', 'connected', 'needs_reauth', 'revoked')),
  sync_mode TEXT NOT NULL DEFAULT 'link_only'
    CHECK (sync_mode IN ('link_only', 'import_copy', 'export_copy')),
  access_token_enc TEXT NOT NULL DEFAULT '',
  refresh_token_enc TEXT NOT NULL DEFAULT '',
  access_token_expires_at TEXT NOT NULL DEFAULT '',
  root_folder_remote_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS drive_connections_unique_idx
  ON drive_connections (entity_id, provider, scope, owner_user_id);
CREATE INDEX IF NOT EXISTS drive_connections_entity_idx
  ON drive_connections (entity_id, provider);

CREATE TABLE IF NOT EXISTS drive_oauth_attempts (
  state_hash TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT '',
  user_name TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '' CHECK (provider IN ('google', 'microsoft')),
  scope TEXT NOT NULL DEFAULT 'user' CHECK (scope IN ('user', 'business')),
  code_verifier_enc TEXT NOT NULL DEFAULT '',
  redirect_uri TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS drive_oauth_attempts_expiry_idx
  ON drive_oauth_attempts (expires_at);

CREATE TABLE IF NOT EXISTS drive_provider_settings (
  entity_id TEXT PRIMARY KEY,
  google_enabled INTEGER NOT NULL DEFAULT 1,
  microsoft_enabled INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);

ALTER TABLE drive_files ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'actus'
  CHECK (provider IN ('actus', 'google', 'microsoft'));
ALTER TABLE drive_files ADD COLUMN IF NOT EXISTS connection_id TEXT NOT NULL DEFAULT '';
ALTER TABLE drive_files ADD COLUMN IF NOT EXISTS remote_id TEXT NOT NULL DEFAULT '';
ALTER TABLE drive_files ADD COLUMN IF NOT EXISTS remote_version TEXT NOT NULL DEFAULT '';
ALTER TABLE drive_files ADD COLUMN IF NOT EXISTS remote_modified_at TEXT NOT NULL DEFAULT '';
ALTER TABLE drive_files ADD COLUMN IF NOT EXISTS web_url TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS drive_files_remote_idx
  ON drive_files (entity_id, connection_id, remote_id) WHERE remote_id <> '';
CREATE INDEX IF NOT EXISTS drive_files_provider_idx
  ON drive_files (entity_id, provider, trashed_at);
