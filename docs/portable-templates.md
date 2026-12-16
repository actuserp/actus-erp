# Portable industry templates

Batch D, December 14, 2026. Scorecard IDs 3 and 10.

A template is one business's setup with none of its records, in one
JSON file (`kind: "actus-template"`, version 1). Export it from a
business, install it into another business in the same install or
into a fresh Actus, and the new business opens with the same
working setup and an empty book of business.

## What travels

- Modules and sidebar: workspace mode (starter or full), the module
  list, and every custom tab and sub-tab with its kind, icon, color,
  page blocks, and target. Report tabs are remapped to the installed
  dashboard or chart.
- Schemas, fields, and views: database definitions, user databases,
  custom fields with options and relation targets, renamed labels,
  hidden columns, column order, views with their settings, and the
  active view. Databases owned by another business's custom tabs
  stay behind, and so do deleted databases.
- Workflow builder canvases and SOPs: every canvas for the business
  (Current state only), with skill and SOP references remapped to
  the installed copies, plus the SOP library guides. A template
  exported before collect item 10 that carries legacy alternate
  designs has them preserved in the legacy design archive on
  install, off every screen.
- Automations and AI skills: automation rules with counters reset,
  skills with their versions, skill-to-task links, and the AI
  approval mode.
- Roles and permissions: role definitions, role tab permissions,
  per-column access by role, and page visibility by role.
- Dashboards: charts, reports, and dashboard layouts with blocks.
- Constraint mappings: stage meanings per source, so the constraint
  finder reads the industry's stages correctly from day one.

## What never travels

Zero customer rows and zero credentials, by construction. Export
reads setup tables only. CRM records, seed rows, journal lines,
bank feed, messages, process runs, and AI proposals are never read.
The only seed rows carried are allowlisted setup rows (automation
rules, SOP guides, roles, role tab permissions), with run counters,
view counts, and member counts reset. Credential tables are never
read: no AI keys, no social or bank connections, no payroll
originator settings. AI settings carry the approval mode only, and
installing never touches connected keys or the MCP switch. People
stay behind too: column access and page visibility carry roles
only, dashboard owners are blanked, and a scrub pass drops
credential-shaped keys, email addresses, record relation markers,
and the source business name from map graphs, page blocks, chart
definitions, and skill text.

Import refuses a file that carries a credential-shaped field
anywhere, or setup rows for a database outside the allowlist, so a
hand-edited template cannot smuggle records or keys in.

## Install twice, no duplicates

Every installed row gets a deterministic id from the template id,
the target business, and the source id. Writes are insert-or-ignore,
upserts of the same value, or union merges for column access.
Schemas, views, fields, and roles that already exist are kept as
they are; roles skip by name, so a fresh install keeps its seeded
Admin instead of doubling it. Column order, workspace mode, and AI
settings are only set when nobody has chosen yet, so an install
never overwrites the business's own arrangement and the starter
workspace logic stands. Installing the same template into the same
business a second time creates nothing and reports every item as
already present. Migration `0023_portable_templates.sql` records
each install per business in `template_installs`, which rides in
backups; the doctor applies it like the rest.

## Included: service business

The service business template ships with Actus: starter sidebar
with Jobs board, Dispatch, Job checklists, Quotes, a Service
playbook page, and an Operations dashboard; job, dispatch,
checklist, quote, order, and ticket schemas with fields and board,
calendar, and map views; a lead-to-paid process map with an
AI-assisted quote step; four SOPs; three automation rules; an AI
quote-drafting skill with an approved first version; Owner, Office,
and Estimator roles with tab permissions; quote-total column access
by role; operations charts; and constraint stage mappings for
deals, quotes, orders, tickets, and tasks.

## API and page

The Templates page at `/templates` installs the included template,
downloads an export, and imports a file with a preview first.
`GET /api/templates` lists included templates, the businesses the
caller may use by name, and what the selected business carries.
`GET /api/templates?export=1` downloads the setup file.
`POST /api/templates` takes `install-builtin`, `preview`, and
`import`. Every request is session gated and scoped to a business
the user may access; export and install need Admin or Manager.

## A01 and V01 additions (December 16, 2026)

Two reference configurations ship on the same build: local service
business and agency. Both are structure only. Website post types
and configurable widget bindings (source database, allowed fields,
operations) travel as structure; public post types may only point
at publishable content databases, and a binding never carries a
widget install, records, or credentials. Preview reports conflicts
before import, repeat installs create no duplicates, and
undo-builtin removes only configuration the template created in
that business, blocked while records live in its custom databases.
The capability catalog (`src/lib/capability-catalog.ts`) maps every
shipped module to owner, launch state, data footprint, permission
tests, UI proof, and backup coverage, and keeps loadable
configurations distinct from future industry research names.

AI actions are explainable and permissioned (`src/lib/ai-actions.ts`,
migration 0039): provider and model resolve from the business
settings plus the frozen step override, a gone key or unapproved
skill pauses visibly with a manual alternative and no silent
fallback, answers and proposals carry evidence pointers with an
as-of time and a before/after diff, proposal decisions recheck
access, expiry, revision, and edits, and AI and MCP writes switch
off independently. The business supplies its own provider; no
hosted provider arrangement is made.
