-- Team invites (Dec 13, 2026).
--
-- An admin invites a team member by email with a role. The invite
-- belongs to one business and never crosses businesses. Actus has
-- no email provider yet, so the admin copies the invite link and
-- sends it to the person directly. The link carries a single use
-- token. Only the SHA-256 hash of the token is stored here, so a
-- database read never reveals a usable link. Accepting the invite
-- creates the account and joins the business with the invited
-- role. Revoking kills the link. Sending a new link replaces the
-- token hash, so the old link stops working at once.
--
-- Status moves one way: pending, then accepted or revoked. An
-- expired invite stays pending with an expiry in the past, and
-- the app reads it as expired. The accept path claims a pending
-- invite with one conditional update, so two accepts of the same
-- link cannot both succeed.
--
-- This is user data, not seed data: it lives in its own table so
-- a reseed never wipes it. Pending invites are short lived
-- credentials, so the table stays out of backups on purpose. A
-- restored backup never brings a revoked or used link back.
-- A database that predates this migration reads invites as
-- empty, and the doctor applies the migration on launch.
--
-- Idempotent (IF NOT EXISTS) and the runner records the file in
-- schema_migrations, like the other migrations.

CREATE TABLE IF NOT EXISTS team_invites (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  token_hash TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  expiry_days INTEGER NOT NULL DEFAULT 7,
  invited_by_id TEXT NOT NULL DEFAULT '',
  invited_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_link_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  link_count INTEGER NOT NULL DEFAULT 1,
  accepted_at TIMESTAMPTZ,
  accepted_user_id TEXT NOT NULL DEFAULT '',
  accepted_user_name TEXT NOT NULL DEFAULT '',
  revoked_at TIMESTAMPTZ,
  revoked_by_name TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS team_invites_token_hash_idx
  ON team_invites (token_hash)
  WHERE token_hash <> '';

CREATE INDEX IF NOT EXISTS team_invites_entity_idx
  ON team_invites (entity, status, created_at);

CREATE INDEX IF NOT EXISTS team_invites_email_idx
  ON team_invites (entity, email, status);
