// Public rendering for website builder V2: turns stored Puck JSON into
// HTML at request time, resolving dynamic tokens against the item being
// rendered. This is the render function the public route uses.
//
// INTERFACE (for the merger / builder A):
//   renderPuckToHtml(db, puck, ctx) -> string
//     ctx: { postType?: PostType; post?: PostItem; listing?: { items: PostItem[] } }
//   renderSingle(db, postType, item) -> { html: string; jsonLd: unknown | null }
//     Uses the post type's single template (website:templates, kind
//     "single"), else defaultSingleTemplate().
//   renderArchive(db, postType, filter?) -> { html: string }
//     Uses the post type's archive template (kind "archive"), else a
//     default Heading + QueryListing.
//   jobPostingJsonLd(db, item) / reviewJsonLd(db, item) -> JSON-LD objects
//     Schema is chosen from postType.schema ("JobPosting" / "Review").
//
// Block coverage: Heading, Text, Paragraph, Image, Button, Divider,
// Spacer, FieldList (all field-group fields of the item as a definition
// list), QueryListing (server-rendered listing, skins grid/list/carousel/
// filterable). Unknown block types (builder A's future blocks) render as
// an HTML comment, never a crash, so a template referencing a block this
// build does not know degrades gracefully instead of 500ing.

import { resolveTokens } from "./tokens";
import {
  businessName,
  getPostItemBySlug,
  getPostType,
  listingFacets,
  isPublicPostItem,
  listPostItems,
  loadFieldGroups,
  loadTemplates,
  relatedForItem,
} from "./post-types";
import type { PostItem, PostType, PuckData, QueryFilter, TokenContext } from "./types";
import { publicPostFields } from "./post-types";
import { entityTag } from "./access";
import { normalizeTourItems, resolveInitialTourItem } from "./product-tour";
import type { ActusDb } from "../db";


export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function tokenCtxFor(post: PostItem | undefined, db: ActusDb, listingCount?: number): Promise<TokenContext> {
  return {
    post,
    listingCount,
    related: post ? await relatedForItem(db, post) : {},
  };
}

function resolveProps(props: Record<string, unknown>, ctx: TokenContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) out[k] = typeof v === "string" ? resolveTokens(v, ctx) : v;
  return out;
}

// One item card, shared by every listing skin. Title links to the item's
// public URL; the excerpt is the first text base column after the title.
export function itemCardHtml(item: PostItem): string {
  const textCols = Object.entries(publicPostFields(item)).filter(
    ([k, v]) => typeof v === "string" && v && k !== "title" && !k.startsWith("c0")
  );
  const excerpt = textCols.length ? String(textCols[0][1]) : "";
  const meta = [item.status, item.date].filter(Boolean).join(" · ");
  return (
    `<article class="wc-card"><h3><a href="${esc(item.url)}">${esc(item.title)}</a></h3>` +
    (meta ? `<p class="wc-meta">${esc(meta)}</p>` : "") +
    (excerpt ? `<p>${esc(excerpt.length > 180 ? excerpt.slice(0, 177) + "…" : excerpt)}</p>` : "") +
    `<p><a href="${esc(item.url)}">View →</a></p></article>`
  );
}

