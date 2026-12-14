# Custom tabs and the starter workspace

Decided Dec 13, 2026: the full tab set overwhelms new users, so a
fresh install and the Demo entity start minimal and grow as the
user adds tabs.

## Starter workspace

The starter workspace shows CRM (Deals, Contacts, Companies),
Processes (process trees and Workflows), Projects (Projects and
Tasks), Meetings, Library, and Constraints, plus My Day and
Settings so the app stays usable. Constraints joined the starter
set Dec 13, 2026. The defaults live in code, so existing
installs pick it up on upgrade with no migration, and an
explicit Off switch for the tab still wins. Everything else exists and starts hidden. Hiding a
tab never deletes its data.

Which entities start where:

- A fresh install opens in the starter workspace. Entity 1 is the
  Demo Company with Status `Demo`.
- The Demo Company (Entity 8 on Brendan's install) opens in the
  starter workspace for the same reason: an entity with Status
  `Demo` and no saved workspace choice uses the starter workspace.
- Existing businesses (BPIC Entity 2, MBP Entity 5, Actus Entity 6,
  Paddle Entity 7) keep the full workspace. No backfill runs and no
  saved visibility choice is overwritten.

Switch any entity: pick the entity in the left rail, open
**Add or hide tabs** at the bottom of the sidebar, and choose
**Use starter workspace** or **Use full workspace**. The choice is
saved per entity on the server and survives reload and restart.

In the starter workspace, turning one built-in tab on in
**Add or hide tabs** adds just that tab back. The entity stays in
the starter workspace until it is switched to full.

## Adding tabs

**+ Add tab** in the left rail adds a top-level tab.
**+ Add sub-tab** in the second sidebar adds a sub-tab under the
open tab. Each tab has a name, an icon, and an entity scope: it
belongs to the entity that was active when it was created and only
shows there.

Kinds:

- **Database**: a new table with Table, Board, Calendar, Map, and
  Chart views. It uses the same generic database screens, columns,
  filters, and chart views as every other database, and its rows
  carry an Entity column so they stay scoped to the entity.
- **Page**: a free-form page of heading, text, and to-do blocks.
- **Report**: an existing dashboard or saved chart, rendered
  against the active entity.
- **Link**: an existing database or page placed under this tab.
  The data stays where it was; the link is a second door to it.

Custom tabs can be renamed, hidden, shown again, and reordered by
drag in the sidebar or with the Up and Down buttons in
**Add or hide tabs**. The menu button on a custom sub-tab opens
rename, hide, and delete.

Deleting a custom tab that holds a database asks plainly what
happens to the data. The default keeps the data: the tab goes away
and the database stays hidden from the sidebar, still listed in
All databases. Choosing to delete the data too removes the
database and its records and cannot be undone. Deleting a page,
report, or link tab never deletes the thing it points at.
Deleting a top-level tab also removes its sub-tabs; their
databases are kept the same way.

## Hidden built-in tabs

Built-in tabs and sub-tabs hide and restore per user and per
entity in **Add or hide tabs**, with no data loss. A hidden
built-in tab stays reachable from the top search: the result says
the tab is hidden from the sidebar, and opening it shows the page.
Restore it in **Add or hide tabs** to keep it in the sidebar.

## Permissions, audit, backup

Adding, renaming, hiding, reordering, and deleting tabs takes an
editor role (Admin, Finance, Manager, or Field lead). Viewers see
the tabs and their contents. Column access rules still apply
inside custom databases. Every tab change and workspace switch
writes an audit event. The `workspace_tabs` and `entity_workspace`
tables ride along in backups.

## Migration

`0014_workspace_tabs.sql` adds the `workspace_tabs` and
`entity_workspace` tables. It is idempotent, and the doctor
applies it on launch. Before it applies, the app still opens:
Demo entities use the starter workspace by the status rule, other
entities use the full workspace, and custom tabs simply have
nowhere to save yet.

## Onboarding

The onboarding wizard keeps its module step and now says the
workspace starts with the standard tabs. Renaming the demo company
into a real business keeps the starter workspace, and a newly
created entity starts in the starter workspace too. A fuller
onboarding wizard that asks about tabs up front remains for later.

## Icon picker and polish fixes (Dec 13, 2026)

The tab icon choice is a visual picker: a filter box over a grid of
the rendered icons, plus a curated emoji set. Hover names each
choice, the selected choice is outlined, and arrow keys move
through the grid. Emoji store as `emoji:<glyph>` in the same icon
column as named icons, so no schema change was needed. Uploading a
custom icon image is deferred: there is no small per-tab image path
yet.

Fixes from the live workflow test: turning one hidden tab on no
longer switches on its whole module; custom database tabs resolve
after reload; custom rail tabs reorder between built-in modules by
drag or Up and Down; hidden tabs open from search by click or
Enter; editing a dashboard chart that sits on another dashboard
saves a copy for that dashboard; a kept custom database can be
deleted from All databases with a confirmation naming its record
count; Use starter workspace clears tab switches in the entity and
restores the standard starter set exactly, keeping custom tabs.

Adding a tab creates an Untitled tab immediately and opens its
page. The inline setup panel on that page holds the name, the
visual icon picker, blank choices first, preconfigured templates
(task tracker, contacts, inventory, content calendar, sales
pipeline chart, operations dashboard), and searchable existing
data sources with previews. Choosing a card configures the same
tab in place through the configure action. Leaving setup alone
keeps a usable page tab.
