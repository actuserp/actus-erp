-- Actus initial schema (Postgres, local Supabase model, Dec 2026).
--
-- Translated from the SQLite schema in src/lib/seed.ts ensureSchema()
-- (23 tables), plus process_maps (old src/lib/db.ts), stripe_webhook_events
-- (src/lib/stripe-payments.ts) and website_preview_tokens
-- (src/lib/website/store.ts). Columns added by later ALTERs in the SQLite
-- era are folded into the CREATE TABLEs here: bank_feed_txns.source_id
-- and bank_feed_txns.source, views.end_by / cover_by / address_by /
-- settings, custom_cols.multi.
--
-- Types: TEXT stays TEXT, INTEGER stays INTEGER, REAL becomes
-- DOUBLE PRECISION. Booleans stay INTEGER 0/1, as the adapter expects.
--
-- Credentials and sessions tables are deliberately NOT here: Supabase
-- Auth replaces them (see src/lib/auth.ts).
--
-- Applied by scripts/db-migrate.mjs, tracked in schema_migrations.
-- Runs inside one transaction; do not add BEGIN/COMMIT here.

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crm_records (
  db TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (db, id)
);

CREATE TABLE IF NOT EXISTS seed_dbs (
  key TEXT PRIMARY KEY,
  module TEXT NOT NULL,
  sub_key TEXT NOT NULL,
  cols TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS seed_rows (
  db_key TEXT NOT NULL,
  id TEXT NOT NULL,
  cells TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (db_key, id)
);

CREATE TABLE IF NOT EXISTS custom_cols (
  db_key TEXT NOT NULL,
  col_id TEXT NOT NULL,
  label TEXT NOT NULL,
  type TEXT NOT NULL,
  options TEXT,
  target TEXT,
  multi INTEGER,
  position INTEGER NOT NULL,
  PRIMARY KEY (db_key, col_id)
);

CREATE TABLE IF NOT EXISTS col_labels (
  db_key TEXT NOT NULL,
  col_id TEXT NOT NULL,
  label TEXT NOT NULL,
  PRIMARY KEY (db_key, col_id)
);

CREATE TABLE IF NOT EXISTS hidden_cols (
  db_key TEXT NOT NULL,
  col_id TEXT NOT NULL,
  PRIMARY KEY (db_key, col_id)
);

CREATE TABLE IF NOT EXISTS custom_values (
  db_key TEXT NOT NULL,
  col_id TEXT NOT NULL,
  row_id TEXT NOT NULL,
  value TEXT,
  PRIMARY KEY (db_key, col_id, row_id)
);

CREATE TABLE IF NOT EXISTS views (
  db_key TEXT NOT NULL,
  view_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  group_by TEXT,
  date_by TEXT,
  end_by TEXT,
  cover_by TEXT,
  address_by TEXT,
  settings TEXT,
  position INTEGER NOT NULL,
  PRIMARY KEY (db_key, view_id)
);

CREATE TABLE IF NOT EXISTS active_views (
  db_key TEXT PRIMARY KEY,
  view_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_dbs (
  module TEXT NOT NULL,
  sub_key TEXT NOT NULL,
  label TEXT NOT NULL,
  icon TEXT NOT NULL,
  description TEXT NOT NULL,
  PRIMARY KEY (module, sub_key)
);

CREATE TABLE IF NOT EXISTS record_meta (
  db_key TEXT NOT NULL,
  row_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY (db_key, row_id)
);

CREATE TABLE IF NOT EXISTS saved_searches (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  definition TEXT NOT NULL,
  schedule TEXT NOT NULL DEFAULT 'None',
  last_run TEXT,
  position INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dashboard_layouts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner TEXT NOT NULL,
  chart_ids TEXT NOT NULL,
  position INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  trigger_event TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  target TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS automation_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bank_feed_txns (
  id TEXT PRIMARY KEY,
  bank_account TEXT NOT NULL,
  date TEXT NOT NULL,
  payee TEXT NOT NULL,
  description TEXT NOT NULL,
  amount DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL DEFAULT 'Inbox',
  suggested_account TEXT,
  suggested_confidence DOUBLE PRECISION,
  suggested_rule_id TEXT,
  suggested_source TEXT,
  account_id TEXT,
  matched_entry TEXT,
  matched_kind TEXT,
  dismissed_match TEXT,
  source_id TEXT,
  source TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS social_connections (
  id TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  label TEXT NOT NULL,
  author_type TEXT,
  author_urn TEXT,
  page_id TEXT,
  encrypted_token TEXT NOT NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bank_feed_rules (
  id TEXT PRIMARY KEY,
  keyword TEXT NOT NULL,
  account_id TEXT NOT NULL,
  position INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS simplefin_connections (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL DEFAULT 'Entity 1',
  encrypted_access_url TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_sync_at TEXT,
  last_error TEXT,
  last_pull_count INTEGER NOT NULL DEFAULT 0,
  pulls_today INTEGER NOT NULL DEFAULT 0,
  pulls_date TEXT
);

CREATE TABLE IF NOT EXISTS esign_envelopes (
  id TEXT PRIMARY KEY,
  seed_row_id TEXT,
  title TEXT NOT NULL,
  company_id TEXT,
  deal_id TEXT,
  file_name TEXT,
  status TEXT NOT NULL DEFAULT 'Draft',
  token TEXT NOT NULL,
  signer_name TEXT,
  signer_email TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  viewed_at TEXT,
  signed_at TEXT,
  signer_ip TEXT,
  content_hash TEXT,
  signed_file_name TEXT
);

CREATE TABLE IF NOT EXISTS esign_fields (
  id TEXT PRIMARY KEY,
  envelope_id TEXT NOT NULL,
  type TEXT NOT NULL,
  page INTEGER NOT NULL DEFAULT 1,
  x DOUBLE PRECISION NOT NULL,
  y DOUBLE PRECISION NOT NULL,
  width DOUBLE PRECISION NOT NULL,
  height DOUBLE PRECISION NOT NULL,
  value TEXT
);

CREATE TABLE IF NOT EXISTS esign_audit (
  id TEXT PRIMARY KEY,
  envelope_id TEXT NOT NULL,
  event TEXT NOT NULL,
  actor TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  ip TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS process_maps (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  seed_key TEXT,
  current_json TEXT NOT NULL,
  after_a_json TEXT,
  after_b_json TEXT,
  after_c_json TEXT,
  updated_at TEXT NOT NULL,
  entity TEXT NOT NULL DEFAULT 'Entity 1'
);

CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  type TEXT,
  invoice_id TEXT,
  payment_id TEXT,
  received_at TEXT
);

CREATE TABLE IF NOT EXISTS website_preview_tokens (
  token TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