export async function listingHtml(db: ActusDb, postType: PostType, props: Record<string, unknown>, entity?: string | null): Promise<string> {
  const skin = typeof props.skin === "string" ? props.skin : "grid";
  const filter: QueryFilter = {
    category: typeof props.category === "string" ? props.category : undefined,
    tag: typeof props.tag === "string" ? props.tag : undefined,
    status: typeof props.status === "string" ? props.status : undefined,
    limit: typeof props.perPage === "number" ? props.perPage : 10,
  };
  const listed = await listPostItems(db, postType, { ...filter, status: undefined, limit: 10000, offset: 0 });
  const publicItems = listed.items.filter(
    (item) => isPublicPostItem(item) && (!entity || entityTag(item.fields.entity ?? item.display.entity) === entity)
  );
  const items = publicItems.slice(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? publicItems.length));
  const total = publicItems.length;
  const cards = items.map(itemCardHtml).join("\n");
  const empty = `<p class="wc-empty">No ${esc(postType.label.toLowerCase())} found.</p>`;
  if (skin === "list") {
    return `<div class="wc-list" data-wc-total="${total}">${items.length ? cards : empty}</div>`;
  }
  if (skin === "carousel") {
    return `<div class="wc-carousel" data-wc-total="${total}">${items.length ? cards : empty}</div>`;
  }
  if (skin === "filterable") {
    // AJAX taxonomy filtering: the selects fetch /api/website/query and
    // swap the cards without a page reload. No-JS still works: the
    // server-rendered cards below are the unfiltered list.
    const facets = await listingFacets(db, postType);
    const opt = (vals: string[]) => vals.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
    return (
      `<div class="wc-filterable" data-wc-post-type="${esc(postType.id)}" data-wc-status="${esc(filter.status ?? "")}">` +
      `<div class="wc-filters"><label>Category <select data-wc-filter="category"><option value="">All</option>${opt(facets.categories)}</select></label>` +
      `<label>Location <select data-wc-filter="tag"><option value="">All</option>${opt(facets.tags)}</select></label></div>` +
      `<div class="wc-grid" data-wc-results>${items.length ? cards : empty}</div></div>` +
      `<script>(function(){var root=document.querySelector('[data-wc-post-type="${postType.id}"]');if(!root)return;` +
      `var res=root.querySelector('[data-wc-results]');function load(){var q=new URLSearchParams({postType:root.dataset.wcPostType});` +
      `root.querySelectorAll('[data-wc-filter]').forEach(function(s){if(s.value)q.set(s.dataset.wcFilter,s.value)});` +
      `if(root.dataset.wcStatus)q.set('status',root.dataset.wcStatus);` +
      `fetch('/api/website/query?'+q.toString()).then(function(r){return r.json()}).then(function(d){` +
      `res.innerHTML=(d.items||[]).map(function(it){return '<article class="wc-card"><h3><a href="'+it.url+'">'+it.title+'</a></h3>'+(it.date?'<p class="wc-meta">'+it.date+'</p>':'')+'<p><a href="'+it.url+'">View →</a></p></article>'}).join('')||'<p class="wc-empty">No results.</p>'});}` +
      `root.querySelectorAll('[data-wc-filter]').forEach(function(s){s.addEventListener('change',load)});})();</script>`
    );
  }
  return `<div class="wc-grid" data-wc-total="${total}">${items.length ? cards : empty}</div>`;
}

async function fieldListHtml(db: ActusDb, post: PostItem): Promise<string> {
  const groups = (await loadFieldGroups(db)).filter((g) => g.postTypeId === post.postTypeId);
  const rows: string[] = [];
  for (const g of groups) {
    for (const f of g.fields) {
      if (/(body|content|preview|token|password|secret|design|entity)/i.test(f.colId)) continue;
      const raw = post.fields[f.colId];
      if (raw === "" || raw === null || raw === undefined) continue;
      let val: string;
      if (f.type === "relation" && typeof raw === "string") {
        const rel = await (await relatedForItem(db, post))[f.colId];
        val = rel ? (rel.url ? `<a href="${esc(rel.url)}">${esc(rel.name)}</a>` : esc(rel.name)) : esc(raw);
      } else if (Array.isArray(raw)) {
        val = esc(raw.map(String).join(", "));
      } else if (f.type === "image" && typeof raw === "string" && raw) {
        val = `<img src="${esc(raw)}" alt="${esc(f.label)}">`;
      } else if (f.type === "checkbox") {
        val = raw ? "Yes" : "No";
      } else {
        val = esc(String(raw));
      }
      rows.push(`<div><dt>${esc(f.label)}</dt><dd>${val}</dd></div>`);
    }
  }
  if (!rows.length) return "";
  return `<dl class="wc-fields">${rows.join("")}</dl>`;
}

export type DirectoryItem = { title: string; text: string; href: string };

