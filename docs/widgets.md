# Actus widgets

A widget is an installable sub-tab, like a plugin. Vibe-code one with
your AI coding tool for exactly what your business needs, then either:

1. **Offer it to the library.** Submit your GitHub repo, pull request,
   or `widget.json` file in the Widget Library. Automated security
   checks run, then it waits in the review queue. Brendan approves
   widgets for the **core** library; approved **community** widgets
   are available to everyone with a Community badge. Review can
   approve for core, approve as community, request changes, or reject.
2. **Install it privately.** Paste your GitHub URL under "Install a
   private widget from GitHub". No library approval needed. It belongs
   to your business only and never lists for anyone else.
3. **Draft it in Actus.** The private draft editor takes a pasted or
   uploaded `widget.json` (or an AI-builder draft), validates it,
   previews it with sample data, and **Save to My Library** installs
   it just for you as a main tab or a subtab, with no review queue.
   Submitting for review is the separate, explicit sharing step.
   Every saved version stays listed; reinstalling a prior version
   keeps the widget's data and approval history.

## Package format

One JSON file named `widget.json` (or `actus-widget.json`) at the repo
root. Declarative only: no JavaScript, no HTML, no handlers. The
runtime renders known block types inside a sandboxed iframe and
enforces the permissions you declare.

```json
{
  "slug": "morning-show",
  "name": "Morning Show",
  "version": "1.0.0",
  "description": "An audio-only podcast player as its own tab.",
  "category": "Media",
  "icon": "mic",
  "author": "Your name",
  "permissions": ["audio:play", "data:read-own", "data:write-own", "network:none"],
  "parentKey": "library",
  "blocks": [
    { "type": "heading", "title": "Morning Show" },
    { "type": "audio-player", "title": "Now playing", "src": "" },
    { "type": "form", "title": "Save an episode", "fields": [
      { "key": "title", "label": "Episode title", "kind": "text" },
      { "key": "url", "label": "Audio URL (https)", "kind": "text" }
    ] },
    { "type": "list", "title": "Saved episodes" }
  ]
}
```

Block types: `heading`, `text`, `audio-player`, `chart`, `calculator`,
`timer`, `form`, `list`, `stat`, `approval-queue`.

Permissions: `data:read-own`, `data:write-own`, `records:read-counts`,
`records:create`, `approvals:request`, `approvals:decide`,
`audio:play`, `timer:run`, `network:none`. Declare only what you use.
A block that needs a permission you did not declare fails validation.

A `form` block with `"targetDb": "crm:deals"` and `records:create`
creates one real deal per save (title, value, stage, next-step date,
company, contact). Saves are idempotent: a retry returns the same
deal. Other targets are refused at validation until a typed action
exists for them. A form without `targetDb` saves to the widget's own
list with `data:write-own`. Save is a button or Enter in the sandboxed
frame, never a form submission, and a failed save keeps the input.

An `approval-queue` block (`"sourceDb": "sales:sales-orders"`,
optional `eligibleStatuses` and `processMapId`) lists eligible
orders. Staff with `approvals:request` request approval and pick the
published process to start; only a Manager or Admin with
`approvals:decide` decides. Approval starts that process exactly
once and records who acted; rejection requires a reason and returns
the order to the eligible list. This is the Dispatch Approval shape
the AI builder drafts from an approval prompt.

Categories: Media, Reporting, Productivity, Forms, Finance, Operations.

## Releases and installs

Every submitted package is an immutable release, named by slug,
version, owner scope, and manifest checksum. A release can never be
overwritten: submit a changed package under a new version. The
catalog (approved and private releases) and the review queue
(pending releases) are separate, so a pending v3 never hides an
installable v1, and a maintainer reviews and promotes one exact
release at a time.

An install pins one exact release. Publishing a newer release
changes nothing for existing installs; the library shows the update
and the install moves only when someone chooses Update. A business
install and a just-for-me install of the same widget are separate,
with separate tabs and data. Disabling a widget keeps its install
and data; removing it removes the tab, and its data is kept or
deleted, the installer's choice.

## Signing key

Packages are signed with a dedicated deployment key,
`ACTUS_WIDGET_SIGNING_SECRET` (at least 32 characters; generate one
with `openssl rand -hex 32`). There is no fallback key and no shared
development secret. Without it, widget signing and verification
block with setup instructions and the doctor fails its environment
check. Set it in `.env.local` locally and in the deploy environment
in production, and keep the same key across restores: a backup's
widget packages are revalidated against it on restore.

Rotating the key:

1. Set `ACTUS_WIDGET_SIGNING_SECRET` to the new key and
   `ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS` to the old key. Restart.
   Packages signed with the old key still verify.
