-- A01 (Dec 16, 2026): explainable, permissioned AI actions.
-- Additive only. Proposal rows gain the explanation ledger
-- (provider reference, prompt version, evidence pointers, owner,
-- requested action, source revision, latency and token counters).
-- No key values are ever stored here. AI settings gain independent
-- AI / MCP-write recovery switches, a model allowlist, and a daily
-- request budget. Existing rows keep their current behavior:
-- AI on, MCP writes on, no allowlist, no budget cap.
-- Idempotent; doctor-applied.

ALTER TABLE ai_step_proposals ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_step_proposals ADD COLUMN IF NOT EXISTS provider_key_id TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_step_proposals ADD COLUMN IF NOT EXISTS prompt_version TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_step_proposals ADD COLUMN IF NOT EXISTS evidence_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE ai_step_proposals ADD COLUMN IF NOT EXISTS owner TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_step_proposals ADD COLUMN IF NOT EXISTS requested_action TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_step_proposals ADD COLUMN IF NOT EXISTS source_revision TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_step_proposals ADD COLUMN IF NOT EXISTS latency_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_step_proposals ADD COLUMN IF NOT EXISTS input_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_step_proposals ADD COLUMN IF NOT EXISTS output_tokens INTEGER NOT NULL DEFAULT 0;

ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS ai_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS mcp_writes_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS allowed_models TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_settings ADD COLUMN IF NOT EXISTS daily_request_budget INTEGER NOT NULL DEFAULT 0;
