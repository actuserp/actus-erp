# Project profitability, computed live (feature f22)

Per-job revenue, cost, profit and margin, computed live from the jobs,
time entries, expenses and invoices in state on every render. Nothing
about profitability is stored: the two reporting tables
(`reporting:job-costing-and-profitability` and
`reporting:client-profitability`) have empty seed tables, like the
computed accounting reports, and their rows are derived.

## The math

- **Revenue per job** = sum of linked invoice Amounts.
- **Time cost** = sum over the job's time entries of hours x the person's
  Cost rate (`users:users`). A person with no rate uses $60/hour.
- **Expense cost** = sum of linked expense Amounts.
- **Total cost** = time cost + expense cost. **Profit** = revenue - total
  cost. **Margin** = profit / revenue, blank when the job has no revenue
  yet.

The link is the **Job** relation column on invoices and expenses, written
as a marker like `@sb:projects:jobs:j1`.

## Where the numbers show

- **Reporting > Job costing and profitability**: one row per job of the
  active entity, most profitable first, with totals and an unattributed
  note. **Reporting > Client profitability**: one row per client, most
  profitable first.
- **Projects > Jobs table** and **CRM > Companies table**: Revenue, Cost,
  Profit and Margin columns, computed in the row's own entity (those
  tables are shared across entities by design).
- **Job record panel** and **company record panel**: a "Profitability
  (live)" section with the same numbers itemized, so a total can be
  checked line by line.
- **CSV export**: `/api/csv?dbKey=reporting:job-costing-and-profitability`
  (and `...:client-profitability`) serves computed rows from the server
  mirror, with `?entity=` for the other entity.

## Entity and attribution rules

- A job's entity comes from its company; an invoice counts when its
  company belongs to the entity being reported (invoices carry no Entity
  column). Time entries inherit their job's entity. Expenses use their own
  Entity column.
- A client's revenue is every invoice for that company in the entity,
  including invoices with no job link; its cost is the time plus expenses
  on that client's jobs only.
- Invoices and expenses with no job link are unattributed: they still
  count toward their client's revenue (invoices) but never toward a job's
  cost (expenses). The reporting pages list them instead of silently
  dropping them.

## Data model added

- `users:users` += **Cost rate** (money): Ron $95, Veronica $85, Brian
  $65, Brick $60, Champ $55 per hour. Fully-loaded internal cost rates.
- `accounting:invoices-and-payments` += **Job** (relation to
  `projects:jobs`): in1→j1, in2→j3, in4→j4, in6→j2; in3/in5 blank.
- `accounting:expenses-and-receipts` += **Job** (relation): ex1→j1;
  ex2/ex3/ex4 blank.
- The 12 static rows were removed from the two reporting tables (4 job
  costing + 8 client profitability); their columns are unchanged.
- `research:features` f22 flipped to Shipped.

No journal entries, no chart changes, no accounting anchors moved.

## Sample-data honesty

With the thin sample data (8 time entries, 4 expenses) the computed
margins run high (about 87-98%) because recorded costs are small next to
invoice values. The numbers tie to the data and the mechanism is what
matters. Do not pad the seed with extra time or expenses to make margins
look realistic: extra expenses would need balanced journal entries and
would move the accounting anchors.

## Files

- `src/app/erp/crm-app.js`: the "Live project profitability (feature
  f22)" section (computation, two reporting pages, two panel sections)
  plus hooks in `schemaFor`, `seedValueForCol`, `renderSeedCellForCol`,
  `recordValueForCol`, `crmCellHtml`, `seedPanelControl`, both table
  footers, `columnMenuFlow`, `deleteColumnFlow`, `propsPanelHtml`,
  `renderSubPage`, `openSeedRecord`, `openRecordIn`.
- `src/lib/profitability.ts`: the server mirror (same math, same
  shapes), used by the CSV export.
- `src/app/api/csv/route.ts`: computed CSV for the two reporting pages.
- `seed-data/seed.json`: the model additions above.

## Merge notes

- Computed columns are marked `computed: true` with a `profitKey`
  (`revenue`/`cost`/`profit`/`margin`) in `schemaFor`. They are excluded
  from the column menu's Rename/Delete paths and from the Properties
  panel's type/name/format editing, and `deleteColumnFlow` refuses them
  outright (its seed branch splices by `seedIdx` and would remove the
  wrong column). They still support Hide and Filter.
- The generic CSV export of the jobs/companies tables exports stored
  columns only; profitability CSV comes from the two reporting pages.
- `scripts/check-accounting.mjs` is untouched: it finds the Journal entry
  column by label, so the appended Job columns do not affect it.
