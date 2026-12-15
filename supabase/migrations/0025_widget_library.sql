-- Widget Library (Dec 15, 2026). A widget is an installable
-- sub-tab, like a plugin. Packages are signed declarative
-- manifests (no code), installs are per business or per user in a
-- business, and widget data is scoped to the same business so a
-- widget can never read another business's data. Idempotent; the
-- doctor applies pending migrations.

CREATE TABLE IF NOT EXISTS widget_packages (
  slug TEXT NOT NULL,
  version TEXT NOT NULL,
  manifest TEXT NOT NULL DEFAULT '{}',
  signature TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending-review',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  tier TEXT NOT NULL DEFAULT 'community',
  source_url TEXT NOT NULL DEFAULT '',
  owner_entity TEXT NOT NULL DEFAULT '',
  review_note TEXT NOT NULL DEFAULT '',
  checks_json TEXT NOT NULL DEFAULT '[]',
  screenshots_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (slug, version)
);

CREATE TABLE IF NOT EXISTS widget_installs (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  slug TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'business',
  owner_email TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  tab_id TEXT NOT NULL DEFAULT '',
  installed_by TEXT NOT NULL DEFAULT '',
  installed_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, slug, scope, owner_email)
);

CREATE TABLE IF NOT EXISTS widget_data (
  entity TEXT NOT NULL,
  slug TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'business',
  owner_email TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT 'null',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity, slug, scope, owner_email, key)
);
