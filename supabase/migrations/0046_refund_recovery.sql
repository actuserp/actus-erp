-- Preserve the provider snapshot across failed lookups and process restarts.
ALTER TABLE stripe_refund_reconciliations ADD COLUMN IF NOT EXISTS snapshot_seconds BIGINT;
ALTER TABLE stripe_refund_reconciliations ADD COLUMN IF NOT EXISTS last_attempt_at TEXT;
ALTER TABLE stripe_refund_reconciliations ADD COLUMN IF NOT EXISTS retry_status TEXT;
CREATE INDEX IF NOT EXISTS stripe_refund_retry_order ON stripe_refund_reconciliations (last_attempt_at NULLS FIRST, updated_at);
