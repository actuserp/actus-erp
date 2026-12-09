# Flow automation engine (v1, native)

The engine that actually runs automations. Before this build,
`workflows:automations` and `workflows:approval-workflows` were sample rows
and nothing executed them. Now the rules run.

## Rules

A rule is one row of `workflows:automations`:

| Column | Meaning |
|---|---|
| Automation | Human-readable name |
| When | Human-readable trigger (display only) |
| Action | Human-readable action (display only) |
| Status | On / Off. Off rules never run. |
| Trigger | Machine trigger code, e.g. `lead.created` |
| Condition | JSON, may be empty. Simple equality on event fields, e.g. `{"stage":"Won"}` |
| Action type | Machine action code, e.g. `assign.owner.round_robin` |
| Last run | Date of the last successful run, updated by the engine |
| Runs | Count of successful runs, updated by the engine |

Seeded rules (am1-am8):

- am1 "Assign new leads round robin": `lead.created` / `{}` / `assign.owner.round_robin`
- am2 "Create invoice when deal is won": `deal.stage_changed` / `{"stage":"Won"}` / `create.invoice.draft`
- am3 "Notify manager when stock runs low": `stock.low` / `{}` / `notify.manager`
- am4 "Send a birthday email to contacts": `contact.birthday` / `{}` / `send.email` (Off)
- am5 "Request a review when a job closes": `job.completed` / `{}` / `send.review_request` (Off)
- am6 "Chase overdue invoices": `invoice.overdue` / `{}` / `notify.manager`
- am7 "Weekly capacity digest": `schedule.weekly` / `{"weekday":1,"hour":9}` / `send.digest` (Off)
- am8 "Archive closed jobs": `job.completed` / `{}` / `archive.job`

## Approval workflows

Approval requests are their own built-in flow, not editable rule rows,
because the request rows themselves are the work items. The engine
handles `workflows:approval-workflows`:

- Status becomes Pending (or a row is created Pending) with a non-empty
  Approver and Request: a task "Approve: <Request>" is created for the
  approver (deduped by an open task with the same title) and a
  notification is written. Runs are logged under ruleId `approval`.
- Status becomes Approved or Rejected: a notification logs the decision.
- Manual run: POST `/api/automations/run` with ruleId `approval` and the
  request rowId routes a Pending request again.

## Triggers

| Trigger | Fires when |
|---|---|
| `lead.created` | A deal is created with stage "New lead", or its stage changes to "New lead" |
| `deal.stage_changed` | A deal's stage changes (any stage) |
| `stock.low` | A product's "On hand" cell changes, and only if it is now below "Reorder at"; also checked by the tick |
| `job.completed` | A job's Status becomes "Complete" (cell edit or new row) |
| `invoice.overdue` | Tick only: invoice due date is past and status is not Paid or Draft |
| `contact.birthday` | Tick only, but contacts carry no birthday field, so it can never match today |
| `schedule.weekly` | Tick only, on the weekday in the condition (Monday by default) |

## Actions (native handlers, `src/lib/automation/actions.ts`)

- `assign.owner.round_robin`: sets the deal's owner to the next Active
  user in `users:users`, mapped through `owners.json`. The rotation
  pointer lives in `automation_state` under `round_robin.owner_index`
  and wraps. Brendan Steele is the business owner, not a rep, and is
  not in `users:users`, so he never enters the rotation.
- `create.invoice.draft`: creates a draft invoice in
  `accounting:invoices-and-payments` (next INV number after INV-2216),
  Amount = deal value, Amount paid 0, Amount owed = value, Due = today
  + 30 days, Status Draft, Location/Department/Project copied from the
  deal. The draft has no journal entry yet; sending it follows the
  normal quote-to-cash path.
- `notify.manager`: writes a notification-feed row addressed to the
  Manager-role user (Veronica Corningstone), linked to the record that
  triggered it. The text comes from the event, so one handler serves
  the stock and invoice rules.
