-- Column headers build (Dec 11, 2026): per-column access and per-database
-- column order.
--
-- column_access: one row per column whose access differs from the default
-- (everyone can view and edit). Each list is a JSON array; an empty or
-- NULL list means "everyone" for that dimension. Admins always see and
-- edit every column, whatever the rows say (enforced in
-- src/lib/column-access.ts, not by a row here). A row with all four lists
-- empty is the same as no row and is deleted on save.
--   view_roles / view_users: who may see the column's values. When either
--     list is non-empty, only a caller whose role is in view_roles or
--     whose name is in view_users may see it.
--   edit_roles / edit_users: who may change the column's values, among
--     the people who can see it. When either list is non-empty, only a
--     caller whose role is in edit_roles or whose name is in edit_users
--     may edit it; when both are empty, everyone who can see it can edit
--     it.
--
-- column_orders: one row per database, the display order of its columns
-- as a JSON array of column ids. A database with no row renders in
-- schema order (base columns first, then user-added columns), exactly as
-- before. New columns append to the end; deleted columns are removed
-- (see remap handling in src/app/api/columns/delete/route.ts).
--
-- Applied by scripts/db-migrate.mjs, tracked in schema_migrations.
-- Runs inside one transaction; do not add BEGIN/COMMIT here.

CREATE TABLE IF NOT EXISTS column_access (
  db_key TEXT NOT NULL,
  col_id TEXT NOT NULL,
  view_roles TEXT,
  view_users TEXT,
  edit_roles TEXT,
  edit_users TEXT,
  PRIMARY KEY (db_key, col_id)
);

CREATE TABLE IF NOT EXISTS column_orders (
  db_key TEXT PRIMARY KEY,
  col_ids TEXT NOT NULL
);
