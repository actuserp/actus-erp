# Actus MCP server

Actus exposes an MCP server so AI assistants can read the business
data, draft and schedule social posts, and edit the website. The
business-data tools are read-only; the social and website tools can
write, but only with a per-connection token (below).
A call to any other tool name is refused.

## Endpoint

```
POST http://localhost:3000/api/mcp
```

Transport: **Streamable HTTP**, MCP protocol `2025-11-25` (negotiated
with the client; older client versions the SDK supports also work).
Stateful: the server answers `initialize` with an `Mcp-Session-Id`
header; the client sends that header on later requests. `GET` on the
same URL opens the server-to-client SSE stream; `DELETE` ends the
session.

MCP is **off by default** (Batch A P0, Dec 14, 2026). An owner turns
it on per business in the AI settings, and every tool, read or write,
needs a per-connection token bound to that business. A token created
for one business can never read or write another business, and a
request that names a different business is refused. Revoking a token
stops it on the next request. Installs that had already saved MCP on
keep that choice; installs with no saved choice start off. Tokens
created before this change have no `read` scope, so recreate them
with the read scope checked before using the read tools.

## Read tools (token with the `read` scope)

| Tool | What it does |
| --- | --- |
| `list_databases` | Every database (3 CRM + all seeded) with key, module, label, row count. |
| `get_record` | One record by database key and id, with columns and display values. |
| `list_records` | Rows of a database, `limit` 1-200 (default 50), `offset` (default 0). |
| `search_records` | Text search across columns; `dbKey` optional to search one database only; at most 50 matches. |
| `run_saved_search` | Run a saved search (chart or report) by id or name; returns rows, groups, totals. Read-only: it does not stamp the search's Last run date. |
| `list_pages` | Every website page, with its Puck JSON body. |
| `get_page` | One website page by id, with its Puck JSON body. |
| `list_posts` | Every website post, with its Puck JSON body. |
| `list_templates` | Starter templates a new page can be created from. |
| `list_media` | The website media library. |
| `get_seo` | SEO title, meta description, keyphrase, and schema for a page or post. Defaults from the title when nothing was set yet (`exists: false`). |
| `list_social_connections` | The connected LinkedIn and Facebook accounts (network, label, and for Facebook the Page id). No tokens are returned. |
| `list_social_posts` | The social posts in the Social media database, with an optional status filter (Draft, Scheduled, Publishing, Published, Failed). |

## Write tools (token required)

Social posts are scheduled by date: the scheduler publishes a
Scheduled post on its date at the next tick, not at a time of day.
Drafting needs a connected account for the post's network (a LinkedIn
account, a Facebook Page); a draft for a network with no account is
refused. A scheduled date must be today or later.

All website write tools speak the same Puck JSON the visual editor
uses: `{ content: [...blocks], root: { props: {...} } }`. The AI never
writes raw HTML or CSS, so anything it builds stays editable by hand
in the editor. A body that is not valid Puck JSON is refused.

| Tool | What it does | Needs |
| --- | --- | --- |
| `create_page` | Create a page from a title, slug, and optional template or Puck body. Always a **draft**. | `pages` scope |
| `update_page` | Change a page's title, slug, or Puck body. Never publishes. | `pages` scope |
| `publish_page` | Publish a page, making it live. | publish permission |
| `create_post` | Create a post. Always a **draft**. | `posts` scope |
| `update_post` | Change a post's title, slug, category, or Puck body. A status change to Published needs publish permission. | `posts` scope |
| `upload_media` | Upload a file (base64) to the media library; 10 MB max. Returns the `/api/uploads` URL. | `media` scope |
| `update_seo` | Set SEO title, meta description, keyphrase, and schema for a page or post. | `seo` scope |
| `draft_social_post` | Draft a social post for LinkedIn, Facebook, or both. Always a **draft**: it never publishes until it is scheduled. | `social` scope |
| `schedule_social_post` | Schedule a social post for a date, or set the date on an existing Draft (or Failed) post. Without an id it creates a new post already scheduled. | `social` scope |

