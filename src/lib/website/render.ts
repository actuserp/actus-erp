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
  listPostItems,
  loadFieldGroups,
  loadTemplates,
  relatedForItem,
} from "./post-types";
import type { PostItem, PostType, PuckData, QueryFilter, TokenContext } from "./types";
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
  const textCols = Object.entries(item.display).filter(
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

export async function listingHtml(db: ActusDb, postType: PostType, props: Record<string, unknown>): Promise<string> {
  const skin = typeof props.skin === "string" ? props.skin : "grid";
  const filter: QueryFilter = {
    category: typeof props.category === "string" ? props.category : undefined,
    tag: typeof props.tag === "string" ? props.tag : undefined,
    status: typeof props.status === "string" ? props.status : undefined,
    limit: typeof props.perPage === "number" ? props.perPage : 10,
  };
  const { items, total } = await listPostItems(db, postType, filter);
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

export async function renderPuckToHtml(db: ActusDb, puck: PuckData, ctx: { postType?: PostType; post?: PostItem; listingCount?: number }): Promise<string> {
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
      case "Text":
      case "Paragraph":
        out.push(`<p>${esc(String(props.text ?? ""))}</p>`);
        break;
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
        out.push(await listingHtml(db, target, props));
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
  filter: QueryFilter = {}
): Promise<{ html: string; templateId: string | null; total: number }> {
  const templates = await loadTemplates(db);
  const tpl = templates.find((t) => t.kind === "archive" && t.postTypeId === postType.id);
  const { total } = await listPostItems(db, postType, filter);
  const puck = tpl ? tpl.puck : defaultArchiveTemplate(postType);
  const html = await renderPuckToHtml(db, puck, { postType, listingCount: total });
  return { html, templateId: tpl ? tpl.id : null, total };
}

export async function resolveSingleBySlug(
  db: ActusDb,
  postType: PostType,
  slug: string
): Promise<{ item: PostItem; html: string; jsonLd: Record<string, unknown> | null; templateId: string | null } | null> {
  const item = await getPostItemBySlug(db, postType, slug);
  if (!item) return null;
  const rendered = await renderSingle(db, postType, item);
  return { item, ...rendered };
}
// ---- from f ----
// Website builder (builder F): server-side data loading for the public
// site. Pages fetch seed rows here and pass plain props to the client
// components in src/components/website/blocks.tsx.
import { websiteDb, listSeedRows } from "./store";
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
    id: row.id, title: row.get("Title"), slug: row.get("Slug"),
    status: row.get("Status") as PageRow["status"],
    publishAt: row.get("Publish at"), unpublishAt: row.get("Unpublish at"),
    author: row.get("Author"), category: row.get("Category"), updated: row.get("Updated"),
    content: parseContent(row.get("Content")),
  };
}

export function postFromRow(row: { id: string; get: (l: string) => string }): PostRow {
  return {
    id: row.id, title: row.get("Title"), slug: row.get("Slug"),
    category: row.get("Category"), tags: row.get("Tags"), author: row.get("Author"),
    status: row.get("Status") as PostRow["status"],
    publishAt: row.get("Publish at"), unpublishAt: row.get("Unpublish at"),
    published: row.get("Published"), excerpt: row.get("Excerpt"),
    content: parseContent(row.get("Content")),
  };
}

export async function findPageBySlug(slug: string): Promise<PageRow | null> {
  const db = await websiteDb();
  const row = (await listSeedRows(db, WEBSITE_DBS.pages)).rows.find((r) => r.get("Slug") === slug);
  return row ? pageFromRow(row) : null;
}

export async function findPostBySlug(slug: string): Promise<PostRow | null> {
  const db = await websiteDb();
  const row = (await listSeedRows(db, WEBSITE_DBS.posts)).rows.find((r) => r.get("Slug") === slug);
  return row ? postFromRow(row) : null;
}

export interface SiteContext {
  testimonials: { id: string; name: string; role: string; company: string; quote: string; rating: number }[];
  faqs: { id: string; question: string; answer: string; category: string }[];
  plans: { id: string; plan: string; price: number; period: string; features: string; cta: string; featured: boolean }[];
  directory: { id: string; name: string; detail: string; group: string }[];
  directoryKinds: string[];
}

