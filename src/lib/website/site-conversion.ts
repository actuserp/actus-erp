// Batch 6b (Builder PR3/PR4): bound-template conversion, dynamic
// directory projection, SEO gap-fill planning, and small pure helpers
// shared by the Doctor repair preview, the builder server, and tests.
// Conversion is preview-first: planConversion returns the exact
// changes plus a rollback snapshot; applying the plan twice yields
// zero changes the second time. Copy, block IDs, ownership, slugs,
// SEO overrides, and publication state are preserved.

import { templateBindingOf, type PuckComponentData, type PuckData } from "./puck-data";
import { siteUrlFor, type SiteUrlSite } from "./urls";

export const TEMPLATE_VERSION = "2026-12-16";
export const POST_TYPE_IDS = {
  pages: "wc-pt-pages",
  features: "wc-pt-features",
  industries: "wc-pt-industries",
  blog: "wc-pt-blog",
  "use-cases": "wc-pt-use-cases",
  docs: "wc-pt-docs",
} as const;
export type PostTypeKey = keyof typeof POST_TYPE_IDS;
export const SPECIAL_SLUGS = ["actus-home", "home", "pricing", "contact", "request-a-feature", "waitlist", "404"] as const;

export function bareSlug(slug: string): string {
  return slug.trim().toLowerCase().replace(/^\/+|\/+$/g, "");
}

/** Which of the six post types a slug belongs to, and single/archive. */
export function classifySlug(slug: string): { postType: PostTypeKey; kind: "single" | "archive"; special: string } {
  const bare = bareSlug(slug);
  if ((SPECIAL_SLUGS as readonly string[]).includes(bare)) {
    return { postType: "pages", kind: "single", special: bare === "actus-home" || bare === "home" ? "home" : bare };
  }
  const [head, ...rest] = bare.split("/");
  if (head === "features" || head === "industries" || head === "blog" || head === "use-cases" || head === "docs") {
    return { postType: head, kind: rest.length ? "single" : "archive", special: "" };
  }
  return { postType: "pages", kind: "single", special: "" };
}

export function templateIdFor(slug: string): string {
  const { postType, kind } = classifySlug(slug);
  return `${POST_TYPE_IDS[postType]}-${kind}`;
}

const SECTION_KEYS: Record<string, string[]> = {
  Hero: ["hero"], Text: ["body", "answer", "intro"], Features: ["features", "points", "related"],
  Faq: ["faq"], DirectorySearch: ["directory"], RelatedPages: ["related"], Button: ["cta"],
  Pricing: ["pricing"], ContactForm: ["form"], NewsletterForm: ["signup"], ProductTour: ["tour"],
  Heading: ["heading"], QuoteRequest: ["form"], Booking: ["form"],
};

/**
 * Stable, unique section keys for a page's blocks (F27). Existing
 * sectionKey values win; otherwise the block type's key, suffixed
 * only when a type repeats. Block IDs are never rewritten here.
 */
export function assignSectionKeys(content: PuckComponentData[]): PuckComponentData[] {
  const used = new Set<string>();
  const counts = new Map<string, number>();
  return content.map((block) => {
    const existing = typeof block.props.sectionKey === "string" ? block.props.sectionKey : "";
    let key = existing;
    if (!key || used.has(key)) {
      const base = (SECTION_KEYS[block.type] ?? [block.type.toLowerCase()])[0];
      const n = (counts.get(base) ?? 0) + 1;
      counts.set(base, n);
      key = n === 1 && !used.has(base) ? base : `${base}-${n}`;
      while (used.has(key)) key = `${key}-x`;
    }
    used.add(key);
    return { type: block.type, props: { ...block.props, sectionKey: key } };
  });
}

const COPY_PROPS = ["heading", "text", "subheading", "items", "image", "alt", "ctaLabel", "ctaHref", "secondaryLabel", "secondaryHref", "secondaryTargetBlockId", "secondaryStartItemId", "align", "background", "width", "headingScale", "enableZoom", "initialItemId", "label", "href", "buttonLabel", "formId", "mode", "plans", "tabs", "responsive"] as const;

/**
 * Convert one standalone page body to a bound page: same blocks, same
 * IDs, same copy and device overrides, plus templateBinding with the
 * page-owned field values keyed by section. Header/footer design
 * stays site-owned (F32): page root design keeps only page-level
 * tokens, never header/footer fields.
 */
