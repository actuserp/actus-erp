-- Page visibility settings (Dec 10, 2026, constraint feature).
--
-- Which pages a role or a user may see, as set by the owner. One row
-- per page per role or user; a page with no row for a role or user is
-- visible to them, so the default is visible to all and a new page is
-- never hidden by accident. An explicit user row wins over a role row,
-- so the owner can hide a page for a role and still show it to one
-- person in that role (or the reverse).
--
--   item_key     - the governed page, e.g. "constraints". See
--                   GOVERNED_ITEMS in src/lib/visibility.ts.
--   subject_type - "role" or "user".
--   subject_id   - the role name ("Manager", "Staff", "Viewer", ...) or
--                   the user id from users:users ("u3").
--   visible      - 1 shows the page, 0 hides it.
--
-- This is user data, not seed data: it lives in its own table so a
-- reseed never wipes it, and so other standalone pages can use the
-- same mechanism later. The Constraints tab is the first governed
-- item. It is backed up with the rest of the install (see
-- BACKUP_TABLES in src/lib/backup.ts); a pre-migration install has no
-- such table and the backup export treats it as empty.
--
-- Idempotent (IF NOT EXISTS) and the runner records the file in
-- schema_migrations, like the other migrations.

CREATE TABLE IF NOT EXISTS page_visibility (
  entity_id TEXT NOT NULL,
  item_key TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  visible INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_id, item_key, subject_type, subject_id)
);
