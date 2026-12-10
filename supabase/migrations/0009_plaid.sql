-- Plaid bank feed (Dec 10, 2026, Sandbox only).
--
-- A customer brings their own Plaid account and keys. plaid_settings
-- holds the client_id and Sandbox secret per entity, encrypted with
-- ACTUS_PLAID_KEY (see src/lib/plaid-crypto.ts). plaid_connections
-- holds one bank Item per entity: the item_id and the access token,
-- also encrypted. plaid_accounts is the balance snapshot for the
-- connected accounts, refreshed on every sync.
--
-- None of these tables is in the backup (see src/lib/backup.ts): a
-- restore never carries keys, and the accounts are re-fetchable from
-- Plaid once the bank is reconnected.
--
-- Idempotent (IF NOT EXISTS) and the runner records the file in
-- schema_migrations, like the other migrations.

CREATE TABLE IF NOT EXISTS plaid_settings (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  encrypted_client_id TEXT NOT NULL,
  encrypted_secret TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plaid_connections (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  item_id TEXT NOT NULL,
  institution_id TEXT,
  institution_name TEXT,
  encrypted_access_token TEXT NOT NULL,
  sync_cursor TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_sync_at TIMESTAMPTZ,
  last_error TEXT,
  last_pull_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plaid_accounts (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  plaid_account_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mask TEXT,
  type TEXT NOT NULL DEFAULT '',
  subtype TEXT,
  balance_current DOUBLE PRECISION,
  balance_available DOUBLE PRECISION,
  currency TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
