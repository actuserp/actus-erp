-- E-signature drafts, sending, reminders, decline, and expiry
-- (Dec 13, 2026).
--
-- Envelopes gain the business they belong to, a hashed signing link
-- token with an expiry, decline details, and reminder tracking.
-- Drafts hold no token at all. Sending writes the SHA-256 hash of the
-- link token and the moment the link stops working. The plain token
-- is shown once in the send response and stored nowhere.
--
-- Existing envelopes hold a plain token from the first signing flow.
-- This migration hashes each stored token in place and clears the
-- plain value, so links already shared keep working and no working
-- link stays in the database. sha256(bytea) is built into Postgres 13
-- and later, which every Supabase project runs.
--
-- The business tag comes from the document row or the quote row the
-- envelope already points at. Envelopes with neither keep the default
-- business tag and the sender sees them under that business.
--
-- Idempotent (IF NOT EXISTS, guarded updates) and the runner records
-- the file in schema_migrations, like the other migrations. Running
-- it twice changes nothing the second time.

ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS entity TEXT NOT NULL DEFAULT 'Entity 1';
ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS token_hash TEXT;
ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS expires_at TEXT;
ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS declined_at TEXT;
ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS decline_reason TEXT;
ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS last_reminded_at TEXT;
ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS reminder_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS created_by TEXT;

-- Drafts have no link yet, and sent envelopes hold only the hash.
ALTER TABLE esign_envelopes ALTER COLUMN token DROP NOT NULL;

-- Hash plain tokens stored by the first signing flow, then clear them.
UPDATE esign_envelopes
SET token_hash = encode(sha256(token::bytea), 'hex')
WHERE token IS NOT NULL AND token <> '' AND token_hash IS NULL;

UPDATE esign_envelopes
SET token = NULL
WHERE token IS NOT NULL AND token_hash IS NOT NULL;

-- Business tag from the document list row. Cells are
-- [id, Document, Company, Status, Sent, Entity], so index 5 holds
-- the business tag.
UPDATE esign_envelopes e
SET entity = r.cells::jsonb ->> 5
FROM seed_rows r
WHERE e.seed_row_id = r.id
  AND r.db_key = 'sales:e-signatures-and-contracts'
  AND COALESCE(r.cells::jsonb ->> 5, '') <> '';

-- Business tag from the quote row. Entity is the last quote column.
UPDATE esign_envelopes e
SET entity = r.cells::jsonb ->> (jsonb_array_length(r.cells::jsonb) - 1)
FROM seed_rows r
WHERE e.quote_id = r.id
  AND r.db_key = 'sales:quotes-and-proposals'
  AND COALESCE(r.cells::jsonb ->> (jsonb_array_length(r.cells::jsonb) - 1), '') <> '';

CREATE UNIQUE INDEX IF NOT EXISTS esign_envelopes_token_hash_idx
  ON esign_envelopes (token_hash)
  WHERE token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS esign_envelopes_entity_status_idx
  ON esign_envelopes (entity, status, sent_at);
