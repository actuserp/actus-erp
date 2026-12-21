-- Existing business packages retain their original audience.
ALTER TABLE widget_packages ADD COLUMN IF NOT EXISTS personal_owner TEXT NOT NULL DEFAULT '';
