-- Accounting Reports, locations, and location access
-- (collect items 8, 9, 9b, Dec 16, 2026).
--
-- accounting_locations: the named places one business operates
-- from. Journal entries, invoices, expenses, and vendor bills name
-- a location; reports group and filter by it. The Demo locations
-- Fort Mill and Remote match the tags the sample records already
-- carry. They seed here for Entity 1 (a fresh install's Demo
-- business) and through the Doctor for installs whose Demo
-- business carries another tag.
--
-- location_access_grants: which locations one user may see inside
-- one business. No rows for a user in a business means no location
-- restriction there; rows narrow the user to the named locations.
-- Entity access itself stays in users:entity-access.
--
-- accounting_report_layouts: one person's report card order and
-- visibility per business, keyed by the session user like
-- user_layouts (migration 0031).
CREATE TABLE IF NOT EXISTS accounting_locations (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Active',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, name)
);
CREATE TABLE IF NOT EXISTS location_access_grants (
  entity TEXT NOT NULL,
  user_key TEXT NOT NULL,
  location_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, user_key, location_name)
);
CREATE TABLE IF NOT EXISTS accounting_report_layouts (
  entity TEXT NOT NULL,
  user_key TEXT NOT NULL,
  layout_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, user_key)
);
INSERT INTO accounting_locations (id, entity, name, status, notes, created_at, updated_at)
VALUES
  ('loc-entity-1-fort-mill', 'Entity 1', 'Fort Mill', 'Active', '', '', ''),
  ('loc-entity-1-remote', 'Entity 1', 'Remote', 'Active', '', '', '')
ON CONFLICT (entity, name) DO NOTHING;