export function convertPageData(data: PuckData, slug: string): PuckData {
  const { special } = classifySlug(slug);
  const content = assignSectionKeys(data.content ?? []);
  const fields: Record<string, Record<string, unknown>> = {};
  for (const block of content) {
    const key = String(block.props.sectionKey);
    const owned: Record<string, unknown> = {};
    for (const prop of COPY_PROPS) if (block.props[prop] !== undefined) owned[prop] = block.props[prop];
    fields[key] = owned;
  }
  const rootProps = { ...(data.root?.props ?? {}) } as Record<string, unknown>;
  const design = { ...((rootProps.design ?? {}) as Record<string, unknown>) };
  for (const k of ["headerText", "headerLinks", "headerCtaLabel", "headerCtaHref", "sourceLinkLabel", "sourceLinkHref", "footerText", "footerLinks", "footerColumns", "copyright", "socialLinks", "footerNewsletter", "footerContact", "aiLink", "logoImage"]) delete design[k];
  rootProps.design = design;
  if (special) rootProps.specialPage = special;
  rootProps.templateBinding = {
    mode: "bound",
    templateId: templateIdFor(slug),
    templateVersion: TEMPLATE_VERSION,
    fields,
  };
  return { root: { props: rootProps }, content, zones: data.zones ?? {} };
}


const OLD_HOME_HEADING = /runs itself|erp for small businesses\.?$/i;

/** True when a stored Actus home body still carries the pre-v2 design. */
export function homeNeedsRefresh(data: PuckData): boolean {
  const content = data.content ?? [];
  const hero = content.find((b) => b.type === "Hero");
  const footer = content.find((b) => b.type === "Footer");
  const header = content.find((b) => b.type === "Header");
  const simpleFooter = !!footer && (!Array.isArray(footer.props.columns) || !(footer.props.columns as unknown[]).length
    || !Array.isArray(footer.props.socialLinks) || !(footer.props.socialLinks as unknown[]).length);
  const simpleHeader = !!header && (!Array.isArray(header.props.links) || (header.props.links as unknown[]).length <= 4);
  return !content.some((b) => b.type === "ProductTour")
    || !hero || OLD_HOME_HEADING.test(String(hero.props.heading ?? ""))
    || !hero.props.secondaryLabel || simpleFooter || simpleHeader;
}

/**
 * Refresh a stored Actus home body to the current bound-template
 * design (dual-button hero, ProductTour, site header/footer with
 * social icons) while preserving owner edits: a customized hero
 * heading/subheading and every non-chrome block stay byte-identical,
 * and a customized footer (columns plus social links) is kept.
 * Seeded simple Header/Footer blocks are dropped so the site design
 * renders. Idempotent: refreshing the result changes nothing.
 */
export function refreshActusHome(data: PuckData, starter: PuckData): PuckData {
  const starterHero = (starter.content ?? []).find((b) => b.type === "Hero");
  const starterTour = (starter.content ?? []).find((b) => b.type === "ProductTour");
  let content = (data.content ?? []).filter((b) => {
    if (b.type === "Footer") {
      const cols = b.props.columns as unknown[] | undefined;
      const social = b.props.socialLinks as unknown[] | undefined;
      return !!(cols?.length && social?.length);
    }
    if (b.type === "Header") {
      const links = b.props.links as { children?: unknown[] }[] | undefined;
      return !!(links && links.length > 4);
    }
    return true;
  }).map((b) => ({ type: b.type, props: { ...b.props } }));
  const heroIdx = content.findIndex((b) => b.type === "Hero");
  if (starterHero) {
    if (heroIdx < 0) {
      content = [{ type: "Hero", props: { ...starterHero.props } }, ...content];
    } else {
      const hero = content[heroIdx];
      const seeded = OLD_HOME_HEADING.test(String(hero.props.heading ?? ""));
      content[heroIdx] = {
        type: "Hero",
        props: {
          ...starterHero.props,
          ...hero.props,
          ...(seeded ? {
            heading: starterHero.props.heading,
            subheading: starterHero.props.subheading,
            ctaLabel: starterHero.props.ctaLabel,
            ctaHref: starterHero.props.ctaHref,
          } : {}),
          secondaryLabel: hero.props.secondaryLabel ?? starterHero.props.secondaryLabel,
          secondaryTargetBlockId: hero.props.secondaryTargetBlockId ?? starterHero.props.secondaryTargetBlockId,
          secondaryStartItemId: hero.props.secondaryStartItemId ?? starterHero.props.secondaryStartItemId,
          align: hero.props.align ?? starterHero.props.align,
          background: hero.props.background ?? starterHero.props.background,
          width: hero.props.width ?? starterHero.props.width,
          headingScale: hero.props.headingScale ?? starterHero.props.headingScale,
        },
      };
    }
  }
  if (starterTour && !content.some((b) => b.type === "ProductTour")) {
    const at = content.findIndex((b) => b.type === "Hero");
    content.splice(at + 1, 0, { type: "ProductTour", props: { ...starterTour.props } });
  }
  return { root: data.root, content, zones: data.zones ?? {} };
}

