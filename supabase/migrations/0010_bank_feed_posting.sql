-- Bank feed posting (Dec 11, 2026, Batch 4): accepting a bank feed
-- transaction now posts a balanced journal entry, so the inbox row
-- must remember which entry it posted. The column is nullable: rows
-- accepted before this batch (the seeded bf0 learning row) have no
-- entry and stay that way, they are never posted retroactively.
ALTER TABLE bank_feed_txns ADD COLUMN IF NOT EXISTS posted_entry TEXT;
