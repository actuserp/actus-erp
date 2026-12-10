# Website builder V3 (builder D): interfaces for the merger

Built against base HEAD ca6b2a2, in isolation. Nothing here touches
builder A (editor), B (content model / public renderer) or C (templates)
files except `seed-data/subpages.json` (3 new entries under `marketing`)
and `src/app/erp/crm-app.js` (3 dispatch lines + V3 screen functions).

## Seed databases (seed-data/seed.json; all rows wd-*)

- `website:seo-settings` (20 rows) — cols [Setting, Value, Notes].
  Row id is the key: `wd-seo-<key>`. Keys: `site-name`, `site-url`,
  `sitemap-<type>` = On/Off, `schema-<type>` = JSON-LD @type.
- `website:post-seo` (4 rows) — cols [Target, Focus keyphrase, SEO title,
  Meta description, Canonical URL, Robots, Cornerstone]. One row per
  target id (wp1, wp2, wp5, jp1). New rows get id `wd-seo-<targetId>`.
- `website:redirects` (3 rows) — cols [From, To, Type, Status].
  Builder B writes rows here too with `wb-*` ids; no conflict.
- `website:menus` (2 rows) — cols [Menu, Location, Items JSON].
  Items JSON: `[{ label, url, children? }]`.
- `research:features` rows f96–f100 (V3 items).
- `seed-data/custom-columns.json`: relation column `related-jobs` on
  `projects:projects` (pj1 → jp1, jp2; pj2 → jp3) and `projects` on
  `hr:employees` (e1 → pj1, pj2), so relation rendering has live data.

## Lib (src/lib/website/) — server unless noted

- `urls.ts` — `slugify()`, `normalizePath()`, `PUBLIC_URL_PATTERNS`,
  `publicUrlFor(dbKey, row)` (row id fallback when the title is a `@`
  relation marker; pages use their Path cell).
- `seo.ts` — `readSeoSettings(db)`, `sitemapEnabled(settings, type)`,
  `schemaForType(settings, postType)`, `siteName()`, `siteUrl(settings,
  fallbackOrigin)`, `readPostSeo(db, targetId)`,
  `getMetaFor(targetId, db?) -> SeoMeta | null` (head tags: title with
  site name appended, meta description, canonical, robots, keyphrase,
  cornerstone, breadcrumbs, ogTitle/ogDescription, twitterCard),
  `getSchemaFor(postType, row, settings?) -> JSON-LD object`
  (Article, JobPosting with required fields, Product, FAQPage,
  LocalBusiness, Person, WebPage; @type from `schema-<type>` setting),
  `getSchemaForTarget(targetId, db?)`, `sitemapIndexEntries(baseUrl, db?)`,
  `listSitemapUrls(baseUrl, type?, db?)`, `analyzeTarget(targetId, page, db?)`.
  `SITEMAP_SOURCES` maps each type to its source DB + published status;
  types with `dbKey: null` (posts, faqs, categories, tags) have no source
  DB yet — they serve an empty urlset until B's content model lands.
- `seo-analysis.ts` — pure, no imports (server + browser share it):
  `analyzeSeo(input: SeoAnalysisInput) -> { score, checks[] }`.
- `visibility.ts` — pure: `evaluateVisibility(rule, context): boolean`,
  `describeVisibilityRule(rule)`. Rule JSON lives on block props under
  `visibility`. No rule = visible; unknown shapes fail open.
- `relations.ts` — `parseRelationRef(s)`, `parseRelationRefs(s)`,
  `resolveRelationValue(value, db?) -> RelatedItem[]`,
  `resolveRelations(dbKey, rowId, db?) -> RelatedField[]`.
- `menus.ts` — `listMenus(db?)`, `getMenu(idOrLocation, db?)`,
  `menuToHtml(menu, attrs?)`.
- `redirects.ts` — `listRedirects(db?)`, `findRedirect(path, db?)`
  (Active rows only, case-insensitive, normalised path).

## Routes

- `GET /sitemap.xml` — sitemap index (enabled types only).
- `GET /sitemap/<type>.xml` — urlset; 404 when disabled or unknown.
- `GET/POST/DELETE /api/website/redirects` — lookup (`?from=`),
  list, create (wd-* id), delete (`?id=`). Used by the middleware.
- `GET/POST /api/website/seo` — `?targetId=` returns meta + row +
  schema; no target returns settings + postSeo list; POST upserts a
  post-seo row or runs `analyze` and returns the analysis.
- `GET/POST /api/website/menus` — `?location=`/`?id=`, list, update items.
- `GET /api/website/relations?dbKey=&rowId=` — resolved relation fields.
- `src/middleware.ts` — checks every public request (not /api, /erp,
  _next, files) against the redirects API; 301/302 on a match, else next.
- `GET /website-preview` — V3 verification surface (not the public
  renderer): menu blocks, relation lists, SEO panel + snippet preview +
  JSON-LD, visibility demo, sitemap counts.

## Components (src/components/website/)

- `PostSeoPanel.tsx` ("use client") — mount in the post/page editor
  sidebar: `<PostSeoPanel targetId={post.id} bodyText headings images />`.
- `SeoSnippetPreview.tsx` — Google + Open Graph + Twitter preview.
- `VisibilityRuleEditor.tsx` ("use client") — mount in the block
  properties panel: `<VisibilityRuleEditor value={block.props.visibility}
  onChange={...} />`.
- `MenuNav.tsx` — the menu block; `RelationList.tsx` — relation output.
- `VisibilityDemo.tsx` — demo only, used by /website-preview.

## ERP admin (src/app/erp/crm-app.js)

Subpages under marketing (m15): SEO (`wd-seo`), Menus (`wd-menus`),
Redirects (`wd-redirects`). Renderers `renderWebsiteSeo()`,
`renderWebsiteMenus()`, `renderWebsiteRedirects()` + `wdOpenPostSeoEditor()`
(per-post panel with snippet preview + client-side analysis mirror
`wdAnalyzeSeo()`) and `wdOpenMenuEditor()`. All writes go through the
existing seed-rows API.

## Verification (this copy, port 3204)

- `npx tsc --noEmit` clean; `npm run build` clean.
- `npm run seed -- --force`: 125 CRM / 1912 seeded / 159 databases
  (baseline 1878 + 34: 29 website rows + 5 feature rows).
- `scripts/check-accounting.mjs`: all pass (trial balance
  $241,998.50 = $241,998.50; Dec P&L net $73,199; Entity 2 all zero).
- Smoke on production server: sitemap index 9 types (faqs Off excluded);
  pages 5 Live, jobs 2 Open, testimonials 4 Reviews; `/old-plans` 301 to
  /plans, `/book-now` 301 to /book, inactive /home not redirected;
  SEO save persists; analysis scores; menu renders; relations resolve
  with URLs; visibility hides/shows per context.
