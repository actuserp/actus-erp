# Batch A P0 production readiness (Dec 14, 2026)

What changed, in plain terms:

- Signed out, the ERP page sends no business data at all. The sign-in
  screen loads first, and the data loads only after sign-in.
- Company isolation is enforced on the server. A user assigned to one
  business receives only that business's records, maps, journal
  lines, and audit rows, and writes to another business are refused.
- MCP is off by default. An owner turns it on per business, and every
  tool needs a token bound to that business. Read tools need the
  `read` scope. Revoking a token stops it on the next request.
- AI chat retrieval is scoped to the signed-in user, their business,
  and the fields their role may see, before anything reaches a
  provider.
- Process map saves wait for the database commit, show failures, and
  reject a stale editor instead of overwriting newer work. Reloading
  shows exactly what was saved.
- Journal posting allocates entry and line numbers inside one locked
  transaction, so concurrent postings cannot duplicate numbers or
  leave partial entries.
- Period close locks a date range for one business across journal
  write paths. Corrections to posted entries are linked reversals in
  an open period. Reopening needs an Admin and a reason, and the
  reason lands in the audit trail. API: `GET` and `POST`
  `/api/accounting/period-close`, `POST` `/api/accounting/reverse`.
- Payroll live direct-deposit export stays off until an Admin saves
  the originator settings (routing number, company id, bank name)
  and marks a bank test file verified, per business, through
  `/api/payroll/originator`. Until then the reviewed payroll-provider
  export (`/api/payroll?run=<id>&format=provider`) carries names and
  net pay only, with no bank numbers. No test routing value is ever
  written into a live file.
- Backup recovery rehearsal: `scripts/recovery-rehearsal.mjs`
  restores a backup into a blank project and verifies counts,
  journal balance, attachment links, identities to recreate, and
  keys to re-enter. It refuses to run against the live database and
  records the recovery time.

Migration `0020_batch_a_p0.sql` adds map revisions, period closes,
payroll originator settings, and recovery rehearsal records. The
doctor applies it like every other migration.
