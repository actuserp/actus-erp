-- H01-H08 hosted lab (Dec 16, 2026). Local synthetic only.
-- Platform metadata only: lifecycle, support grants, sandbox billing
-- inbox, usage receipts, referral accruals. No customer records,
-- no credentials, no payout rail. Additive, idempotent.
CREATE TABLE IF NOT EXISTS hosted_installations (
  id TEXT PRIMARY KEY, request_id TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'requested',
  phase TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT 'local-lab',
  release_digest TEXT NOT NULL DEFAULT '', schema_level INTEGER NOT NULL DEFAULT 41,
  provider_refs_json TEXT NOT NULL DEFAULT '{}', owner_email TEXT NOT NULL DEFAULT '',
  synthetic INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS hosted_support_grants (
  id TEXT PRIMARY KEY, installation_id TEXT NOT NULL, approver TEXT NOT NULL DEFAULT '',
  support_identity TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', case_id TEXT NOT NULL DEFAULT '',
  resources_json TEXT NOT NULL DEFAULT '[]', actions_json TEXT NOT NULL DEFAULT '[]',
  approved_at TEXT NOT NULL DEFAULT '', expires_at TEXT NOT NULL DEFAULT '', revoked_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS hosted_billing_events (
  provider TEXT NOT NULL DEFAULT 'sandbox', event_id TEXT NOT NULL, type TEXT NOT NULL DEFAULT '',
  subscription_id TEXT NOT NULL DEFAULT '', installation_id TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT '', invoice_id TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (provider, event_id)
);
CREATE TABLE IF NOT EXISTS hosted_usage_events (
  event_key TEXT PRIMARY KEY, installation_id TEXT NOT NULL, metric TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0, unit TEXT NOT NULL DEFAULT '', period TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '', correction_of TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS hosted_referral_accruals (
  accrual_key TEXT PRIMARY KEY, subscription_id TEXT NOT NULL DEFAULT '', invoice_id TEXT NOT NULL DEFAULT '',
  invoice_line TEXT NOT NULL DEFAULT '', terms_version TEXT NOT NULL DEFAULT '',
  basis_cents INTEGER NOT NULL DEFAULT 0, accrued_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS hosted_pilot_decisions (
  id TEXT PRIMARY KEY, decided_at TEXT NOT NULL DEFAULT '', decision TEXT NOT NULL DEFAULT 'no-go',
  evidence_json TEXT NOT NULL DEFAULT '{}', cost_per_installation_cents INTEGER NOT NULL DEFAULT 0,
  decided_by TEXT NOT NULL DEFAULT ''
);
