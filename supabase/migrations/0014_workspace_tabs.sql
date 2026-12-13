-- Custom tabs and the starter workspace (Dec 13, 2026).
--
-- workspace_tabs holds the tabs and sub-tabs a user added for one
-- entity. A row with an empty parent_key is a top-level tab in the
-- left rail. A row whose parent_key is a built-in module id (crm,
-- workflows, projects, and the rest) is a sub-tab under that module.
-- A row whose parent_key is another workspace tab id is a sub-tab
-- under that custom tab.
--
--   kind    database: target is the dbKey of a database created for
--           this tab. page: config holds the page blocks. report:
--           target is dashboard:<id> or chart:<id>. link: target is
--           an existing page as module:sub, or crm:deals style for a
--           core CRM database.
--   visible 1 shows the tab, 0 hides it. Hiding never deletes data.
--
-- entity_workspace holds one explicit starter or full choice per
-- entity. No row means the default rule in src/lib/workspace-tabs.ts:
-- an entity with Demo status starts in the starter workspace, every
-- other entity keeps the full workspace. That default is what puts
-- Demo Company in the starter view on upgrade while an existing
-- business entity keeps its full view with no backfill and no choice
-- overwritten. Switching an entity writes a row here and the choice
-- then wins over the default.
--
-- This is user data, not seed data: it lives in its own tables so a
-- reseed never wipes it. Both tables are backed up with the rest of
-- the install (see BACKUP_TABLES in src/lib/backup.ts); a database
-- that predates this migration reads them as empty.
--
-- Idempotent (IF NOT EXISTS) and the runner records the file in
-- schema_migrations, like the other migrations. The doctor applies
-- it on launch.

CREATE TABLE IF NOT EXISTS workspace_tabs (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  parent_key TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT 'table',
  target TEXT NOT NULL DEFAULT '',
  config TEXT NOT NULL DEFAULT '{}',
  position INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workspace_tabs_entity_parent_idx
  ON workspace_tabs (entity, parent_key, position);

CREATE TABLE IF NOT EXISTS entity_workspace (
  entity TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
