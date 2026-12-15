-- Widget packages are scoped by tier and owner business, so a private
-- widget in one business can never overwrite another business package
-- or an approved library package with the same slug and version.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'widget_packages_pkey') THEN
    ALTER TABLE widget_packages DROP CONSTRAINT widget_packages_pkey;
  END IF;
END $$;
ALTER TABLE widget_packages ADD PRIMARY KEY (slug, version, tier, owner_entity);
