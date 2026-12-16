# Build an Actus widget package

For a coding agent or developer outside the Actus repository.
A widget is one declarative `widget.json`. No JavaScript, no HTML,
no handlers, no keys, no customer or business IDs in the package.
Business bindings (which database feeds a source) are chosen at
installation inside Actus.

## Validate and preview offline

From the Actus repository:

```sh
node scripts/widget-cli.mjs validate examples/widget-package/widget.json
node scripts/widget-cli.mjs preview examples/widget-package/widget.json examples/widget-package/sample-records.json
node scripts/widget-cli.mjs schema > widget-manifest.schema.json
```

Validation errors name the field path, for example
`dataSources[0].filter.field: Field "total" is not allowed...`.
Preview applies each source filter, sort, pagination, and
aggregate to your sample records. Nothing is saved.

## Install privately, no core edits

In Actus, open Widget Library, paste or upload `widget.json` in
the private draft editor, preview it, then Save to My Library as
a main tab or sub-tab. Private installs never enter the community
review queue. Sharing later creates a separate sanitized package.

## Contract

- `manifestVersion: 2` adds typed `dataSources` and `actions`.
  Version 1 packages keep working unchanged.
- Sources read only declared fields through typed adapters.
  Actions are typed server handlers: task creation, approval
  request/decision, starting a published workflow, internal
  notifications, record creation. Unknown actions fail validation
  with an explanation. Payments and outbound calls are never
  widget actions.
- Money is integer minor units. A threshold filter uses strict
  greater-than: `amountCents gt 100000` excludes exactly $1,000.00.
- Custom code beyond the manifest is not available yet. Generate
  a manifest package locally (this example) and test it with the
  CLI; a separately isolated worker is a reviewed proposal, off
  until separately approved.
