-- Audit Batch 1 (Dec 15, 2026): encrypted integration secrets and
-- private upload entitlements.
--
-- integration_secrets holds Stripe/Groq/image keys and wire bank
-- numbers encrypted (AES-256-GCM, ACTUS_AI_KEY), one row per
-- business + provider + name. It is excluded from backups, state,
-- AI/MCP reads, and templates; legacy plain settings cells are
-- migrated into it and blanked by the app on first read.
CREATE TABLE IF NOT EXISTS integration_secrets (
  entity TEXT NOT NULL,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  encrypted_value TEXT NOT NULL,
  last4 TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, provider, name)
);

-- upload_entitlements records who may download a private upload:
-- the business it belongs to and the uploader. Website media is
-- public by design and has no row here; everything else fails
-- closed without a matching business session or signer token.
CREATE TABLE IF NOT EXISTS upload_entitlements (
  name TEXT PRIMARY KEY,
  entity TEXT NOT NULL DEFAULT 'Entity 1',
  owner_email TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'private',
  created_at TEXT NOT NULL DEFAULT ''
);
