-- Bank feed entity scoping (Dec 12, 2026 sweep).
--
-- Plaid and SimpleFIN connections are per entity, but their imported
-- transactions pooled into one inbox for every entity, so Sandbox
-- items connected under one business showed inside Demo. This column
-- tags each feed transaction with the entity whose connection or
-- import created it. Existing rows stay NULL (shown in every entity)
-- until a sync or import tags new ones; nothing is retagged here,
-- because the original entity of a pooled row is not knowable.
--
-- Applied by scripts/db-migrate.mjs, tracked in schema_migrations.
-- Runs inside one transaction; do not add BEGIN/COMMIT here.

ALTER TABLE bank_feed_txns ADD COLUMN IF NOT EXISTS entity TEXT;
CREATE INDEX IF NOT EXISTS bank_feed_txns_entity_idx ON bank_feed_txns (entity);
