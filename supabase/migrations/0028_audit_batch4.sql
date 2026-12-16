-- Audit Batch 4 (Dec 15, 2026): workflow and skill uniqueness, plus
-- the indexes the batched catalog, search, and boot reads use.
--
-- F42: one approved skill version per business and skill, enforced
-- by the database, not only by application order. Existing rows
-- with several approved versions keep the newest approved and clear
-- the rest, so the index can always be created.
UPDATE ai_skill_versions v
SET approved = 0
WHERE v.approved = 1
  AND EXISTS (
    SELECT 1 FROM ai_skill_versions newer
    WHERE newer.entity = v.entity
      AND newer.skill_id = v.skill_id
      AND newer.approved = 1
      AND newer.version_no > v.version_no
  );
CREATE UNIQUE INDEX IF NOT EXISTS ai_skill_versions_one_approved_idx
  ON ai_skill_versions (entity, skill_id)
  WHERE approved = 1;

-- F17: one event per idempotency key per run. Duplicate events from
-- before the run lock keep the earliest row.
DELETE FROM process_step_events e
USING process_step_events earlier
WHERE e.run_id = earlier.run_id
  AND e.idempotency_key = earlier.idempotency_key
  AND e.idempotency_key <> ''
  AND (earlier.created_at, earlier.id) < (e.created_at, e.id);
CREATE UNIQUE INDEX IF NOT EXISTS process_step_events_idempotency_idx
  ON process_step_events (run_id, idempotency_key)
  WHERE idempotency_key <> '';

-- F37: batched catalog counts, candidate search, and boot reads scan
-- by database key in position order.
CREATE INDEX IF NOT EXISTS seed_rows_db_position_idx
  ON seed_rows (db_key, position);
CREATE INDEX IF NOT EXISTS crm_records_db_position_idx
  ON crm_records (db, position);
CREATE INDEX IF NOT EXISTS custom_values_db_row_idx
  ON custom_values (db_key, row_id);
CREATE INDEX IF NOT EXISTS record_meta_db_row_idx
  ON record_meta (db_key, row_id);
