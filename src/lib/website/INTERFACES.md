# Website builder interfaces (builder F)

Self-contained pieces built by builder F (features 1-32). Other builders
(editor A, content model B, templates C, SEO D, MCP E) can use these
without waiting for F, and F's pieces work without theirs.

## Storage: seed-row databases (no new tables except preview tokens)

All website content lives in the standard seed-row tables (`seed_dbs` /
`seed_rows` / `record_meta`), so it appears in the ERP database views
like any other database. New seed DBs (all rows `wf-*`):

| Key | Columns | Feeds |
|---|---|---|
| `website:pages` | Title, Slug, Status, Publish at, Unpublish at, Author, Category, Updated, Content (JSON `{blocks:[]}`) | Public pages, admin |
| `website:posts` | Title, Slug, Category, Tags, Author, Status, Publish at, Unpublish at, Published, Excerpt, Content | Blog, related posts |
| `website:page-versions` | Page, Version, Created, Author, Snapshot (JSON), Note | Feature 1 revisions |
| `website:media` | File, Folder, Alt text, Type, Size, URL | Feature 6 media library |
| `website:testimonials` | Name, Role, Company, Quote, Rating, Photo | Feature 19 slider |
| `website:faqs` | Question, Answer, Category, Order | Feature 20 accordion |
| `website:offers` | Plan, Price, Period, Features, CTA, Featured | Feature 21 pricing tables |
| `website:forms` | Form, Type, Fields (JSON), Created | Feature 28 form builder |
| `website:form-submissions` | Form, Name, Email, Message, Created, Newsletter, CRM deal | Features 28, 32 |
| `website:case-studies` | Title, Client, Category, Results, Summary | Feature 26 |
| `website:portfolio` | Title, Category, Image, Description | Feature 27 |
| `website:locations` | Location, Address, City, Hours, Phone, Map | Feature 24 |

Reused seeded DBs (no new seed needed): `hr:job-postings` (feature 22
job board), `purchasing:products-and-stock` (feature 25 catalog),
`marketing:events` (feature 23 calendar), `hr:employees` (feature 18
team directory), `users:users` (feature 16 authors).

## Feature 1: revisions (coordination with builder A)

Builder A owns the editor's page-versions. F's fallback uses the same
table and row shape, so either side can read the other's rows:

- Row: `[id, pageId, version ("v1","v2",...), created (YYYY-MM-DD),
  author, snapshot (JSON PageContent), note]`
- `createRevision(db, pageId, content, author, note)` in
  `src/lib/website/content.ts` appends the next `v{n}`.
- `restoreRevision(db, revisionId, author)` writes the snapshot back
  onto the page and records a new revision of the pre-restore content,
  so a restore is itself undoable.
- REST: `GET /api/website/revisions?pageId=...`,
  `POST /api/website/revisions {pageId, content, author, note}`,
  `POST /api/website/revisions/[id]/restore`.

## Feature 3: draft preview tokens (coordination with builder B)

- Table `website_preview_tokens (token, kind, item_id, created_at,
  expires_at)` in `data/actus.db`, created by
  `ensureWebsiteTables(db)` in `src/lib/website/store.ts`.
- `createPreviewToken(db, kind, itemId)` returns 32 hex chars, 7-day
  expiry. `validatePreviewToken(db, token, kind, itemId)` checks it.
- REST: `POST /api/website/preview {kind, id}` returns
  `{token, url: "/site<slug>?preview=<token>"}`.
  `GET /api/website/preview?token=...&kind=...&id=...` returns `{ok}`.
- The public renderer serves a draft when `?preview=` validates; no
  login is needed and the token reveals nothing about the content.
- Builder B: extend this token (same table, same shape) rather than
  minting a second one; the editor can call `POST /api/website/preview`.

## Scheduling (feature 2)

