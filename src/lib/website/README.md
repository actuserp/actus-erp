# Website builder — builder B: content model + publishing + public site

## Shared contract (with builder A)

A page/post body is stored as a JSON string of Puck data in the Body cell:

```json
{ "root": { "props": { "title": "..." } },
  "content": [{ "type": "Hero", "props": { "id": "Hero-1", "...": "..." } }],
  "zones": {} }
```

`src/lib/website/puck-data.ts` is the shared contract file (copied verbatim
from builder A's copy: types `PuckData` / `PuckComponentData`,
`WEBSITE_BLOCK_TYPES`, `validatePuckData`, `parsePuckBody`,
`stringifyPuckBody`, `makeBlock`, `createEmptyPage`). At merge time A's
copy is the canonical one; this copy exists so the public renderer and the
publish API can validate bodies before A's editor lands.

V1 block types (A's list): Hero, Features, Pricing, Testimonials, Faq,
Gallery, ContactForm, Footer, JobsList. The prop shapes the public
renderer reads are documented at the top of `src/lib/website/render.tsx`;
A's block field definitions should match them.

Known V1 gap: there is no Text/Paragraph block yet, so seeded post bodies
are composed from Hero + Features sections + Gallery + Testimonials. The
first edit in the Puck editor drops unknown block types, so do not seed a
Text block until A adds the type.

## Databases (seed-data/seed.json, rows id-prefixed wb-)

| Key | Columns |
| --- | --- |
| website:sites | Site, Domain, Entity, Status |
| website:pages | Page, Slug, Status, Body, Preview token |
| website:posts | Post, Slug, Author, Publish date, Status, Category, Tags, Featured image, Body, Preview token |
| website:categories | Category, Slug, Parent, Description |
| website:tags | Tag, Slug |
| website:media | Name, File, Alt text, Folder |
| website:redirects | From, To |

- A post's Category cell holds a relation marker
  `@sb:website:categories:<id>`; the ERP record panel renders it as a
  picker (target derived from the seeded markers). Tags are a
  comma-separated label list in a `tags` column.
- A category's Parent cell holds the same kind of marker to its parent
  category ("" = top level). `postsInCategory` includes child categories.
- Featured image / media File cells hold a path (seeded: `/covers/*.svg`,
  real files under `public/covers/`; uploads land at `/api/uploads/<name>`).
- `website:redirects` starts with one sample row; new rows are written by
  the slug-change hook, never by hand.

## Admin (ERP)

Sidebar ids in `seed-data/subpages.json` under `website`, all tagged
`"module": "m15"`, all with an explicit `"key"`:

- `wb-dashboard` — computed Website dashboard (no database)
- `wb-posts` → `website:posts`, `wb-pages` → `website:pages`,
  `wb-media` → `website:media`, `wb-categories` → `website:categories`,
  `wb-tags` → `website:tags`

The `dbKey` field on a subpage entry is the alias: the sidebar slug is
`website:wb-posts` but the database is `website:posts`. The client
resolves it in one place (`WB_DBKEY` / `resolveDbKey` in
`src/app/erp/crm-app.js`, built from subpages.json at load), applied in
`seedDb`, `currentDbKey`, `seedVisibleCount`, `openSeedRecord` and
`seedBacklinksForSeed`; `WB_TABKEY` is the reverse map so role
permissions (keyed by sidebar tab) still resolve for the website
databases. Lists and record editing are the generic seeded-table UI;
the record panel gains Website extras for pages/posts
(`websitePanelExtrasHtml` / `bindWebsitePanelExtras`): Body validity,
live/preview links, Create preview link, and guarded Publish/Unpublish.

## Publish flow

- `POST /api/website/publish` `{ dbKey, id, action: "publish" | "unpublish" }`
  (see `src/app/api/website/publish/route.ts`). Publish refuses: missing
  or malformed slug, a Body that does not parse as Puck JSON, or a slug
  already live on another published page/post (409). Unpublish flips back
  to Draft. The Status dropdown in the record panel can also flip status
  directly, but it skips these guards.
- Slug change: `POST /api/seed-rows/cell` hooks a Slug edit on a
  Published page/post and upserts a row in `website:redirects`
  (`/site/<old>` → `/site/<new>`). Draft slug changes write no redirect.
  Redirect *handling* (serving the 301) is builder D's.
- Preview tokens: `wb-preview-<slug>-<base36>` on the page/post row;
  "Create preview link" in the panel mints one. Drafts render only with
  the token (see below).

## Public site (no login)

Routes under `src/app/site/` (`layout.tsx` wraps them in the site chrome
and `site.css`; the waitlist at `/` is untouched):

- `/site` — renders the published page with slug `home`; falls back to a
  page/post index when no home page is published.
- `/site/[slug]` — any published page or post by slug (pages win a slug
  collision). `?preview=<token>` renders a draft with a banner.
- `/site/category/[slug]` — archive of published posts in the category
  (child categories included); 404 for an unknown category.
- `/site/tag/[slug]` — archive of published posts carrying the tag; 404
  for an unknown tag.

Data access: `src/lib/website/data.ts` (server only, reads SQLite
directly). Rendering: `src/lib/website/render.tsx` (`PuckBlocks`,
`PostCard`, `SiteHeader`, `SiteFooter`, `DraftBanner`) plus the client
`ContactFormBlock` (`contact-form.tsx`). The ContactForm block renders
the form but submits nowhere in V1 (form submissions are feature 28);
submitting says so plainly. JobsList reads Open rows from
`hr:job-postings`.

## Feature rows

`research:features` f86–f90 (content model, publish flow + redirects,
public routes, dashboard, draft preview links). f81–f85 are left for the
other builders; `website:page-versions` is builder A's (revision
history) and is intentionally not created here.