export async function loadSiteContext(): Promise<SiteContext> {
  const db = await websiteDb();
  const testimonials = (await listSeedRows(db, WEBSITE_DBS.testimonials)).rows.map((r) => ({
    id: r.id, name: r.get("Name"), role: r.get("Role"), company: r.get("Company"),
    quote: r.get("Quote"), rating: Number(r.get("Rating")) || 0,
  }));
  const faqs = (await listSeedRows(db, WEBSITE_DBS.faqs)).rows
    .sort((a, b) => Number(a.get("Order")) - Number(b.get("Order")))
    .map((r) => ({ id: r.id, question: r.get("Question"), answer: r.get("Answer"), category: r.get("Category") }));
  const plans = (await listSeedRows(db, WEBSITE_DBS.offers)).rows.map((r) => ({
    id: r.id, plan: r.get("Plan"), price: Number(r.get("Price")) || 0, period: r.get("Period"),
    features: r.get("Features"), cta: r.get("CTA"), featured: r.get("Featured") === "Featured",
  }));
  const directory = (await listSeedRows(db, WEBSITE_DBS.employees)).rows.map((r) => ({
    id: r.id, name: r.get("Employee"), detail: `${r.get("Role")} — ${r.get("Department")}`, group: r.get("Department"),
  }));
  return { testimonials, faqs, plans, directory, directoryKinds: [...new Set(directory.map((d) => d.group))] };
}

export async function loadForm(id: string): Promise<FormDef | null> {
  const db = await websiteDb();
  const row = (await listSeedRows(db, WEBSITE_DBS.forms)).rows.find((r) => r.id === id);
  if (!row) return null;
  let fields: FormField[] = [];
  try { fields = (JSON.parse(row.get("Fields")) as { fields: FormField[] }).fields; } catch { /* keep empty */ }
  return { id: row.id, name: row.get("Form"), type: row.get("Type"), fields, created: row.get("Created") };
}

// ---- from g ----
// Website builder: staging preview renderer (feature 69).
// Renders Puck JSON to HTML for the staging preview path
// /website-preview/[site]/[slug]. Applies design tokens, global + page
// CSS, header/footer templates, the announcement bar, the cookie banner,
// and the Chatwoot slot. Interactive blocks (slider, countdown, tabs,
// accordion, sortable table) render as server HTML plus a small inline
// script; the React components in src/components/website are the same
// blocks for use inside the editor (builder A).

import { getPageCss, getTokens, getAnnouncement, getCookieBannerText, getChatwootUrl, getFooterTemplate, getGlobalCss, getHeaderTemplate, getMegaMenu, tokensToCss } from "./tokens";
import { getPuck, getSetting } from "./store";