export async function renderPuckToHtml(
  db: ActusDb,
  puck: PuckData,
  ctx: { postType?: PostType; post?: PostItem; listingCount?: number; entity?: string | null; directoryItems?: DirectoryItem[] }
): Promise<string> {
  const tokenCtx = await tokenCtxFor(ctx.post, db, ctx.listingCount);
  const out: string[] = [];
  for (const block of puck.content ?? []) {
    const props = resolveProps(block.props ?? {}, tokenCtx);
    switch (block.type) {
      case "Heading": {
        const level = typeof props.level === "number" && props.level >= 1 && props.level <= 6 ? props.level : 2;
        out.push(`<h${level}>${esc(String(props.text ?? ""))}</h${level}>`);
        break;
      }
      case "Hero": {
        const heading = String(props.heading ?? "");
        const sub = String(props.subheading ?? "");
        const cta = String(props.ctaLabel ?? props.ctaText ?? "");
        const href = String(props.ctaHref ?? "");
        const secondary = String(props.secondaryLabel ?? "");
        const secondaryHref = String(props.secondaryHref ?? "");
        const secondaryTarget = String(props.secondaryTargetBlockId ?? "");
        const image = String(props.image ?? "");
        const side = props.mediaPosition === "side" && image;
        const actions =
          (cta && href ? `<a class="wc-button" href="${esc(href)}">${esc(cta)}</a>` : "") +
          (secondary && secondaryTarget
            ? ` <a class="wc-button wc-button-secondary" href="#${esc(secondaryTarget)}">${esc(secondary)}</a>`
            : secondary && secondaryHref
              ? ` <a class="wc-button wc-button-secondary" href="${esc(secondaryHref)}">${esc(secondary)}</a>`
              : "");
        const copy =
          (heading ? `<h1>${esc(heading)}</h1>` : "") +
          (sub ? `<p>${esc(sub)}</p>` : "") +
          (actions ? `<p>${actions}</p>` : "");
        out.push(
          `<section class="wc-hero${props.width === "wide" ? " wc-hero-wide" : ""}${props.headingScale === "large" ? " wc-hero-large" : ""}${props.align === "center" ? " wc-hero-center" : ""}">` +
            (side
              ? `<div class="wc-hero-side"><div>${copy}</div><img src="${esc(image)}" alt="${esc(String(props.alt ?? ""))}"></div>`
              : (image ? `<img src="${esc(image)}" alt="${esc(String(props.alt ?? ""))}">` : "") + copy) +
            `</section>`
        );
        break;
      }
      case "ProductTour": {
        const items = normalizeTourItems(props.items);
        const initial = resolveInitialTourItem(items, props.initialItemId);
        const heading = String(props.heading ?? "");
        if (!items.length || !initial) {
          out.push(
            `<section class="wc-product-tour">${heading ? `<h2>${esc(heading)}</h2>` : ""}` +
              `<p class="wc-empty">No product screens yet. Add the first image in the editor.</p></section>`
          );
          break;
        }
        const tabs = items
          .map((item) => `<li${item.id === initial.id ? ' aria-current="true"' : ""}>${esc(item.label)}</li>`)
          .join("");
        out.push(
          `<section class="wc-product-tour" id="${esc(String(props.id ?? ""))}">` +
            (heading ? `<h2>${esc(heading)}</h2>` : "") +
            `<ul class="wc-tour-tabs">${tabs}</ul>` +
            `<figure><img src="${esc(initial.src)}" alt="${esc(initial.alt || initial.heading || initial.label)}" loading="eager">` +
            `<figcaption>${initial.heading ? `<strong>${esc(initial.heading)}. </strong>` : ""}${esc(initial.caption)}` +
            (initial.href ? ` <a href="${esc(initial.href)}">Explore ${esc(initial.label)}</a>` : "") +
            `</figcaption></figure></section>`
        );
        break;
      }
      case "DirectorySearch":
      case "RelatedPages": {
        const heading = String(props.heading ?? "");
        const own = Array.isArray(props.items) ? (props.items as Record<string, unknown>[]) : [];
        const items: DirectoryItem[] = own.length
          ? own.map((i) => ({
              title: String(i.title ?? ""),
              text: String(i.text ?? ""),
              href: String(i.href ?? "#"),
            })).filter((i) => i.title)
          : (ctx.directoryItems ?? []);
        const list = items.length
          ? `<ul class="wc-directory">${items.map((i) => `<li><a href="${esc(i.href)}">${esc(i.title)}</a>${i.text ? `<p>${esc(i.text)}</p>` : ""}</li>`).join("")}</ul>`
          : `<p class="wc-empty">Nothing published here yet.</p>`;
        out.push(
          `<section class="wc-${block.type === "DirectorySearch" ? "directory-search" : "related-pages"}">` +
            (heading ? `<h2>${esc(heading)}</h2>` : "") +
            (block.type === "DirectorySearch"
              ? `<label>Search <input type="search" name="q" placeholder="Search"></label>`
              : "") +
            list +
            `</section>`
        );
        break;
      }
      case "Features":
      case "Faq": {
        const heading = String(props.heading ?? "");
        const items = Array.isArray(props.items) ? (props.items as Record<string, unknown>[]) : [];
        out.push(
          `<section>${heading ? `<h2>${esc(heading)}</h2>` : ""}` +
            items.map((i) => {
              const title = String(i.title ?? i.question ?? "");
              const text = String(i.text ?? i.answer ?? "");
              return `${title ? `<h3>${esc(title)}</h3>` : ""}${text ? `<p>${esc(text)}</p>` : ""}`;
            }).join("") +
            `</section>`
        );
        break;
      }
      case "Text":
      case "Paragraph": {
        const heading = String(props.heading ?? "");
        out.push(
          `${heading ? `<h2>${esc(heading)}</h2>` : ""}<p>${esc(String(props.text ?? props.subheading ?? ""))}</p>`
        );
        break;
      }
      case "Image":
        out.push(`<img src="${esc(String(props.src ?? ""))}" alt="${esc(String(props.alt ?? ""))}">`);
        break;
      case "Button":
        out.push(
          `<p><a class="wc-button" href="${esc(String(props.href ?? "#"))}">${esc(String(props.text ?? "Learn more"))}</a></p>`
        );
        break;
      case "Divider":
        out.push("<hr>");
        break;
      case "Spacer": {
        const h = typeof props.height === "number" ? props.height : 24;
        out.push(`<div style="height:${h}px"></div>`);
        break;
      }
      case "FieldList":
        if (ctx.post) out.push(await fieldListHtml(db, ctx.post));
        break;
      case "QueryListing": {
        const ref = typeof props.postType === "string" ? props.postType : ctx.postType?.id;
        if (!ref) {
          out.push("<!-- QueryListing: no postType -->");
          break;
        }
        const target = await getPostType(db, ref);
        if (!target) {
          out.push(`<!-- QueryListing: unknown post type ${esc(ref)} -->`);
          break;
        }
        out.push(await listingHtml(db, target, props, ctx.entity));
        break;
      }
      default:
        // Unknown block type (a builder A block this build does not know
        // yet): degrade to a comment, never a crash.
        out.push(`<!-- unknown block type ${esc(block.type)} -->`);
        break;
    }
  }
  return out.join("\n");
}

