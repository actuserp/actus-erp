-- Referral program foundation (Dec 16, 2026). Hosted referral:
-- 20 percent of the referred customer's monthly hosted plan, every
-- month they stay. Tracking and ledger only; no payment rail is wired.
CREATE TABLE IF NOT EXISTS referral_partners (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '', code TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'invited', created_at TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS referral_partners_code_idx
  ON referral_partners (entity, code) WHERE code <> '';
CREATE TABLE IF NOT EXISTS referrals (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, partner_id TEXT NOT NULL DEFAULT '',
  referred_name TEXT NOT NULL DEFAULT '', referred_email TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT '', monthly_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'lead', started_at TEXT NOT NULL DEFAULT '',
  ended_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS referral_commissions (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL, referral_id TEXT NOT NULL,
  partner_id TEXT NOT NULL DEFAULT '', period TEXT NOT NULL,
  plan_cents INTEGER NOT NULL DEFAULT 0, commission_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'accrued', created_at TEXT NOT NULL DEFAULT '',
  UNIQUE (referral_id, period)
);
