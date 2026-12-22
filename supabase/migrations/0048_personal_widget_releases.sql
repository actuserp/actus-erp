-- Existing business packages retain their original audience.
ALTER TABLE widget_packages ADD COLUMN IF NOT EXISTS personal_owner TEXT NOT NULL DEFAULT '';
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