export function defaultSingleTemplate(): PuckData {
  return {
    root: { props: { title: "{{post.title}}" } },
    content: [
      { type: "Heading", props: { text: "{{post.title}}", level: 1 } },
      { type: "Text", props: { text: "Posted {{post.date}}" } },
      { type: "FieldList", props: {} },
    ],
    zones: {},
  };
}

export function defaultArchiveTemplate(postType: PostType): PuckData {
  return {
    root: { props: { title: postType.label } },
    content: [
      { type: "Heading", props: { text: postType.label, level: 1 } },
      { type: "QueryListing", props: { postType: postType.id, skin: "grid", perPage: 10 } },
    ],
    zones: {},
  };
}

export async function jobPostingJsonLd(db: ActusDb, item: PostItem): Promise<Record<string, unknown>> {
  const org = await businessName(db);
  const salary = typeof item.fields.salary === "number" ? item.fields.salary : null;
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: item.title,
    description: String(item.display.description ?? item.display.posting ?? item.title),
    datePosted: item.date ?? undefined,
    hiringOrganization: { "@type": "Organization", name: org },
    jobLocation: { "@type": "Place", address: String(item.display.location ?? "") || undefined },
    employmentType: typeof item.fields.employment_type === "string" ? item.fields.employment_type : undefined,
  };
  if (salary !== null) {
    ld.baseSalary = {
      "@type": "MonetaryAmount",
      currency: "USD",
      value: { "@type": "QuantitativeValue", value: salary, unitText: "YEAR" },
    };
  }
  const closing = item.fields.closing_date;
  if (typeof closing === "string" && closing) ld.validThrough = closing;
  return ld;
}

export function reviewJsonLd(db: ActusDb, item: PostItem): Record<string, unknown> {
  void db;
  return {
    "@context": "https://schema.org",
    "@type": "Review",
    author: { "@type": "Person", name: item.author ?? item.title },
    reviewRating: {
      "@type": "Rating",
      ratingValue: typeof item.fields.rating === "number" ? item.fields.rating : undefined,
      bestRating: 5,
    },
    reviewBody: String(item.display.quote ?? ""),
    datePublished: item.date ?? undefined,
  };
}

