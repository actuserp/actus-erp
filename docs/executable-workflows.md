# Executable workflows and AI at the step

Batch C, December 14, 2026. Scorecard IDs 13 to 20, 32, 33, 36, 38.

The process tree builder carries the BPIC builder experience in
Actus's own implementation: person steps are purple, tool steps
orange, AI steps red, with Current plus Future A, B, and C designs,
step cards showing minutes, runs, and monthly cost, routed arrows,
decisions with labeled branches, merges, and sub-processes.

## Compare and choose

Under the canvas, Compare designs shows labor hours, monthly cost,
wait per run, handling per run, and capacity (runs a month the
tightest human step carries at 160 hours) for all four designs.
A step the owner has not verified counts as an estimate, and the
table says so, so savings from unverified steps read as estimates.
Choose records which alternative the client picked, with who and
when.

## Publish and run

Publish freezes the design on screen as an immutable version.
Editing the drawing afterwards changes nothing a run uses;
publishing again makes the next version. A run binds to one job
or order title and record, and two runs of one map keep separate
histories. Starting the same run twice with one idempotency key
returns the same run.

Each task step queues for its role and queue. Start, complete,
reopen, pause, resume, and decision branch choices are step
events with timestamps, so waiting time, handling time, and
rework count are measured per step. An unclaimed step past its
response time escalates to its backup role on an escalation
check. A step with an SOP id and version cannot start until the
person acknowledges that version; a new SOP version needs a new
acknowledgment.

Execution modes per step: Human, AI-assisted, AI-executed, and
Automated. The mode is recorded on the step and drives costing:
AI-assisted adds reviewer time to token cost.

## AI skills and drafts

Skills version with a snapshot and example inputs with expected
results. Approving an older version is the rollback; history is
never rewritten. Run skill at a step calls the connected provider
(or takes a pasted draft) and saves the output as a proposal with
the model, cost, minutes saved, source text, and an expiry. A
named reviewer approves or rejects. Expired proposals and drafts
whose source changed are refused as stale. The panel shows
approval rate, error rate, total cost, and minutes saved from
approved drafts. Nothing is applied to a record by the draft
itself.

## Rule preview

Automation rules accept typed conditions,
`{"conditions":[{"field":"value","op":"gte","value":5000}]}`,
with eq, neq, gt, gte, lt, lte, contains, in, empty, and
not-empty. `POST /api/automations/preview` evaluates a rule
against a test record and returns the exact writes it would
make, writing nothing.

## API

`GET /api/process-runs?entity=&mapId=` lists versions, the
chosen design, runs, proposals, and metrics.
`POST /api/process-runs` actions: compare, publish,
choose-design, start-run, transition (start-step, complete-step,
reopen-step, choose-branch, pause, resume, escalate-check),
ack-sop, publish-skill-version, approve-skill-version,
skill-versions, run-skill, decide-proposal. Session gated and
scoped to a business the user may access. Publish, choose, and
skill versioning need Admin or Manager.

Migration `0022_executable_workflows.sql` is doctor-applied and
its tables ride in backups.
