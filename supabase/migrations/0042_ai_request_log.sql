-- Codex PR #53 (Dec 16, 2026): chat calls count toward the daily
-- AI request budget. Step proposals were already the ledger for
-- workflow AI; chat had no table, so its budget never moved. This
-- log records one row per chat request: business, kind, provider,
-- provider key id (a reference, never a key value), model, actor,
-- and time. No prompt, no reply, no secret is stored here.
-- Additive, idempotent; doctor-applied.

CREATE TABLE IF NOT EXISTS ai_request_log (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'chat',
  provider TEXT NOT NULL DEFAULT '',
  provider_key_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ai_request_log_entity_idx
  ON ai_request_log (entity, created_at);