2. As an Admin or Manager, run the signature revalidation action
   (`revalidate-signatures` on the widgets API). Every release that
   verifies under the previous key is re-signed under the new key;
   anything that verifies under neither is named and left alone.
3. Remove `ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS` and restart.

Rotating any other key (Supabase, Stripe, and so on) never affects
widget packages.

## Security model

- Signed manifests. A tampered package fails verification and
  cannot list, install, or run.
- Sandboxed iframe, strict CSP, no network from inside the widget.
  The runtime script is compiled and tested as the browser receives
  it, and a failed save keeps your typed entry in place.
- Data is scoped to one business. A widget in one business can never
  read another business's data. The bridge authorizes every call
  against the exact installed release: a disabled widget, a stale
  tab, or another user's personal widget changes nothing.
- Record access is counts only, only for a source declared in the
  signed manifest, and only through its authorized adapter. The
  Pipeline Chart counts open deals by their stage column for the
  install's business only.
- Backups include widget packages, installs, and data. A backup
  from before widgets restores with an explicit warning that it
  removes the target install's widgets.

## Manifest v2 contract (W01)

`manifestVersion: 2` adds typed `dataSources` and `actions` to the
same signed, pinned package. Version 1 packages keep reading,
signing, and pinning exactly as before. One allowlist drives the
JSON Schema, the local validator, the offline preview, and the
server capability catalog (`POST /api/widgets` action `contract`).

```sh
node scripts/widget-cli.mjs validate examples/widget-package/widget.json
node scripts/widget-cli.mjs preview examples/widget-package/widget.json examples/widget-package/sample-records.json
node scripts/widget-cli.mjs schema
```

Validation errors name the field path. Unknown actions and source
kinds fail with an explanation of what is supported. Exported
manifests never carry customer or business IDs, API keys, tokens,
or notification endpoints; stable bindings (which database, which
columns) are chosen at installation and stored per install
(`binding-save`, manager only, optimistic revision). Privileged
actions run through server handlers bound to the signed release,
install, business, role, and record, with transaction receipts
and idempotent retry; success shows only after acknowledgement.
A disabled widget cannot execute actions.

Custom code beyond the manifest is a separately reviewed proposal
and is off: generate a supported manifest locally with the CLI
instead. The proposed worker would be isolated, capability-limited,
resource-bounded, with no default outbound network and no customer
secrets, reviewed per version. The library page states this limit.

Recovery: disabling new manifest execution keeps old packages and
stored widget data available; installs stay pinned to their exact
release and can roll back to the last compatible version after a
schema dry run.

## Three applications (W02)

Three requests produce three different v2 manifests, proposed with
their data, roles, actions, costs, and unsupported parts shown
before validation. Deterministic templates are labeled and work
offline; a provider may only propose a structured manifest when
the assistant is enabled, a human approves the install, drafts
persist privately, and no provider key enters the package.

1. **Dispatch Approval** lists eligible sales orders with due
   date, customer, staffing, and status. Staff request a
   Dispatcher or Operations Lead review, excluding the requester.
   Approval starts exactly one selected published installation
   workflow linked to the order. Rejection requires a reason and
   alerts the requester through the notification outbox.
2. **Invoice Review** reads only the bound supplier invoice
   source, in the business currency, strict greater-than in minor
   units: $1,000.01 routes to the assigned Accounting Reviewer,
   exactly $1,000.00 does not. No payment is issued. With no
   suitable source bound it shows a binding step and never
   substitutes sales orders.
3. **Retainer Exceptions** joins approved project hours to the
   client agreement and reporting week, showing revenue
   allocation, actual labor cost, and margin with a source link.
   Unapproved time is excluded; missing rates and currencies are
   flagged. One follow-up task per client, agreement, and period,
   written only after a person confirms.

Each adapter can be disabled independently by disabling its
install; existing records and approval history are retained, and
the last compatible version can be reinstalled.

## Private install and team adoption (W03)

My Library separates drafts, personal installs, this business's
installs, and discoverable releases, with preview, source,
requested permissions, author, placement, version history, change
summary, update, and rollback. Local upload, paste, and the GitHub
flow all work; private installs stay out of the community queue.

Placement is a main tab or nested under an eligible module or
custom parent in the same business. Cycles and cross-business
parents are refused; Website post types stay within Website; a
hidden parent keeps its children and their data.

Personal data stays private. Team approvals need a business-scoped
install or a clearly labeled team queue. A manager explicitly
authorizes business placement (`adopt-team`), the team install
starts with a fresh store, and personal records move only through
a deliberate reviewed migration. Community submission creates a
separate sanitized package with no record data, business IDs,
tokens, or internal notification endpoints.

Removal offers Cancel, Remove and keep data, and separately
confirmed Remove and delete data. Approval history is retained.
Updates run a schema migration dry run first; rollback preserves
data, and an incompatible move is refused before anything changes.
