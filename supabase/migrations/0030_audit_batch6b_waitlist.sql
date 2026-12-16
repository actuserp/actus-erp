-- Batch 6b (F29): waitlist attribution. Public signup stays deduped
-- by email; first-touch attribution is kept on the one row. Admin
-- reads stay separate from the public POST.
ALTER TABLE waitlist_signups ADD COLUMN IF NOT EXISTS page TEXT NOT NULL DEFAULT '';
ALTER TABLE waitlist_signups ADD COLUMN IF NOT EXISTS referrer TEXT NOT NULL DEFAULT '';
ALTER TABLE waitlist_signups ADD COLUMN IF NOT EXISTS utm_source TEXT NOT NULL DEFAULT '';
ALTER TABLE waitlist_signups ADD COLUMN IF NOT EXISTS utm_medium TEXT NOT NULL DEFAULT '';
ALTER TABLE waitlist_signups ADD COLUMN IF NOT EXISTS utm_campaign TEXT NOT NULL DEFAULT '';