function escValue(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderBlock(block: { type: string; props: Record<string, unknown> }): string {
  const p = block.props ?? {};
  switch (block.type) {
    case "Hero":
      return `<section class="ws-section ws-hero"><h1>${escValue(p.heading)}</h1><p>${escValue(p.subheading)}</p>${p.ctaText ? `<a class="ws-btn" href="${escValue(p.ctaHref ?? "/contact")}">${escValue(p.ctaText)}</a>` : ""}</section>`;
    case "Text":
      return `<section class="ws-section"><p>${escValue(p.text)}</p></section>`;
    case "Heading":
      return `<section class="ws-section"><h2>${escValue(p.text)}</h2></section>`;
    case "Image":
      return `<section class="ws-section"><img src="${escValue(p.src ?? p.image)}" alt="${escValue(p.alt ?? "")}" loading="lazy" style="max-width:100%"></section>`;
    case "Button":
      return `<section class="ws-section"><a class="ws-btn" href="${escValue(p.href ?? "#")}">${escValue(p.label ?? p.text ?? "Click")}</a></section>`;
    case "BeforeAfter":
      return `<section class="ws-section"><div class="ws-before-after" data-before="${escValue(p.beforeImage ?? "")}" data-after="${escValue(p.afterImage ?? "")}"><div class="ws-ba-label">${escValue(p.beforeLabel ?? "Before")} / ${escValue(p.afterLabel ?? "After")}</div><input type="range" min="0" max="100" value="50" aria-label="Before and after slider" oninput="this.previousElementSibling.style.setProperty('--split', this.value + '%')"><p>Drag the slider to compare.</p></div></section>`;
    case "Countdown": {
      const target = String(p.targetDate ?? "");
      return `<section class="ws-section"><p>${escValue(p.label ?? "Countdown")}</p><div class="ws-countdown" data-target="${escValue(target)}">Ends ${escValue(target)}</div></section>`;
    }
    case "Tabs": {
      const tabs = Array.isArray(p.tabs) ? p.tabs : [];
      const buttons = tabs.map((t, i) => `<button type="button" data-tab="${i}" onclick="document.querySelectorAll('[data-tab-panel]').forEach(el=>el.hidden=true);document.querySelector('[data-tab-panel=\\'${i}\\']').hidden=false;">${escValue((t as Record<string, unknown>).label)}</button>`).join("");
      const panels = tabs.map((t, i) => `<div data-tab-panel="${i}" ${i === 0 ? "" : "hidden"}>${escValue((t as Record<string, unknown>).content)}</div>`).join("");
      return `<section class="ws-section"><div class="ws-tabs">${buttons}</div>${panels}</section>`;
    }
    case "Accordion": {
      const items = Array.isArray(p.items) ? p.items : [];
      return `<section class="ws-section">${items.map((it) => { const r = it as Record<string, unknown>; return `<details><summary>${escValue(r.title)}</summary><p>${escValue(r.content)}</p></details>`; }).join("")}</section>`;
    }
    case "SortableTable": {
      const cols = Array.isArray(p.columns) ? (p.columns as string[]) : [];
      const rows = Array.isArray(p.rows) ? (p.rows as unknown[][]) : [];
      return `<section class="ws-section"><table class="ws-table" border="1" cellpadding="6"><thead><tr>${cols.map((c) => `<th>${escValue(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escValue(c)}</td>`).join("")}</tr>`).join("")}</tbody></table><p>Click a column header in the editor to sort.</p></section>`;
    }
    case "QuoteRequest":
      return `<section class="ws-section"><form data-ws-form="quote" data-service="${escValue(p.service ?? "")}"><label>Name <input name="name" required></label> <label>Email <input name="email" type="email" required></label> <label>Details <textarea name="details"></textarea></label> <button class="ws-btn" type="submit">Request a quote</button></form></section>`;
    case "Booking":
      return `<section class="ws-section"><form data-ws-form="booking" data-service="${escValue(p.service ?? "")}"><label>Name <input name="name" required></label> <label>Date <input name="date" type="date" required></label> <label>Time <input name="time" type="time" required></label> <button class="ws-btn" type="submit">Request a booking</button></form></section>`;
    case "ClickToCall": {
      const phone = String(p.phone ?? "");
      const wa = String(p.whatsapp ?? "");
      return `<section class="ws-section"><a class="ws-btn" href="tel:${escValue(phone.replace(/[^0-9+]/g, ""))}">Call ${escValue(phone)}</a> ${wa ? `<a class="ws-btn" href="https://wa.me/${escValue(wa.replace(/[^0-9]/g, ""))}">WhatsApp</a>` : ""}</section>`;
    }
    case "ChatSlot":
      return `<section class="ws-section"><div class="ws-chat-slot">Live chat appears here when a Chatwoot URL is configured.</div></section>`;
    case "Spacer":
      return `<div style="height:2rem"></div>`;
    default:
      return `<section class="ws-section"><p>Block "${escValue(block.type)}" is not rendered in this preview.</p></section>`;
  }
}

export async function renderPageHtml(page: PageRow, opts: { staging: boolean }): Promise<string> {
  const tokens = await getTokens();
  const header = await getHeaderTemplate();
  const footer = await getFooterTemplate();
  const menu = await getMegaMenu();
  const announcement = await getAnnouncement();
  const cookieText = await getCookieBannerText();
  const chatwoot = await getChatwootUrl();
  const puck = (await getPuck(page.id) ?? { content: [] }) as PuckData;
  const blocks = puck.content ?? [];
  const body = blocks.length > 0 ? blocks.map(renderBlock).join("\n") : `<section class="ws-section"><h1>${escValue(page.title)}</h1><p>No blocks yet. Open this page in the editor to add content.</p></section>`;
  const menuHtml = menu.items
    .map((item) => {
      if (item.children?.length) {
        return `<li>${escValue(item.label)}<ul>${item.children.map((c) => `<li><a href="${escValue(c.href)}">${escValue(c.label)}</a></li>`).join("")}</ul></li>`;
      }
      return `<li><a href="${escValue(item.href ?? "#")}">${escValue(item.label)}</a></li>`;
    })
    .join("");
  const footerHtml = footer.columns.map((c) => `<div><strong>${escValue(c.title)}</strong><ul>${c.links.map((l) => `<li>${escValue(l)}</li>`).join("")}</ul></div>`).join("");
  const countdownScript = `<script>
document.querySelectorAll('.ws-countdown').forEach(function(el){
  var target = new Date(el.getAttribute('data-target')).getTime();
  if (isNaN(target)) return;
  function tick(){
    var diff = target - Date.now();
    if (diff <= 0) { el.textContent = 'Ended'; return; }
    var d = Math.floor(diff/86400000), h = Math.floor(diff%86400000/3600000), m = Math.floor(diff%3600000/60000), s = Math.floor(diff%60000/1000);
    el.textContent = d+'d '+h+'h '+m+'m '+s+'s';
  }
  tick(); setInterval(tick, 1000);
});
document.querySelectorAll('[data-ws-form]').forEach(function(form){
  form.addEventListener('submit', function(e){
    e.preventDefault();
    var data = new FormData(form);
    var body = { kind: form.getAttribute('data-ws-form'), service: form.getAttribute('data-service') };
    data.forEach(function(v,k){ body[k]=v; });
    fetch('/api/website/forms', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)})
      .then(function(r){ return r.json(); })
      .then(function(j){ form.outerHTML = '<p>' + (j.ok ? 'Thanks, we received it.' : 'Something went wrong: ' + (j.error||'unknown')) + '</p>'; });
  });
});
</script>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escValue(page.title)}</title>
<style>${tokensToCss(tokens)}
${await getGlobalCss()}
${await getPageCss(page.id)}
.ws-header{position:${header.sticky ? "sticky" : "static"};top:0;background:var(--color-background);border-bottom:1px solid #e5e7eb;padding:0.75rem 1rem;display:flex;gap:1rem;align-items:center;z-index:10;}
.ws-announcement{background:var(--color-secondary);color:#111827;padding:0.4rem 1rem;text-align:center;font-size:0.9rem;}
.ws-cookie{position:fixed;bottom:0;left:0;right:0;background:#111827;color:#fff;padding:0.75rem 1rem;display:flex;gap:1rem;align-items:center;justify-content:space-between;}
.ws-footer{display:flex;gap:2rem;padding:2rem 1rem;border-top:1px solid #e5e7eb;}
.ws-staging{background:#fef3c7;color:#92400e;padding:0.4rem 1rem;text-align:center;font-size:0.85rem;}
</style></head><body>
${opts.staging ? `<div class="ws-staging">Staging preview — not published. Site: ${escValue(page.site)} · Page: ${escValue(page.slug)}</div>` : ""}
${header.announcement && announcement ? `<div class="ws-announcement">${escValue(announcement)}</div>` : ""}
<header class="ws-header"><strong>${escValue(header.logoText)}</strong><nav><ul style="display:flex;gap:1rem;list-style:none;margin:0;padding:0">${menuHtml}</ul></nav></header>
<main>${body}</main>
<footer class="ws-footer">${footerHtml}<div>${escValue(footer.copyright)}</div></footer>
${cookieText ? `<div class="ws-cookie"><span>${escValue(cookieText)}</span><button onclick="this.parentElement.remove()">Accept</button></div>` : ""}
${chatwoot ? `<script>(function(d,s){var e=d.createElement(s);e.src='${escValue(chatwoot)}/packs/js/sdk.js';e.defer=true;d.head.appendChild(e);})(document,'script');</script>` : ""}
${countdownScript}
</body></html>`;
}
