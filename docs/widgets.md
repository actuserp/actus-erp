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