---

# Website builder V2 (builder C) — interfaces

Custom post types, field groups (ACF), query listings, dynamic tokens,
single/archive templates. Built against the shared Puck JSON contract:
`{ root: { props }, content: [{ type, props }], zones }`.

## Seed databases (seed-data/seed.json)

- `website:post-types` — rows `wc-*`, cols: Post type | Database |
  Slug pattern | Public | Single template | Schema. A post type is a
  VIEW over an existing database, never a copy. Seeded: Jobs
  (`hr:job-postings`, `/jobs/:slug`, schema JobPosting, single template
  `wc-tpl-job-single`) and Testimonials (`crm:referrals-and-reviews`,
  `/testimonials/:slug`, schema Review).
- `website:field-groups` — rows `wc-*`, cols: Group | Post type |
  Fields (JSON array of FieldDef). Seeded: Job details (salary,
  employment_type, closing_date, benefits repeater, hiring_manager
  relation to `hr:employees`) and Testimonial details (rating, quote,
  photo, featured).
- `website:templates` — rows `wc-*`, cols: Template | Kind
  (single/archive) | Post type | Puck data (JSON string). Seeded: Job
  single (`wc-tpl-job-single`) and Jobs archive (`wc-tpl-jobs-archive`).
- `research:features` f91–f95 cover this batch.
- `seed-data/custom-columns.json` adds the field-group columns onto
  `hr:job-postings` and `crm:referrals-and-reviews` with values, so the
  fields exist as real `custom_cols` / `custom_values`.
- `seed-data/modules.json` adds the `website` module; `seed-data/subpages.json`
  adds its Website section (Custom Post Types / Fields / Templates, each
  gated on research module m15). The ERP sidebar resolves a subpage to
  its table as `<module>:<key>`, so these three tables render with the
  generic table UI, no client changes.

## Storage mapping (field types → custom_cols)

`text, number, date, file, select, checkbox, relation` map directly
onto existing `custom_cols` types. Two website-layer aliases need no
schema change (`custom_cols.type` is free text, `custom_values.value`
is TEXT holding JSON):

- `image` — stored as type `image`, value is a URL string (same
  storage as `file`).
- `repeater` — the ONE new custom-column type; value is a JSON array
  in `custom_values` (default `[]`).

Relation target is stored in BOTH `custom_cols.target` (seed
convention) and `options: [target]` (the `/api/columns` convention);
readers accept either. The field-group editor (`POST
/api/website/field-groups`) syncs the group definition and the custom
columns together.

## Tokens (src/lib/website/tokens.ts)

- `resolveTokens(text, ctx)`, `resolveToken(token, ctx)`,
  `extractTokens(text)`, `listTokensForPostType(fieldGroups)`,
  `slugifyLabel(label)`.
- Syntax: `{{post.title}}`, `{{post.slug}}`, `{{post.date}}`,
  `{{post.status}}`, `{{post.<label-slug>}}`, `{{field.<colId>}}`,
  `{{author.name}}`, `{{related.<colId>.name}}`,
  `{{related.<colId>.url}}`, `{{listing.count}}`. Unknown tokens stay
  verbatim. `TokenContext.related` is resolved by the caller
  (`relatedForItem` in post-types.ts) so tokens.ts never touches the DB.

