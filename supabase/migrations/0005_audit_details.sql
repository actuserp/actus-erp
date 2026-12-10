-- Audit trail Details column (Dec 10, 2026, item 7: structured
-- before/after).
--
-- The trail gains a fifth column, Details, holding structured JSON
-- ({"before": ..., "after": ...}) for entries that carry before/after
-- values, so the viewer no longer has to parse them out of the Change
-- text. Rows written before this change have no Details value and the
-- viewer keeps parsing the old text suffix for them. The column is
-- hidden in the app's trail table by default (hidden_cols c4), so the
-- table keeps showing Change, Record, By, When.
-- Idempotent: the UPDATE only touches the audit-trail row, and the
-- hidden_cols insert ignores duplicates.

UPDATE seed_dbs
SET cols = '[["Change"],["Record"],["By"],["When","date"],["Details"]]'
WHERE key = 'users:audit-trail';

INSERT INTO hidden_cols (db_key, col_id)
VALUES ('users:audit-trail', 'c4')
ON CONFLICT DO NOTHING;