export async function jsonLdFor(db: ActusDb, postType: PostType, item: PostItem): Promise<Record<string, unknown> | null> {
  if (postType.schema === "JobPosting") return await jobPostingJsonLd(db, item);
  if (postType.schema === "Review") return reviewJsonLd(db, item);
  return null;
}

// Render one item through its single template.
export async function renderSingle(
  db: ActusDb,
  postType: PostType,
  item: PostItem
): Promise<{ html: string; jsonLd: Record<string, unknown> | null; templateId: string | null }> {
  const templates = await loadTemplates(db);
  const tpl = templates.find((t) => t.kind === "single" && t.id === postType.singleTemplateId) ??
    templates.find((t) => t.kind === "single" && t.postTypeId === postType.id);
  const puck = tpl ? tpl.puck : defaultSingleTemplate();
  const html = await renderPuckToHtml(db, puck, { postType, post: item });
  return { html, jsonLd: await jsonLdFor(db, postType, item), templateId: tpl ? tpl.id : null };
}

// Render a post type's archive through its archive template.
export async function renderArchive(
  db: ActusDb,
  postType: PostType,
  filter: QueryFilter = {},
  entity?: string | null
): Promise<{ html: string; templateId: string | null; total: number }> {
  const templates = await loadTemplates(db);
  const tpl = templates.find((t) => t.kind === "archive" && t.postTypeId === postType.id);
  const listed = await listPostItems(db, postType, { ...filter, status: undefined, limit: 10000, offset: 0 });
  const publicItems = listed.items.filter(
    (item) => isPublicPostItem(item) && (!entity || entityTag(item.fields.entity ?? item.display.entity) === entity)
  );
  const total = publicItems.length;
  const directoryItems = publicItems.map((item) => ({
    title: item.title,
    text: String(publicPostFields(item).description ?? publicPostFields(item).detail ?? ""),
    href: item.url.startsWith("/site/") ? item.url : "/site" + item.url,
  }));
  const puck = tpl ? tpl.puck : defaultArchiveTemplate(postType);
  const html = await renderPuckToHtml(db, puck, { postType, listingCount: total, entity, directoryItems });
  return { html, templateId: tpl ? tpl.id : null, total };
}

export async function resolveSingleBySlug(
  db: ActusDb,
  postType: PostType,
  slug: string,
  entity?: string | null
): Promise<{ item: PostItem; html: string; jsonLd: Record<string, unknown> | null; templateId: string | null } | null> {
  const item = await getPostItemBySlug(db, postType, slug);
  if (!item || !isPublicPostItem(item)) return null;
  if (entity && entityTag(item.fields.entity ?? item.display.entity) !== entity) return null;
  const rendered = await renderSingle(db, postType, item);
  return { item, ...rendered };
}
// ---- from f ----
// Website builder (builder F): server-side data loading for the public
// site. Pages fetch seed rows here and pass plain props to the client
// components in src/components/website/blocks.tsx.
import { websiteDb, listSeedRows, listSeedRowMetadata, getSeedRow } from "./store";
import { rowBelongsToSite, type SiteRecord } from "./access";
import { WEBSITE_DBS, type FormDef, type FormField, type PageContent, type PageRow, type PostRow } from "./types";

export function parseContent(raw: string): PageContent {
  try {
    const parsed = JSON.parse(raw) as PageContent;
    if (parsed && Array.isArray(parsed.blocks)) return parsed;
  } catch { /* fall through */ }
  return { blocks: [] };
}

export function pageFromRow(row: { id: string; get: (l: string) => string }): PageRow {
  return {
    id: row.id, title: row.get("Page") || row.get("Title"), slug: row.get("Slug"),
    status: row.get("Status") as PageRow["status"], site: row.get("Site"), entity: row.get("Entity"),
    publishAt: row.get("Publish at"), unpublishAt: row.get("Unpublish at"),
    author: row.get("Author"), category: row.get("Category"), updated: row.get("Updated"),
    content: parseContent(row.get("Body") || row.get("Content")),
  };
}

export function postFromRow(row: { id: string; get: (l: string) => string }): PostRow {
  return {
    id: row.id, title: row.get("Post") || row.get("Title"), slug: row.get("Slug"),
    category: row.get("Category"), tags: row.get("Tags"), author: row.get("Author"), site: row.get("Site"), entity: row.get("Entity"),
    status: row.get("Status") as PostRow["status"],
    publishAt: row.get("Publish at"), unpublishAt: row.get("Unpublish at"),
    published: row.get("Published"), excerpt: row.get("Excerpt"),
    content: parseContent(row.get("Body") || row.get("Content")),
  };
}

