# Admin Modules tab (feature f18)

Settings, admin only, at `#/modules` (linked from the Settings page). Lists all
100 research modules grouped by the 13 sidebar categories, with on/off toggles.
Shipped Dec 7, 2026; research:features f18 is Shipped.

## How it works

Which modules are on is data, not code.

- `research:modules` (seed-data/seed.json) carries two extra columns at the
  end: `Category` (the sidebar category id, e.g. `crm`) and `Enabled`
  (`On` / `Off`, default `On`). Both are `chip` columns, so they render as
  pills in the Research, Modules table and are editable there too.
- `seed-data/subpages.json` tags every page in the 13 sidebar categories with
  the research module that owns it (`"module": "mXX"`). The Research and BPIC
  pages have no tag and always show.
- A page shows only when its research module is on. A sidebar module shows
  only while at least one of its pages is on. Turning off every module in a
  group hides that group from the sidebar.
- Turning a module off hides its pages from the sidebar and from All
  databases. Its data stays in the database untouched and comes back the
  moment the module is switched on again.
- Three modules have no page yet (m78 NPS, m91 Plugin system, m94
  Accessibility tools). Their toggle records a preference for when the page
  exists; the tab says so on those rows.

## Gating

There is no real sign-in yet. The tab is gated on the existing local-admin
concept: the local user shown on the Account page carries a role
(`currentUserRole`). Only a local user with the Admin role sees the toggles.
Anyone else gets a plain message naming who they are signed in as and a link
to the Account page, where the local user can be switched. Real accounts
arrive with module 11.

## Where the visibility lives (src/app/erp/crm-app.js)

- `researchModuleEnabled(id)`, `researchModuleCategory(id)`,
  `modulesWithPages()`, `subpageVisible(sub)`, `seedDbVisible(moduleId, key)`,
  `visibleDatabaseCount()`, `moduleVisible(m)`, `rawSub(moduleId, key)`.
- `subList()` carries the `module` field and filters hidden pages. That one
  filter drives the sidebar, the second sidebar, module overviews, and the
  registry (all of them read `subList` / `findSub`).
- `renderSidebar()` renders only `MODULES.filter(moduleVisible)`.
- `registryRows()` returns `{ rows, hidden }`; All databases skips hidden
  databases and shows a hidden-count note.
- `renderPage()` falls back to the first page that is on when the module or
  page on screen was switched off. `stateFromHash()` treats a hidden page as
  a redirect to its module, not a dead link.
- `allDatabases()` is deliberately NOT filtered: it feeds relation targets
  and link pickers, so a database a map step or relation already points at
  keeps resolving while its module is off.

## Toggle write path

The toggle updates the in-memory `research:modules` row and saves with
`api.saveSeedCell("research:modules", rowId, enabledSeedIdx, "On"|"Off")`,
then calls `renderPage()`, so the sidebar re-renders from the enabled set
immediately. The Enabled column index is found by label
(`researchModuleCols()`), not hardcoded.

## Reseed warning

A reseed restores the seed, so any toggles changed in the app are reset to
the seeded `On` values. That is the same behavior as every other seeded
value; the Admin tab is the place to change them again.
