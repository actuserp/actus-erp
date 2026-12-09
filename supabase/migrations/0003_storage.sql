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

INSERT INTO storage.buckets (id, name, public)
VALUES ('actus-uploads', 'actus-uploads', false)
ON CONFLICT (id) DO NOTHING;
