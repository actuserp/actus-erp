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
`timer`, `form`, `list`, `stat`.

Permissions: `data:read-own`, `data:write-own`, `records:read-counts`,
`records:create`, `audio:play`, `timer:run`, `network:none`. Declare
only what you use. A block that needs a permission you did not declare
fails validation.

Categories: Media, Reporting, Productivity, Forms, Finance, Operations.

## Security model

- Signed manifests. A tampered package fails verification.
- Sandboxed iframe, strict CSP, no network from inside the widget.
- Data is scoped to one business. A widget in one business can never
  read another business's data.
- Record access is counts only, and only when declared and approved.
- Removing a widget removes its tab; its data is kept or deleted, the
  installer's choice.
