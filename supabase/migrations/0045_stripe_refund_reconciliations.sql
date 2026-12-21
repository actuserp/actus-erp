-- Dec 21, 2026: pending Stripe refund reconciliation.
-- One row per original Stripe payment: highest cumulative
-- amount_refunded not yet attributed to confirmed refund IDs.
-- Created by migration so backups/restores work before any refund.
CREATE TABLE IF NOT EXISTS stripe_refund_reconciliations (
  stripe_payment_id TEXT PRIMARY KEY,
  invoice_id TEXT,
  cumulative_cents BIGINT,
  updated_at TEXT
);