export type ConversionRow = {
  id: string; slug: string; title: string; status: string;
  site: string; entity: string; body: string;
};
export type ConversionChange = {
  id: string; slug: string; templateId: string; special: string;
  nextBody: string; nextSite: string;
};
export type ConversionPlan = {
  changes: ConversionChange[];
  /** Exact pre-conversion bodies/sites, for rollback. */
  rollback: { id: string; body: string; site: string }[];
};

/**
 * Preview the conversion of existing records. Rows already bound to
 * the right template on the stable site ID produce no change, so a
 * second run is zero. Unparseable bodies are left untouched.
 */
export function planConversion(rows: ConversionRow[], siteId: string, opts: { homeStarter?: PuckData } = {}): ConversionPlan {
  const changes: ConversionChange[] = [];
  const rollback: ConversionPlan["rollback"] = [];
  for (const row of rows) {
    let data: PuckData | null = null;
    try { data = JSON.parse(row.body) as PuckData; } catch { data = null; }
    if (!data || !Array.isArray(data.content)) continue;
    const binding = templateBindingOf(data);
    const wantTemplate = templateIdFor(row.slug);
    const bound = binding.mode === "bound" && binding.templateId === wantTemplate
      && binding.templateVersion === TEMPLATE_VERSION;
    const siteOk = !siteId || row.site === siteId;
    const isHome = classifySlug(row.slug).special === "home";
    const staleHome = isHome && !!opts.homeStarter && homeNeedsRefresh(data);
    if (bound && siteOk && !staleHome) continue;
    const refreshed = staleHome ? refreshActusHome(data, opts.homeStarter as PuckData) : data;
    const next = bound && !staleHome ? refreshed : convertPageData(refreshed, row.slug);
    changes.push({
      id: row.id, slug: row.slug, templateId: wantTemplate,
      special: classifySlug(row.slug).special,
      nextBody: JSON.stringify(next), nextSite: siteId || row.site,
    });
    rollback.push({ id: row.id, body: row.body, site: row.site });
  }
  return { changes, rollback };
}

/** Apply a conversion plan to rows (pure; used by tests/rollback). */
export function applyConversion(rows: ConversionRow[], plan: ConversionPlan): ConversionRow[] {
  const byId = new Map(plan.changes.map((c) => [c.id, c]));
  return rows.map((r) => {
    const c = byId.get(r.id);
    return c ? { ...r, body: c.nextBody, site: c.nextSite } : r;
  });
}
export function rollbackConversion(rows: ConversionRow[], plan: ConversionPlan): ConversionRow[] {
  const byId = new Map(plan.rollback.map((c) => [c.id, c]));
  return rows.map((r) => {
    const c = byId.get(r.id);
    return c ? { ...r, body: c.body, site: c.site } : r;
  });
}

// ---- Dynamic directory / related projection (PR3) -------------------
export type DirectoryPage = {
  id: string; title: string; slug: string; status: string;
  site: string; entity: string; publishAt?: string; unpublishAt?: string;
  text?: string; image?: string;
};
export type DirectoryItem = { title: string; text: string; href: string; image?: string };

export function isLivePage(p: DirectoryPage, now = new Date()): boolean {
  if (p.status !== "Published") return false;
  if (p.publishAt && new Date(p.publishAt) > now) return false;
  if (p.unpublishAt && new Date(p.unpublishAt) <= now) return false;
  return true;
}

