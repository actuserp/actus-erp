-- Group E (website/social/uploads), migration 0003: Supabase Storage
-- bucket for user-uploaded files.
--
-- The app runs serverless, so files can no longer live under
-- data/uploads on disk: every upload goes to this bucket through the
-- service-role key (src/lib/uploads.ts), and GET /api/uploads/[name]
-- streams objects back. The bucket is private (public = false): the
-- service-role key bypasses bucket RLS, so no storage policy is needed,
-- and nothing is served straight from Storage to the browser.
--
-- Object paths are bare file names (no folders). The signed e-sign PDFs
-- live here too, as `signed-<envelope-id>.pdf`, referenced from
-- esign_envelopes.signed_file_name.
--
-- Applied by scripts/db-migrate.mjs, tracked in schema_migrations.
-- Runs inside one transaction; do not add BEGIN/COMMIT here.

-- Guarded (audit F12): on plain Postgres there is no storage schema,
-- and the migration must still apply so a clean stack reaches the
-- end. On Supabase the bucket is created private, and a bucket that
-- somehow exists as public is made private. Repeating this file
-- changes nothing the second time.
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public)
    VALUES ('actus-uploads', 'actus-uploads', false)
    ON CONFLICT (id) DO UPDATE SET public = false
    WHERE storage.buckets.public IS DISTINCT FROM false;
  END IF;
END $$;
