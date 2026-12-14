-- Website builder platform (Dec 14, 2026).
-- Approval queue for AI draft pages, conversion proposals, and
-- constraint-connected website actions. Approval creates an
-- unpublished draft page. Constraint actions also link the tracked
-- experiment they started. Idempotent; the doctor applies it.

CREATE TABLE IF NOT EXISTS website_proposals (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL DEFAULT 'Entity 1',
  kind TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  page_id TEXT NOT NULL DEFAULT '',
  experiment_id TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  decided_by TEXT NOT NULL DEFAULT '',
  decided_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS website_proposals_entity_idx
  ON website_proposals (entity, status, created_at);