/**
 * Project DirectorySearch/RelatedPages items from real records:
 * same business, same site (stable ID or legacy name), children of
 * the archive prefix (or explicit related slugs), public audience
 * sees published only. Hrefs are site-aware public paths; staging
 * rewriting happens at render.
 */
export function projectDirectory(
  pages: DirectoryPage[],
  opts: {
    site: SiteUrlSite & { entity: string };
    audience: "public" | "editor";
    prefix?: string;
    relatedSlugs?: string[];
    excludeSlug?: string;
    now?: Date;
  }
): DirectoryItem[] {
  const prefix = bareSlug(opts.prefix ?? "");
  const related = opts.relatedSlugs?.map(bareSlug);
  return pages
    .filter((p) => p.entity === opts.site.entity)
    .filter((p) => !opts.site.id || p.site === opts.site.id || p.site === opts.site.name || p.site === "")
    .filter((p) => opts.audience === "editor" || isLivePage(p, opts.now))
    .filter((p) => {
      const slug = bareSlug(p.slug);
      if (opts.excludeSlug && slug === bareSlug(opts.excludeSlug)) return false;
      if (related?.length) return related.includes(slug);
      if (prefix) return slug.startsWith(prefix + "/");
      return true;
    })
    .sort((a, b) => {
      if (related?.length) return related.indexOf(bareSlug(a.slug)) - related.indexOf(bareSlug(b.slug));
      return a.title.localeCompare(b.title);
    })
    .map((p) => ({
      title: p.title,
      text: p.text ?? "",
      href: siteUrlFor(opts.site, p.slug, "public"),
      ...(p.image ? { image: p.image } : {}),
    }));
}

// ---- SEO gap-fill planning (F28) ------------------------------------
export type SeoExisting = {
  id: string; target: string; entity: string;
  keyphrase: string; seoTitle: string; metaDescription: string;
  canonicalUrl: string; robots: string; cornerstone: string; breadcrumbs: string;
};
export type SeoDesired = {
  target: string; slug: string; keyword: string; title: string;
  answer: string; cornerstone?: boolean;
};
export type SeoPlan = {
  inserts: SeoExisting[];
  updates: { id: string; target: string; fields: Partial<SeoExisting> }[];
};

/**
 * Fill gaps only: a missing row inserts; an existing row keeps every
 * owner value (noindex included) and only blank fields fill. The one
 * exception is the old seeded canonical "/<slug>", which updates to
 * the served site-aware path. Unique per entity + target; a second
 * run over the result is empty.
 */
export function planSeoUpserts(
  desired: SeoDesired[],
  existing: SeoExisting[],
  entity: string,
  site: SiteUrlSite
): SeoPlan {
  const mine = existing.filter((r) => r.entity === entity);
  const byTarget = new Map(mine.map((r) => [r.target, r]));
  const inserts: SeoExisting[] = [];
  const updates: SeoPlan["updates"] = [];
  for (const d of desired) {
    const canonical = siteUrlFor(site, d.slug, "public");
    const want: SeoExisting = {
      id: `wd-seo-${d.target}`,
      target: d.target, entity,
      keyphrase: d.keyword,
      seoTitle: `${d.title} | Actus ERP`,
      metaDescription: d.answer.slice(0, 155),
      canonicalUrl: canonical,
      robots: "index, follow",
      cornerstone: d.cornerstone ? "Yes" : "No",
      breadcrumbs: "Yes",
    };
    const row = byTarget.get(d.target);
    if (!row) { inserts.push(want); continue; }
    const fields: Partial<SeoExisting> = {};
    for (const k of ["keyphrase", "seoTitle", "metaDescription", "robots", "cornerstone", "breadcrumbs"] as const) {
      if (!String(row[k] ?? "").trim()) fields[k] = want[k];
    }
    const oldSeeded = `/${bareSlug(d.slug)}`;
    if (!row.canonicalUrl.trim() || row.canonicalUrl.trim() === oldSeeded) {
      if (row.canonicalUrl.trim() !== canonical) fields.canonicalUrl = canonical;
    }
    if (Object.keys(fields).length) updates.push({ id: row.id, target: d.target, fields });
  }
  return { inserts, updates };
}

// ---- Contrast (F39) ---------------------------------------------------
function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(fg: string, bg: string): number {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}
