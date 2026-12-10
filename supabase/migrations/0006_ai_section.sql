-- AI section tables (Dec 10, 2026, AI section batch 1).
--
-- The AI tab (Skills, MCP, APIs, plus the chatbot) keeps its own
-- tables instead of seed databases, so the seed baselines never move:
-- skills and API keys are user data, not seed data, and API keys in
-- particular must never appear in a seed file or in the generic
-- database UI.
--
--   ai_skills     - one row per skill, written by the business. A skill
--                   is the written recipe for one workflow task:
--                   instructions, examples of good work, what context
--                   it needs from the ERP, what it should remember, and
--                   which tools or APIs it may use.
--   ai_api_keys   - one row per connected AI subscription or API. The
--                   key itself is stored ENCRYPTED (AES-256-GCM, see
--                   src/lib/ai-crypto.ts); only the last four
--                   characters are stored in plain text for display.
--                   Keys are never logged and never returned by an API
--                   route.
--   ai_settings   - one row per company (entity): the approval mode
--                   (ask first, or act and log), the default API for
--                   tasks, the AI that powers the chatbot, and whether
--                   the MCP server answers at all.
--   ai_task_links - which skill and which API a workflow task uses.
--                   One row per task per company; a skill and an API can
--                   serve many tasks.
--
-- Idempotent (IF NOT EXISTS) and the runner records the file in
-- schema_migrations, like the other migrations.
--
-- Backups: ai_skills, ai_settings, and ai_task_links are backed up
-- with the rest of the install (see BACKUP_TABLES in src/lib/backup.ts).
-- ai_api_keys is deliberately NOT backed up, the same as the social and
-- SimpleFIN credential tables: a restore never carries keys, and the
-- owner re-enters them after a restore.

CREATE TABLE IF NOT EXISTS ai_skills (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL,
  name TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  examples TEXT NOT NULL DEFAULT '',
  context_notes TEXT NOT NULL DEFAULT '',
  memory_notes TEXT NOT NULL DEFAULT '',
  tools TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_api_keys (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  endpoint TEXT NOT NULL DEFAULT '',
  encrypted_key TEXT NOT NULL,
  key_last4 TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_settings (
  entity_id TEXT PRIMARY KEY,
  approval_mode TEXT NOT NULL DEFAULT 'ask',
  default_api_key_id TEXT NOT NULL DEFAULT '',
  chatbot_api_key_id TEXT NOT NULL DEFAULT '',
  mcp_enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_task_links (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  skill_id TEXT NOT NULL DEFAULT '',
  api_key_id TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entity_id, task_id)
);
