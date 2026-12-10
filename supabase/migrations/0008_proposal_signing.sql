-- Commercial proposals with online signing (Dec 10, 2026, feature f19).
--
-- A proposal is a quote sent for signature: the e-sign envelope for it
-- carries no PDF (the proposal document itself is the thing being
-- accepted), so the envelope needs to know which quote it belongs to.
-- quote_id links esign_envelopes to a row in sales:quotes-and-proposals
-- (q1, q2, ...). The quote's Status cell is the proposal status: Draft
-- to Sent to Accepted, and the envelope row is the acceptance record
-- (who signed, when, and the SHA-256 hash of the proposal snapshot).
--
-- Idempotent (IF NOT EXISTS) and the runner records the file in
-- schema_migrations, like the other migrations.

ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS quote_id TEXT;