export async function findPageBySlug(slug: string, site?: SiteRecord | null): Promise<PageRow | null> {
  const db = await websiteDb();
  const bare = slug.replace(/^\/+/, "");
  const meta = (await listSeedRowMetadata(db, WEBSITE_DBS.pages)).rows.find(
    (r) => r.get("Slug").replace(/^\/+/, "") === bare && (!site || rowBelongsToSite({ site: r.get("Site"), entity: r.get("Entity") }, site))
  );
  if (!meta) return null;
  const row = await getSeedRow(db, WEBSITE_DBS.pages, meta.id);
  return row ? pageFromRow(row) : null;
}

export async function findPostBySlug(slug: string, site?: SiteRecord | null): Promise<PostRow | null> {
  const db = await websiteDb();
  const bare = slug.replace(/^\/+/, "");
  const candidates = (await listSeedRowMetadata(db, WEBSITE_DBS.posts)).rows.filter(
    (r) => (!site || rowBelongsToSite({ site: r.get("Site"), entity: r.get("Entity") }, site))
  );
  const meta = candidates.find((r) => r.get("Slug").replace(/^\/+/, "") === bare)
    ?? candidates.find((r) => r.get("Slug").replace(/^\/+/, "") === "blog/" + bare);
  if (!meta) return null;
  const row = await getSeedRow(db, WEBSITE_DBS.posts, meta.id);
  return row ? postFromRow(row) : null;
}

export interface SiteContext {
  testimonials: { id: string; name: string; role: string; company: string; quote: string; rating: number }[];
  faqs: { id: string; question: string; answer: string; category: string }[];
  plans: { id: string; plan: string; price: number; period: string; features: string; cta: string; featured: boolean }[];
  directory: { id: string; name: string; detail: string; group: string }[];
  directoryKinds: string[];
}

export async function loadSiteContext(entity?: string | null): Promise<SiteContext> {
  const db = await websiteDb();
  const testimonials = (await listSeedRows(db, WEBSITE_DBS.testimonials)).rows
    .filter((r) => !entity || entityTag(r.get("Entity")) === entity)
    .map((r) => ({
    id: r.id, name: r.get("Name"), role: r.get("Role"), company: r.get("Company"),
    quote: r.get("Quote"), rating: Number(r.get("Rating")) || 0,
  }));
  const faqs = (await listSeedRows(db, WEBSITE_DBS.faqs)).rows
    .filter((r) => !entity || entityTag(r.get("Entity")) === entity)
    .sort((a, b) => Number(a.get("Order")) - Number(b.get("Order")))
    .map((r) => ({ id: r.id, question: r.get("Question"), answer: r.get("Answer"), category: r.get("Category") }));
  const plans = (await listSeedRows(db, WEBSITE_DBS.offers)).rows
    .filter((r) => !entity || entityTag(r.get("Entity")) === entity)
    .map((r) => ({
    id: r.id, plan: r.get("Plan"), price: Number(r.get("Price")) || 0, period: r.get("Period"),
    features: r.get("Features"), cta: r.get("CTA"), featured: r.get("Featured") === "Featured",
  }));
  const directory = (await listSeedRows(db, WEBSITE_DBS.employees)).rows
    .filter((r) => !entity || entityTag(r.get("Entity")) === entity)
    .map((r) => ({
    id: r.id, name: r.get("Employee"), detail: `${r.get("Role")} — ${r.get("Department")}`, group: r.get("Department"),
  }));
  return { testimonials, faqs, plans, directory, directoryKinds: [...new Set(directory.map((d) => d.group))] };
}

export async function loadForm(id: string, entity?: string | null): Promise<FormDef | null> {
  const db = await websiteDb();
  const row = await getSeedRow(db, WEBSITE_DBS.forms, id);
  if (row && entity && entityTag(row.get("Entity")) !== entity) return null;
  if (!row) return null;
  let fields: FormField[] = [];
  try { fields = (JSON.parse(row.get("Fields")) as { fields: FormField[] }).fields; } catch { /* keep empty */ }
  return { id: row.id, name: row.get("Form"), type: row.get("Type"), fields, created: row.get("Created") };
}
