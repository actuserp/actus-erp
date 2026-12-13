-- Reporting dashboards (Dec 12, 2026): Notion-style chart blocks.
--
-- dashboard_layouts gains the entity the dashboard belongs to and its
-- ordered chart blocks as JSON ([{id, chartId, size}]). chart_ids
-- stays as the flat list of chart ids in block order, so older code
-- and backups keep reading the same dashboards.
--
-- Existing dashboards keep entity NULL and blocks NULL. A NULL entity
-- dashboard shows in every entity (the same rule bank feed rows from
-- before migration 0012 follow), and NULL blocks read as one medium
-- block per chart id. Nothing is retagged here: the entity a pooled
-- dashboard was created in is not knowable, and its charts already
-- read only the active entity's records. Dashboards created from now
-- on carry the entity they were created in.
--
-- Chart views need no schema change: a chart view is a views row of
-- type 'chart' with its config in the settings JSON, and dashboard
-- chart blocks store their config in saved_searches.definition.
--
-- Applied by scripts/db-migrate.mjs, tracked in schema_migrations.
-- Runs inside one transaction; do not add BEGIN/COMMIT here.

ALTER TABLE dashboard_layouts ADD COLUMN IF NOT EXISTS entity TEXT;
ALTER TABLE dashboard_layouts ADD COLUMN IF NOT EXISTS blocks TEXT;
