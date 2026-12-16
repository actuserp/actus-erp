-- Business roles + departure handoff (R01/R02, Dec 16, 2026).
--
-- A business role is the job a process step belongs to (Office
-- lead, Estimator, Field lead as a job). It is deliberately separate
-- from the login permission role on users:users (Admin, Manager,
-- Staff, Viewer): holding a business role never grants data
-- permissions, tab access, or entity access. Those stay with the
-- permission role and users:entity-access exactly as before.
--
-- role_assignments say who holds a business role, as primary
-- occupant or backup, over a half-open effective interval
-- [effective_from, effective_to); an empty effective_to is open
-- ended. Overlap rules (one primary at a time, no duplicate
-- overlapping assignment for one person) are enforced in
-- src/lib/business-roles.ts under an advisory lock, because the
-- interval is text ISO and a plain unique index cannot express it.
-- Allocation over 100 percent for one person is reported, not
-- refused: a manager may knowingly over-allocate during a handoff,
-- and the Roles view flags it.
--
-- process_run_transfers is the manager/direct handoff ledger for
-- one visit to one step of one run. UNIQUE (entity, request_id)
-- makes a retry return the transfer it already created; the same
-- request id with a different intent is a conflict, checked against
-- intent_hash in the library. notification_outbox rows are written
-- in the same transaction as the transfer event, so a handoff can
-- never commit without its notification queued beside it.
--
-- process_runs gains a revision (optimistic concurrency for
-- competing managers), the current holder (user or business role
-- queue) for the current visit, and the visit key is derived from
-- the step-event timeline, so no visit table is needed.

CREATE TABLE IF NOT EXISTS business_roles (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  archived_at TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS business_roles_entity_name_idx
  ON business_roles (entity, lower(name));
CREATE INDEX IF NOT EXISTS business_roles_entity_idx
  ON business_roles (entity, status);

CREATE TABLE IF NOT EXISTS role_assignments (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  business_role_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('primary', 'backup')),
  effective_from TEXT NOT NULL,
  effective_to TEXT NOT NULL DEFAULT '',
  allocation_percent INTEGER NOT NULL DEFAULT 100
    CHECK (allocation_percent >= 1 AND allocation_percent <= 100),
  reason TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  ended_by_id TEXT NOT NULL DEFAULT '',
  ended_at TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  CHECK (effective_to = '' OR effective_to > effective_from)
);
CREATE INDEX IF NOT EXISTS role_assignments_role_idx
  ON role_assignments (entity, business_role_id, effective_from);
CREATE INDEX IF NOT EXISTS role_assignments_user_idx
  ON role_assignments (entity, user_id, effective_from);

CREATE TABLE IF NOT EXISTS business_role_events (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  business_role_id TEXT NOT NULL DEFAULT '',
  assignment_id TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL,
  actor_id TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS business_role_events_entity_idx
  ON business_role_events (entity, created_at);

CREATE TABLE IF NOT EXISTS process_run_transfers (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  request_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL DEFAULT '',
  step_id TEXT NOT NULL DEFAULT '',
  visit_key TEXT NOT NULL DEFAULT '',
  from_user_id TEXT NOT NULL DEFAULT '',
  destination_user_id TEXT NOT NULL DEFAULT '',
  destination_business_role_id TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending-acceptance'
    CHECK (status IN ('pending-acceptance', 'accepted', 'escalated', 'cancelled')),
  expected_revision INTEGER NOT NULL DEFAULT 0,
  resulting_revision INTEGER NOT NULL DEFAULT 0,
  intent_hash TEXT NOT NULL DEFAULT '',
  accept_by TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  accepted_by_id TEXT NOT NULL DEFAULT '',
  accepted_at TEXT NOT NULL DEFAULT '',
  escalated_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, request_id)
);
CREATE INDEX IF NOT EXISTS process_run_transfers_run_idx
  ON process_run_transfers (entity, run_id, created_at);
CREATE INDEX IF NOT EXISTS process_run_transfers_pending_idx
  ON process_run_transfers (entity, status, accept_by);

CREATE TABLE IF NOT EXISTS notification_outbox (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  recipient_user_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'failed')),
  dedupe_key TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT '',
  sent_at TEXT NOT NULL DEFAULT '',
  UNIQUE (entity, dedupe_key)
);
CREATE INDEX IF NOT EXISTS notification_outbox_pending_idx
  ON notification_outbox (entity, status, created_at);

ALTER TABLE process_runs ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE process_runs ADD COLUMN IF NOT EXISTS holder_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE process_runs ADD COLUMN IF NOT EXISTS holder_business_role_id TEXT NOT NULL DEFAULT '';