Draft-first: creates and updates always produce drafts, so AI
experiments never touch the live site. A human reviews and publishes,
or a token with explicit publish permission publishes directly.

Every write is logged to the `website:ai-change-log` database (which
connection, which tool, what changed, when). Updates snapshot the
previous Puck body into `website:page-versions` when that database
exists, so a change can be restored; until the versions database lands
the log is the record of what changed.

## Tokens: setup and scopes

Create a token in Actus: **Settings, MCP tokens**. Pick a name (the
AI tool, e.g. Claude Desktop), the scopes, and whether it may publish.
The token is shown **once** at creation: copy it into the AI tool's
configuration, because Actus cannot show it again. Only the token's
SHA-256 hash is stored, never the token itself. Revoke a token from
the same page; it stops working immediately.

Scopes (what a token may do, always inside its one business):

- `read`: read records, pages, posts, media, and social posts.
- `pages`: create and update pages.
- `posts`: create and update posts.
- `media`: upload media.
- `seo`: update SEO fields.
- `social`: draft and schedule social posts.
- Publish permission (separate yes/no): `publish_page`, and
  publishing a post through `update_post`. A token without it is
  draft-only.

Send the token on every MCP request:

```
Authorization: Bearer actus_mcp_...
```

A call with no token, an unknown or revoked token, MCP turned off
for the token's business, or a token without the needed scope is
refused before any tool runs.

## REST equivalents

For AI tools that do not speak MCP, the same operations are a REST
API under `/api/website`, behind the same Bearer token check:

| Operation | Route |
| --- | --- |
| List / create pages | `GET` / `POST /api/website/pages` |
| Get / update a page | `GET` / `PATCH /api/website/pages/<id>` |
| Publish a page | `POST /api/website/pages/<id>/publish` |
| List / create posts | `GET` / `POST /api/website/posts` |
| Get / update a post | `GET` / `PATCH /api/website/posts/<id>` |
| Publish a post | `POST /api/website/posts/<id>/publish` |
| List templates | `GET /api/website/templates` |
| List / upload media | `GET` / `POST /api/website/media` (multipart file, or JSON `{ filename, data, alt }` with base64 data) |
| Get / update SEO | `GET /api/website/seo?target=<id>` / `PUT /api/website/seo` |
| AI change log | `GET /api/website/ai-change-log` |

Writes return 401
with no token or an unknown token, and 403 when the token lacks the
scope or publish permission. Token management itself
(`GET` / `POST /api/website/tokens`, `DELETE /api/website/tokens/<id>`)
is local-only, used by the Settings page.

## Connecting

**MCP Inspector** (for testing):

```sh
npx @modelcontextprotocol/inspector
```

Then connect to `http://localhost:3000/api/mcp` with transport
Streamable HTTP. Add the `Authorization: Bearer ...` header to use
the write tools.

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "actus": {
      "url": "http://localhost:3000/api/mcp",
      "transport": "http",
      "headers": {
        "Authorization": "Bearer actus_mcp_..."
      }
    }
  }
}
```

**Claude Code:**

```sh
claude mcp add --transport http actus http://localhost:3000/api/mcp --header "Authorization: Bearer actus_mcp_..."
```

## What is not here yet

- The Stripe and recurring-billing endpoints being built in parallel
  are not exposed over MCP yet; they get added after that work merges.
- Records are returned as stored, across entities; the Entity column
  is included where the database has one. Entity-scoped reads are a
  follow-up.
- The page-versions database and one-click restore UI land with the
  editor (builder A); until then the AI change log records every
  change and updates snapshot the previous body when the database
  exists.

## Smoke tests

With the app running on port 3000:

```sh
node scripts/check-mcp.mjs
node scripts/check-mcp-write.mjs
```

`check-mcp.mjs` initializes like a real MCP client, lists the tools,
calls each read tool, and confirms a write attempt without a token is
refused. `check-mcp-write.mjs` creates a draft-only token and a
publish token, creates a draft page over MCP with the draft token,
confirms no-token and wrong-token calls are refused, confirms
publishing with the draft-only token is refused and with the publish
token succeeds, and repeats the same checks over the REST API.