- `send.email`: there is no email provider in the app, so v1 queues the
  message as a notification and says so plainly instead of pretending
  an email went out.
- `send.review_request`: a notification naming the company and job, so
  someone can send it. No email provider exists yet.
- `archive.job`: sets the job's Status to "Archived". Archiving is a
  status, not a delete, so the job stays findable.
- `send.digest`: one notification with this week's scheduled jobs and
  the open deal count.
- `approval.notify_approver` / `approval.notify_requester`: used by the
  approval flow (above).

## Where the engine is reached

- **Record events:** `POST /api/records` (create), `POST
  /api/records/batch` (upserts, with before-states captured first),
  `POST /api/seed-rows/cell` (cell edits, with column name and before
  value), `POST /api/seed-rows/create` and `POST /api/seed-rows`
  (new rows) call `handleAutomationEvent()` after COMMIT. Engine errors
  are caught so they never fail the user's save, and one rule's failure
  never blocks the others. The engine writes through direct SQL
  (store.ts), never through the API routes, so its own writes cannot
  re-trigger it.
- **Tick:** `POST /api/automations/tick` evaluates the time-based rules
  (overdue invoices, low stock, weekly digest). The client calls it
  once per app load, fire and forget. Every time-based action is
  deduped to once per day per target through `automation_runs`, so
  repeated ticks are harmless.
- **Manual:** `POST /api/automations/run` with `{ ruleId, db, dbKey,
  rowId }` runs one rule on demand. The UI shows a Run button on every
  row of the automations table. A rule marked Off does not run. For
  rules that need a record (round robin, invoice draft, archive,
  review request) the target rowId may be given, otherwise the engine
  picks the latest matching record (newest New lead, newest Won deal,
  most recent Complete job).
- **Log:** `GET /api/automations/runs` returns the run log, most recent
  first (limit query param, default 50, max 200).

## Tables

`automation_runs` (id, rule_id, rule_name, trigger_event, status,
detail, target_id, created_at) and `automation_state` (key, value).
Both are created in `ensureSchema` in `src/lib/seed.ts`. Run statuses
are Done, Failed, Skipped. A rule's Last run and Runs cells update on
every successful run, both server-side and in the client after a manual
run.

## Client (`src/app/erp/crm-app.js`)

- `api.runAutomation(ruleId, target)` and `api.tickAutomations()`.
- `rowActionsHtml` takes a third `dbKey` argument; on
  `workflows:automations` rows it adds a Run button, wired next to the
  delete binding.
- `addRecord` applies the engine's owner effect so a new lead shows its
  assigned owner right away.
- Board drags to Won toast the invoice-draft creation.
- `initCrmApp` ticks once after the first render.
- Other effects (notifications, tasks, invoice drafts) appear after a
  reload; the client does not refresh them live in v1.

## Native only (Dec 9, 2026)

Automation is native only. The Dec 6, 2026 plan to embed the Activepieces
flow engine as module 13 was superseded Dec 9, 2026: no Activepieces
inside Actus, no n8n embedded or integrated, no third-party flow engine.
Actions resolve through registered providers first and fall back to the
native handlers in `src/lib/automation/actions.ts`; nothing is registered
by default, so v1 runs with no outside server. Any future automation to
outside services (Gmail, Slack, and similar) needs Actus's own native
connectors, not a third-party engine. `send.email` and `send.digest` stay
as in-app notifications in v1 because Actus has no email provider yet.

## Known limitations

- Contacts have no birthday field, so the birthday rule can never match
  until one is added.
- The Monday digest's `hour: 9` is a preference, not a gate: the tick
  runs on app load, not on a clock, so a Monday tick runs the digest
  once that day whenever the app is opened.
- Effects other than the owner patch and the invoice-draft toast appear
  after a reload, not live.
- A rule's Condition only supports equality on `stage`, `weekday`, and
  `hour`. More operators are a later addition, not a v1 gap.
