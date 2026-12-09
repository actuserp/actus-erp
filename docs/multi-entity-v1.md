# Multi-entity workspaces, v1 (Part 3)

One login, one database, many legal entities. Copy the research report's
recommendation (`research_notes/erp-multi-entity-locations-departments-20261207-1821/report.md`):
Notion's switcher + Odoo/ERPNext's one-database/multi-company model.
A separate legal entity = a separate set of books; location, department
and project are tags inside one entity's books.

## Entity mapping (decided)

- **Entity 1 — My Business LLC** (fictional sample business). Owns
  all pre-existing seeded data: the 26 non-BPIC CRM companies, all deals
  and contacts except the one BPIC contact, and every non-`bpic:*` database.
- **Entity 2 — Business Process Improvement Consultant (BPIC)**. The
  `crm:companies` record `co27` (type "Own business") plus all 11 `bpic:*`
  databases (395 rows). This fits because BPIC joined CRM as "Own business"
  and its Notion data already lives in its own `bpic:*` databases.

No rows were deleted or orphaned. All existing seeded data still works;
databases without an Entity column default to Entity 1.

## Where things live

- Entities: new database `users:entities` (NOT `settings:entities` — there
  is no settings module; the Users module already owns `users:multi-company`).
  Columns: Entity, Legal name, Tax ID, Base currency, Fiscal year-end,
  Invoice prefix, Bank accounts, Status. The old `users:multi-company`
  placeholder list is untouched (legacy sample, not the store).
- User access: new database `users:entity-access` (User, Allowed entities,
  Default entity). Ron Burgundy and Veronica Corningstone: both entities,
  default Entity 1. Brian Fantana, Brick Tamland: Entity 1 only. Champ Kind:
  Entity 2 only (the no-access demo case).
- Chart of accounts: `accounting:chart-of-accounts`, final columns
  Account, Code, Type, Balance, Entity. 35 rows for Entity 1: the 33-row
  canonical template plus 1400 Due from related entities (Asset) and 2100
  Due to related entities (Liability), design-only, no automation. One
  correction to the contract list's source data: the old seed had
  "1200 Accounts receivable"; the canonical list assigns 1200 to Prepaid
  expenses, so AR is now 1100. The 5 old rows kept their labels/balances.
- Per-entity CoA copy: CODE in `src/lib/seed.ts` (`copyChartOfAccounts`),
  never hardcoded rows. At seed time, for each entity beyond the first, it
  copies Entity 1's rows as they are, with new ids (`ac1-ent2`, …),
  zero balances, and the new entity's tag. The copy also rewrites
  `cells[0]` to the new id: the client keys rows by `cells[0]`, so leaving
  the original id would make the two entities' copies collide.
- Journal entries: final header shape Entry, Date, Memo, Entity (totals
  moved to lines). Journal lines: new `accounting:journal-lines`
  (Line, Entry, Account, Debit, Credit, Memo), 8 lines for je1–je4,
  mappings derived from each entry's memo (see seed data; provisional).
- Bank accounts: Entity column added; existing 4 are Entity 1, plus
  `ba5` BPIC operating (Entity 2, balance 0).
- Tags: Location (Fort Mill, Remote) + Department (Sales,
  Delivery/Operations, Admin) + Project added to CRM deals/contacts/
  companies (also Entity), `sales:sales-orders`, `sales:quotes-and-proposals`,
  `accounting:invoices-and-payments`, `accounting:expenses-and-receipts`
  (those two also got Entity), `projects:projects` and `projects:jobs`
  (Location + Department only; a project IS the project dimension).
  Project values come from `projects:projects` titles matched by company.
- NOT tagged: `accounting:journal-entries` carries Entity only — its header
  shape is owned by the shared contract with the native-accounting build,
  so Location/Department/Project on journal entries is deferred. `bpic:*`
  databases carry no per-row Entity column: entity is derived from the
  `bpic:` prefix (Entity 2), which avoids touching 395 rows.

## How it works in the app

- Switcher: `#entitySwitcher` in the topbar (`CrmApp.tsx`), rendered by
  `crm-app.js` (`renderEntitySwitcher`). Shows the active entity + legal
  name at all times, offers only the viewing user's allowed entities, and
  new records default to the active entity (seed rows via `addSeedRecord`,
  CRM records via `addRecord`). A "Viewing as" select next to it previews
  another user's access — there is no login screen in this local app, so
  this is the v1 stand-in for "who is signed in".
- Permissions: `seedRowVisible` (seed tables + record panel) and
  `crmRecordVisible` (CRM lists + record panel). A user with no access to
  an entity sees none of its rows at all. CRM customers/contacts/deals are
  shared across entities by default; only a company of Type "Own business"
  (and its deals/contacts) is entity-owned and hidden. Empty tables
  explain themselves via `entityScopeNote`.
- Combined reports: `src/lib/entity-reports.ts`
  (`computeCombinedReports`, shared contract math) computed server-side in
  `src/lib/state.ts` and shipped in the boot payload as `entityReports`;
  rendered by `renderCombinedReports` at
  `#/accounting/combined-reports`. One column per entity + total, labelled
  "Intercompany balances are NOT eliminated" and "Consolidation assumes
  the same fiscal calendar in all entities (v1)". The P&L is year-to-date
  (opening Income/Expense activity on the chart of accounts plus all
  journal lines, the same convention as the native full-year P&L); the
  balance sheet is opening balances + lines, with year-to-date net income
  carried into retained earnings, and it balances against the native
  accounting balance sheet (Entity 1: assets $133,489 = liabilities
  $11,120 + equity $122,369, YTD net $213,619). A difference is still
  shown honestly if opening balances are ever genuinely incomplete.
- Fiscal year-end and tax settings are stored per entity in
  `users:entities`; consolidation assumes the same calendar in v1.

## Deferred (not built)

Per-entity roles; multi-currency (one base currency per entity only);
intercompany automation and eliminations; warehouses/bins/lots/serials;
branch-as-a-company; separate database per entity.

## Merge notes for the parent

- This branch ALSO expands the CoA to the canonical template and creates
  `accounting:journal-lines` + the final journal-entries header, which the
  shared contract assigns to the native-accounting worker. The two copies
  should be identical by contract; if they differ, take the accounting
  worker's line mappings and keep this branch's CoA copy code and reports.
- `research:features` f9 (Multi-subsidiary consolidated financials) and
  `research:modules` m61 (Multi-location) / m63 (Multi-company) describe
  this work. They were NOT flipped; flip them when the batch lands.
- Client-side entity filtering was verified by code inspection + the
  server payload only; it needs a live-browser check (switcher, view-as,
  combined report render) before being called done.
