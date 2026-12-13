-- Waitlist signups (Dec 13, 2026).
--
-- The public landing page at / collects waitlist emails for the
-- January 2027 series. Each signup is one row here. The email is
-- stored lowercased and unique, so joining twice keeps one row and
-- the form can say the address is already on the list.
--
-- This is user data, not seed data: it lives in its own table so a
-- reseed never wipes it. The table is backed up with the rest of
-- the install (see BACKUP_TABLES in src/lib/backup.ts). The doctor
-- applies this migration on launch. The waitlist code also creates
-- the table if it is missing, so a signup still saves on an install
-- that has not run the doctor yet.
--
-- Idempotent (IF NOT EXISTS) and the runner records the file in
-- schema_migrations, like the other migrations.

CREATE TABLE IF NOT EXISTS waitlist_signups (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT 'landing',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS waitlist_signups_created_idx
  ON waitlist_signups (created_at);