## Data layer (src/lib/website/post-types.ts)

- `loadPostTypes(db)`, `loadFieldGroups(db)`, `loadTemplates(db)`,
  `getPostType(db, ref)` (id or dbKey),
  `getPostTypeByPathSegment(db, segment)` (first slug-pattern segment),
  `listDatabases(db)`.
- `listPostItems(db, postType, filter)` — `QueryFilter`:
  `category` (Department/Category column or any status column),
  `tag` (Location/Tags column), `status`, `author` (record_meta
  created_by), `dateFrom`/`dateTo` (first date column), `search`,
  `field` (exact match on custom-field values by colId), `limit`,
  `offset`. Returns `{ items, total }`, newest first by date.
- `getPostItemBySlug(db, postType, slug)`, `getPostItemById(...)`,
  `listingFacets(db, postType)` (`{ categories, tags, statuses }`),
  `relatedForItem(db, item)`, `resolveMarker(db, marker)`,
  `businessName(db)` (CRM company typed "Own business", else "Actus").
- `PostItem.fields` keys base columns by slugified label and custom
  columns by colId (and slugified label); relation values stay raw
  markers, `PostItem.display` holds resolved names.

## Rendering (src/lib/website/render.ts)

- `renderPuckToHtml(db, puck, { postType?, post?, listingCount? })`
- `renderSingle(db, postType, item)` → `{ html, jsonLd, templateId }`
- `renderArchive(db, postType, filter?)` → `{ html, templateId, total }`
- `resolveSingleBySlug(db, postType, slug)`, `jobPostingJsonLd(db, item)`,
  `reviewJsonLd(db, item)`, `jsonLdFor(db, postType, item)`,
  `itemCardHtml(item)`, `listingHtml(db, postType, props)`.
- Blocks rendered: Heading, Text/Paragraph, Image, Button, Divider,
  Spacer, FieldList, QueryListing. Unknown types render as an HTML
  comment (graceful degradation for builder A's future blocks).
- Filterable skin emits a `<select>` + inline script that fetches
  `/api/website/query` (no page reload); without JS the
  server-rendered cards remain.

## API routes (src/app/api/website/*)

- `GET/POST post-types` — list (+ `databases`), designate/update a
  post type. POST validates the dbKey exists and the slug pattern
  contains `:slug`.
- `GET/POST field-groups` — list by post type; POST saves the group
  and syncs custom columns.
- `GET query` — `?postType=&category=&tag=&status=&author=&dateFrom=
  &dateTo=&search=&field_<colId>=&limit=&offset=` → `{ items, total,
  facets }`. Each item: `{ id, slug, title, url, date, status, author,
  excerpt, fields }`.
- `GET/POST templates` — list by kind/post type; POST validates Puck
  shape and the post type.
- `GET tokens?postType=` — picker token list for a post type.

## Components (src/components/website/*)

- `QueryListing.tsx` — client block, props `QueryListingProps`
  (`postType, skin, category, tag, status, perPage`); exports
  `queryListingBlock: WebsiteBlockConfig` for builder A to assign to
  `config.components.QueryListing` (no Puck import in this file).
- `TokenPicker.tsx` — props `{ tokens, onInsert }`.
- `FieldGroupEditor.tsx` — props `{ postTypes, databases, group?,
  onSaved? }`.
- `PostTypeManager.tsx` — props `{ databases, templates, onChanged? }`.

## Pages

- `/website-admin` — standalone V2 admin (post types, field groups,
  templates, token demo). Intended home is the Website rail subtree;
  the seed DBs are the source of truth either way.
- `/site/[postType]` — archive through the archive template.
- `/site/[postType]/[slug]` — single through the single template, with
  JSON-LD. Move to root-level `/jobs/:slug` patterns when builder A
  owns the public router; the render calls stay the same.

## Open points for the merger

- Public URLs are served under `/site/...` here; the plan's
  root-level `/jobs/:slug` needs builder A's public router (or a
  rewrite from `/jobs/*` to `/site/jobs/*`).
- The ERP Website rail currently shows only the three V2 tables;
  builder A adds Dashboard/Posts/Pages/Media/etc. alongside them.
- `image` and `repeater` column types render as text in the generic
  Actus table (the client does not know them yet); values are correct
  and tokens/rendering handle them.
