-- Existing business packages retain their original audience.
ALTER TABLE widget_packages ADD COLUMN IF NOT EXISTS personal_owner TEXT NOT NULL DEFAULT '';
-- Audience distinguishes a business-private release submitted
-- after this migration ('business', even when a user installs it
-- just for themselves) from a legacy row ('', resolved from
-- user-scope install evidence at read time) and a personal
-- release ('personal').
ALTER TABLE widget_packages ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT '';
-- Backfill legacy personal releases whose only installs are
-- user-scope under one email owner and which were never installed
-- business-wide. Legacy display-name owners are resolved at read
-- time against the users roster (unique name only, fail closed
-- when ambiguous) and claimed in storage when the owner next
-- saves a personal version; see listWidgetLibrary.
UPDATE widget_packages p
SET personal_owner = lower(i.owner_email)
FROM widget_installs i
WHERE p.personal_owner = ''
  AND p.tier = 'private'
  AND p.owner_entity <> ''
  AND i.entity = p.owner_entity
  AND i.slug = p.slug
  AND i.scope = 'user'
  AND i.owner_email LIKE '%@%'
  AND (SELECT COUNT(DISTINCT lower(u.owner_email)) FROM widget_installs u
       WHERE u.entity = p.owner_entity AND u.slug = p.slug AND u.scope = 'user') = 1
  AND NOT EXISTS (SELECT 1 FROM widget_installs b
       WHERE b.entity = p.owner_entity AND b.slug = p.slug AND b.scope <> 'user');

UPDATE widget_packages SET audience = 'personal'
WHERE audience = '' AND personal_owner <> '';
UPDATE widget_packages p SET audience = 'business'
WHERE p.audience = '' AND p.tier = 'private' AND p.owner_entity <> ''
  AND EXISTS (SELECT 1 FROM widget_installs b
       WHERE b.entity = p.owner_entity AND b.slug = p.slug AND b.scope <> 'user');