`isLiveNow(status, publishAt, unpublishAt, now)` in
`src/lib/website/content.ts`. Live = status Published/Scheduled AND
now inside `[publish_at, unpublish_at)`. The public renderer calls it
on every render; scheduled items flip live with no editor visit.

## Content API (features 4, 5, 9)

- `GET /api/website/content?kind=pages|posts&status=&q=` — list rows.
- `POST /api/website/content {kind, ids, action: publish|trash|restore|categorize, category?}` — bulk.
- `GET|PATCH|DELETE /api/website/content/[kind]/[id]` — read, update
  fields by column label (`{fields: {Status: "Draft", ...}}`), trash.
- `POST /api/website/content/[kind]/[id]/duplicate` — copy as Draft,
  title prefixed "Copy of", slug suffixed `-copy`.
- `POST /api/website/content/[kind]/[id]/restore` — Trashed back to Draft.

## Media (features 6, 7)

- `GET /api/website/media?folder=` lists `website:media` rows.
- `PATCH /api/website/media {updates: [{id, alt}]}` bulk alt-text edit.
- Files are served by the existing `GET /api/uploads/[name]` route and
  uploaded through the existing `POST /api/uploads` route; the media
  library only stores metadata rows.
- Images render with `next/image` (`OptimizedImage` in
  `src/components/website/blocks.tsx`): built-in optimization, WebP
  where supported, lazy loading by default.

## Search (feature 10)

- `GET /api/website/search?q=&scope=admin|public` — admin scope scans
  pages, posts, testimonials, FAQs, jobs, products, events, case
  studies, portfolio, locations; public scope returns only live pages
  and posts. Backed by `searchAll(db, q)` in `content.ts`.

## Forms (features 28-32)

- `GET /api/website/forms` — form definitions (`website:forms`).
- `POST /api/website/forms/[id]/submit` — multipart form. Validates
  required fields, enforces conditional `showIf` visibility
  server-side (hidden fields are ignored), stores file fields via the
  uploads route into `data/uploads`, inserts a row in
  `website:form-submissions`, and creates a CRM contact + a "New lead"
  deal via `createCrmLead` in `content.ts` (same insert path as
  `POST /api/records`). Returns `{ok, submissionId, contactId, dealId}`.
- `POST /api/website/newsletter {name, email}` — stores a signup in
  `website:form-submissions` with Newsletter flag; **no live email
  provider is assumed**. Provider hook: when an email provider is
  connected, call it from `src/app/api/website/newsletter/route.ts`
  where the `// PROVIDER HOOK` comment marks the spot.
- `GET /api/website/submissions?newsletter=1` — submissions list.

## Blocks (features 8, 12-14, 19-21)

React components in `src/components/website/blocks.tsx`, all fed by
the seed DBs above: `VideoBlock`, `EmbedBlock` (YouTube/maps/social
via `embedFor` in `content.ts`), `CustomHtmlBlock` (sanitized by
`sanitizeHtml` in `src/lib/website/sanitize.ts`, allowlist, no new
dependency), `TableOfContents` (anchors from `tocFromBlocks`),
`RelatedPosts`, `AuthorBox`, `TestimonialSlider`, `FaqAccordion`,
`PricingTable`, `JobBoard`, `DirectoryListing`, `SearchBox`,
`InternalLinkPicker`, `FormBlock` (client-side conditional logic +
file upload), `NewsletterBlock`, `MediaLibrary`, `OptimizedImage`.

## Public routes

`/site` (index), `/site/[slug]` (page, scheduling + preview enforced),
`/site/blog/[slug]` (post), `/site/search`, `/site/author/[name]`,
`/site/jobs`, `/site/events`, `/site/locations`, `/site/products`,
`/site/case-studies`, `/site/portfolio`, `/site/contact` (form block).

## Admin

`/website-admin` — pages/posts tables with bulk actions, duplicate,
trash/restore, preview-link copy, media library with bulk alt-text,
forms and submissions, admin content search.
