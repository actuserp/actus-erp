-- Audit Batch 5 widgets (Dec 15, 2026): F20-F23, F31, F47.
--
-- A widget release is immutable and named by slug, version, owner
-- scope, and manifest checksum (release_id). Installs pin the exact
-- release they run (tier, owner scope, release_id, checksum), so
-- publishing a newer release never moves an existing install and
-- the bridge can authorize against the pinned release. Idempotent:
-- the doctor may apply this more than once.

ALTER TABLE widget_packages ADD COLUMN IF NOT EXISTS release_id TEXT NOT NULL DEFAULT '';
ALTER TABLE widget_packages ADD COLUMN IF NOT EXISTS checksum TEXT NOT NULL DEFAULT '';
ALTER TABLE widget_installs ADD COLUMN IF NOT EXISTS tier TEXT NOT NULL DEFAULT '';
ALTER TABLE widget_installs ADD COLUMN IF NOT EXISTS owner_entity TEXT NOT NULL DEFAULT '';
ALTER TABLE widget_installs ADD COLUMN IF NOT EXISTS release_id TEXT NOT NULL DEFAULT '';
ALTER TABLE widget_installs ADD COLUMN IF NOT EXISTS checksum TEXT NOT NULL DEFAULT '';

-- One release per slug, version, and owner scope. Tier is a review
-- classification (community promoted to core), not part of release
-- identity, so a duplicate pair that differs only by tier keeps the
-- strongest status and drops the other before the unique index.
DELETE FROM widget_packages p
USING (
  SELECT slug, version, owner_entity, tier,
         ROW_NUMBER() OVER (
           PARTITION BY slug, version, owner_entity
           ORDER BY CASE status
                      WHEN 'approved' THEN 0
                      WHEN 'private' THEN 1
                      WHEN 'pending-review' THEN 2
                      WHEN 'changes-requested' THEN 3
                      ELSE 4
                    END,
                    created_at DESC
         ) AS rn
  FROM widget_packages
) d
WHERE p.slug = d.slug AND p.version = d.version
  AND p.owner_entity = d.owner_entity AND p.tier = d.tier
  AND d.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS widget_packages_release_identity_idx
  ON widget_packages (slug, version, owner_entity);
CREATE UNIQUE INDEX IF NOT EXISTS widget_packages_release_id_idx
  ON widget_packages (release_id) WHERE release_id <> '';
CREATE INDEX IF NOT EXISTS widget_packages_queue_idx
  ON widget_packages (status, slug, version);
CREATE INDEX IF NOT EXISTS widget_installs_release_idx
  ON widget_installs (slug, version, owner_entity);

-- Backfill install pinning for installs made before this migration.
-- A private package owned by the install's business wins, then a
-- library package; anything else is a built-in core release. The
-- release_id and checksum stay empty for legacy installs and are
-- derived and stamped on the next explicit update or reinstall.
UPDATE widget_installs i
SET tier = COALESCE(
      (SELECT p.tier FROM widget_packages p
        WHERE p.slug = i.slug AND p.version = i.version
          AND p.owner_entity = i.entity AND p.tier = 'private'
        LIMIT 1),
      (SELECT p.tier FROM widget_packages p
        WHERE p.slug = i.slug AND p.version = i.version
          AND p.owner_entity = ''
        LIMIT 1),
      'core'),
    owner_entity = COALESCE(
      (SELECT p.owner_entity FROM widget_packages p
        WHERE p.slug = i.slug AND p.version = i.version
          AND p.owner_entity = i.entity AND p.tier = 'private'
        LIMIT 1),
      '')
WHERE i.tier = '';
