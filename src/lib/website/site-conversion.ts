// Batch 6b (Builder PR3/PR4): bound-template conversion, dynamic
// directory projection, SEO gap-fill planning, and small pure helpers
// shared by the Doctor repair preview, the builder server, and tests.
// Conversion is preview-first: planConversion returns the exact
// changes plus a rollback snapshot; applying the plan twice yields
// zero changes the second time. Copy, block IDs, ownership, slugs,
// SEO overrides, and publication state are preserved.

import { normalizeTourItems } from "./product-tour";
import { legacySections } from "./legacy-home";
import { templateBindingOf, type PuckComponentData, type PuckData } from "./puck-data";
import { isPublicContent } from "./publication";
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

/** Archive slug per post type (W3: all six archives route). */
export const ARCHIVE_SLUGS: Record<PostTypeKey, string> = {
  pages: "directory",
  features: "features",
  industries: "industries",
  blog: "blog",
  "use-cases": "use-cases",
  docs: "docs",
};

/** Which of the six post types a slug belongs to, and single/archive. */
export function classifySlug(slug: string): { postType: PostTypeKey; kind: "single" | "archive"; special: string } {
  const bare = bareSlug(slug);
  if ((SPECIAL_SLUGS as readonly string[]).includes(bare)) {
    return { postType: "pages", kind: "single", special: bare === "actus-home" || bare === "home" ? "home" : bare };
  }
  if (bare === ARCHIVE_SLUGS.pages) return { postType: "pages", kind: "archive", special: "" };
  const [head, ...rest] = bare.split("/");
  if (head === "features" || head === "industries" || head === "blog" || head === "use-cases" || head === "docs") {
    return { postType: head, kind: rest.length ? "single" : "archive", special: "" };
  }
  return { postType: "pages", kind: "single", special: "" };
}

/**
 * Stable Actus-site identity for a page row (W1). A page belongs to
 * the Actus site only when its Site cell names that site by stable
 * ID or by its legacy name, or (blank Site cell only) its row ID is
 * a seeded Actus draft ID. A page naming any other site, or a blank
 * Site cell with no seeded identity, is ambiguous: repair must
 * quarantine it (leave it exactly as found and say so), never claim
 * it by slug. Two sites under one business may both use about and
 * contact; slug alone proves nothing.
 */
export function actusSiteOwnership(
  row: { id: string; site: string },
  siteId: string,
  aliases: readonly string[] = []
): "actus" | "other-site" | "ambiguous" {
  const cell = String(row.site ?? "").trim();
  // Dec 16, 2026 live verify: an install can carry two site rows both
  // named "Actus ERP" (the seeded wb-site-actus restored by Doctor
  // next to a live site row with a generated id), with drafts split
  // across both ids. Every Actus-named site row id is an alias of the
  // one Actus site; pages naming an alias belong and normalize to
  // the canonical id instead of quarantining forever.
  if (cell) return cell === siteId || cell === "wb-site-actus" || /^Actus ERP(?: website| site)?$/i.test(cell) || aliases.includes(cell) ? "actus" : "other-site";
  return row.id.startsWith("wb-actus-") ? "actus" : "ambiguous";
}
export function belongsToActusSite(row: { id: string; site: string }, siteId: string, aliases: readonly string[] = []): boolean {
  return actusSiteOwnership(row, siteId, aliases) === "actus";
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

const COPY_PROPS = ["heading", "text", "subheading", "items", "image", "alt", "ctaLabel", "ctaHref", "secondaryLabel", "secondaryHref", "secondaryTargetBlockId", "secondaryStartItemId", "enableZoom", "initialItemId", "label", "href", "buttonLabel", "formId", "mode", "plans", "tabs", "name", "role", "bio", "sourcePrefix", "sort", "topLevelOnly"] as const;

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


const OLD_HOME_HEADING = /runs itself|erp for small businesses\.?$|^Open source ERP for small business, run from one process tree\.?$|^Run the whole business from one process tree\.?$/i;
const OLD_SUBHEADINGS = new Set([
  "Actus maps how work flows, finds the constraint holding growth back, and keeps CRM, sales, projects, accounting, and your website in one place.",
  "Actus is field service software for small business and service business management for agencies. Process mapping shows how work flows, the constraint view finds what holds growth back, and open source CRM, sales, projects, open source accounting, payroll for small business, and your website live in one business dashboard."
]);
const legacyDesign: Record<string, RegExp> = {
  fontHeading: /^system-ui(?:,\s*-apple-system)?(?:,\s*sans-serif)?$/i,
  fontBody: /^system-ui(?:,\s*-apple-system)?(?:,\s*sans-serif)?$/i,
  colorPrimary: /^#(?:1d4ed8|2563eb)$/i,
  colorSecondary: /^#0f766e$/i,
  colorText: /^#1a1d21$/i,
};

export function refreshActusDesign(design: Record<string, unknown>, starter: PuckData) {
  const next = { ...design };
  const defaults = starter.root?.props?.design as Record<string, unknown> | undefined;
  for (const [key, pattern] of Object.entries(legacyDesign)) {
    if (defaults?.[key] && pattern.test(String(design[key] ?? "").trim())) next[key] = defaults[key];
  }
  return next;
}

// Compare all content and styling. Ignore only generated identifiers.
function legacyStart(content: PuckComponentData[]) {
  return content.findIndex((_, start) => legacySections.every((old, i) => {
    const block = content[start + i];
    if (block?.type !== old.type) return false;
    const { id, sectionKey, ...props } = block.props;
    return JSON.stringify(props) === JSON.stringify(old.props);
  }));
}

function oldTourIntro(tour: PuckComponentData) {
  return tour.props.id === "home-tour" && tour.props.heading === "See Actus at work" &&
    tour.props.subheading === "Real screens from the demo company. Pick a module, then enlarge any screen.";
}

function starterChrome(block: PuckComponentData) {
  const props = block.props;
  const links = Array.isArray(props.links) ? props.links : [];
  const standardLinks = links.length <= 4 && links.every(l => l && typeof l === "object" &&
    ["/features/constraints","/pricing","/features/process-tree","#constraints","#process-tree","#pricing","/waitlist","/"].includes(l.href));
  if (!standardLinks) return false;
  if (block.type === "Header") return props.logoText === "Actus ERP" && !props.logoImage;
  return block.type === "Footer" && props.text === "Actus ERP" && !props.contact && !props.newsletter &&
    !(Array.isArray(props.columns) && props.columns.length) && !(Array.isArray(props.socialLinks) && props.socialLinks.length);
}

function needsTourLink(hero: PuckComponentData, tour: PuckComponentData) {
  if (hero.props.secondaryHref || !/^(take a product tour|take the tour \(1 min\))$/i.test(String(hero.props.secondaryLabel))) return false;
  const items = normalizeTourItems(tour.props.items);
  return hero.props.secondaryTargetBlockId !== tour.props.id ||
    (!!hero.props.secondaryStartItemId && items.length > 0 && !items.some(item => item.id === hero.props.secondaryStartItemId));
}

/** True when a stored Actus home body still carries the pre-v2 design. */
export function homeNeedsRefresh(data: PuckData): boolean {
  const content = data.content ?? [];
  const hero = content.find((b) => b.type === "Hero");
  const footer = content.find((b) => b.type === "Footer");
  const header = content.find((b) => b.type === "Header");
  const simpleFooter = !!footer && starterChrome(footer);
  const simpleHeader = !!header && starterChrome(header);
  const tour = content.find((b) => b.type === "ProductTour");
  const design = data.root?.props?.design as Record<string, unknown> | undefined;
  return Object.entries(legacyDesign).some(([key, pattern]) => pattern.test(String(design?.[key] ?? "").trim()))
    || (hero?.props.align === "left" && hero.props.background === "dark")
    || !tour || legacyStart(content) >= 0 || oldTourIntro(tour)
    || (tour.props.id === "home-tour" && !normalizeTourItems(tour.props.items).length)
    || (!!hero && needsTourLink(hero, tour))
    || !hero || OLD_HOME_HEADING.test(String(hero.props.heading ?? ""))
    || !hero.props.secondaryLabel || simpleFooter || simpleHeader
    || hero.props.paddingY === undefined || (!!tour && tour.props.paddingY === undefined);
}

/**
 * Refresh a stored Actus home body to the current bound-template
 * design (dual-button hero, ProductTour, site header/footer with
 * social icons) while preserving owner edits: a customized hero
 * heading/subheading and every non-chrome block stay byte-identical,
 * and a customized footer (columns or social links; removing
 * social links on purpose is a customization) is kept.
 * Seeded simple Header/Footer blocks are dropped so the site design
 * renders. Idempotent: refreshing the result changes nothing.
 */
export function refreshActusHome(data: PuckData, starter: PuckData): PuckData {
  const starterHero = (starter.content ?? []).find((b) => b.type === "Hero");
  const starterTour = (starter.content ?? []).find((b) => b.type === "ProductTour");
  let content = (data.content ?? []).filter(b => !starterChrome(b)).map((b) => ({ type: b.type, props: { ...b.props } }));
  const heroIdx = content.findIndex((b) => b.type === "Hero");
  if (starterHero) {
    if (heroIdx < 0) {
      content = [{ type: "Hero", props: { ...starterHero.props } }, ...content];
    } else {
      const hero = content[heroIdx];
      const seeded = OLD_HOME_HEADING.test(String(hero.props.heading ?? ""));
      const legacyLayout = hero.props.align === "left" && hero.props.background === "dark";
      const waitlist = /^(?:join (?:the )?waitlist|get on the waitlist)$/i.test(String(hero.props.ctaLabel ?? ""))
        && ["", "/", "/waitlist", "#waitlist"].includes(String(hero.props.ctaHref ?? ""));
      content[heroIdx] = {
        type: "Hero",
        props: {
          ...starterHero.props,
          ...hero.props,
          ...(seeded ? { heading: starterHero.props.heading } : {}),
          ...(OLD_SUBHEADINGS.has(String(hero.props.subheading)) ? { subheading: starterHero.props.subheading } : {}),
          ...(waitlist ? { ctaLabel: starterHero.props.ctaLabel, ctaHref: starterHero.props.ctaHref } : {}),
          secondaryLabel: hero.props.secondaryLabel || starterHero.props.secondaryLabel,
          secondaryTargetBlockId: hero.props.secondaryHref ? hero.props.secondaryTargetBlockId : hero.props.secondaryTargetBlockId || starterHero.props.secondaryTargetBlockId,
          secondaryStartItemId: hero.props.secondaryStartItemId || starterHero.props.secondaryStartItemId,
          paddingY: hero.props.paddingY ?? starterHero.props.paddingY,
          align: (!legacyLayout ? hero.props.align : undefined) ?? starterHero.props.align,
          background: (!legacyLayout ? hero.props.background : undefined) ?? starterHero.props.background,
          width: (!legacyLayout ? hero.props.width : undefined) ?? starterHero.props.width,
          headingScale: hero.props.headingScale ?? starterHero.props.headingScale,
        },
      };
    }
  }
  if (starterTour && !content.some((b) => b.type === "ProductTour")) {
    const at = content.findIndex((b) => b.type === "Hero");
    content.splice(at + 1, 0, { type: "ProductTour", props: { ...starterTour.props } });
  } else if (starterTour) {
    content = content.map((b) => b.type === "ProductTour" && b.props.paddingY === undefined
      ? { type: b.type, props: { ...b.props, paddingY: starterTour.props.paddingY } } : b);
  }
  const tour = content.find(b => b.type === "ProductTour");
  const hero = content.find(b => b.type === "Hero");
  if (tour && starterTour) {
    if (oldTourIntro(tour)) Object.assign(tour.props, { heading: "", subheading: "" });
    if (tour.props.id === "home-tour" && !normalizeTourItems(tour.props.items).length) {
      tour.props.items = starterTour.props.items;
    }
    if (hero && needsTourLink(hero, tour)) {
      const items = normalizeTourItems(tour.props.items);
      hero.props.secondaryTargetBlockId = tour.props.id;
      if (!items.some(item => item.id === hero.props.secondaryStartItemId)) {
        hero.props.secondaryStartItemId = items[0]?.id ?? "";
      }
    }
  }
  const start = legacyStart(content);
  if (start >= 0) content.splice(start, legacySections.length, ...starter.content.slice(2));
  const props = data.root?.props;
  const design = props?.design as Record<string, unknown> | undefined;
  const root = design ? { ...data.root, props: { ...props, design: refreshActusDesign(design, starter) } } : data.root;
  return { root, content, zones: data.zones ?? {} };
}

export type ConversionRow = {
  id: string; slug: string; title: string; status: string;
  site: string; entity: string; body: string; template?: string;
};
export type ConversionChange = {
  id: string; slug: string; templateId: string; special: string;
  nextBody: string; nextSite: string;
  /** Preview identity (W1): owner and status before and after. */
  fromSite: string; toSite: string; status: string;
  fromTemplate: string;
};
export type ConversionQuarantine = {
  id: string; slug: string; title: string; status: string;
  site: string; reason: string;
};
export type ConversionSnapshot = {
  id: string; slug: string; title: string; status: string;
  site: string; template: string; body: string;
};
export type ConversionPlan = {
  changes: ConversionChange[];
  /** Rows repair refused to claim: another site's page, or ambiguous. */
  quarantined: ConversionQuarantine[];
  /** Exact pre-conversion rows, for rollback (W4). */
  rollback: ConversionSnapshot[];
  /** Exact post-conversion rows, so restore can refuse later edits. */
  after: ConversionSnapshot[];
};

/**
 * Preview the conversion of existing records. Only rows that belong
 * to the Actus site by stable identity convert (W1); another site's
 * page with a colliding slug, and ambiguous legacy rows, are
 * quarantined untouched and named. Rows already bound to the right
 * template on the stable site ID produce no change, so a second run
 * is zero. Unparseable bodies are left untouched.
 */
export function planConversion(rows: ConversionRow[], siteId: string, opts: { homeStarter?: PuckData; recoverSeedIds?: ReadonlySet<string>; siteAliases?: readonly string[] } = {}): ConversionPlan {
  const changes: ConversionChange[] = [];
  const quarantined: ConversionQuarantine[] = [];
  const rollback: ConversionPlan["rollback"] = [];
  const after: ConversionPlan["after"] = [];
  for (const row of rows) {
    const ownership = opts.recoverSeedIds?.has(row.id) ? "actus" : actusSiteOwnership(row, siteId, opts.siteAliases ?? []);
    if (ownership !== "actus") {
      quarantined.push({
        id: row.id, slug: row.slug, title: row.title, status: row.status, site: row.site,
        reason: ownership === "other-site"
          ? `belongs to site "${row.site}", not the Actus site`
          : "no site identity (blank Site cell, not a seeded Actus draft)",
      });
      continue;
    }
    let data: PuckData | null = null;
    try { data = JSON.parse(row.body) as PuckData; } catch { data = null; }
    if (!data || !Array.isArray(data.content)) continue;
    const binding = templateBindingOf(data);
    const wantTemplate = templateIdFor(row.slug);
    const bound = binding.mode === "bound" && binding.templateId === wantTemplate
      && binding.templateVersion === TEMPLATE_VERSION;
    const siteOk = !siteId || row.site === siteId;
    const templateOk = row.template === undefined || row.template === wantTemplate;
    const isHome = classifySlug(row.slug).special === "home";
    if (isHome && opts.homeStarter && row.status.toLowerCase() !== "draft") continue;
    if (isHome && opts.homeStarter) {
      const tours = data.content.filter(b => b.type === "ProductTour");
      const customEmpty = tours.some(t => t.props.id !== "home-tour" && !normalizeTourItems(t.props.items).length);
      if (customEmpty || tours.length > 1) {
        quarantined.push({id:row.id, slug:row.slug, title:row.title, status:row.status, site:row.site,
          reason:"Review the custom product tour in the editor before repair. The homepage has multiple tours or an empty custom tour."});
        continue;
      }
    }
    const staleHome = isHome && !!opts.homeStarter && homeNeedsRefresh(data);
    if (bound && siteOk && templateOk && !staleHome) continue;
    const refreshed = staleHome ? refreshActusHome(data, opts.homeStarter as PuckData) : data;
    const next = bound && !staleHome ? refreshed : convertPageData(refreshed, row.slug);
    const nextBody = JSON.stringify(next);
    const nextSite = siteId || row.site;
    if (siteOk && templateOk && nextBody === row.body) continue;
    changes.push({
      id: row.id, slug: row.slug, templateId: wantTemplate,
      special: classifySlug(row.slug).special,
      nextBody, nextSite,
      fromSite: row.site, toSite: nextSite, status: row.status,
      fromTemplate: row.template ?? "",
    });
    rollback.push({ id: row.id, slug: row.slug, title: row.title, status: row.status, site: row.site, template: row.template ?? "", body: row.body });
    after.push({ id: row.id, slug: row.slug, title: row.title, status: row.status, site: nextSite, template: wantTemplate, body: nextBody });
  }
  return { changes, quarantined, rollback, after };
}

/** One preview line per change/quarantine, owner and status named. */
export function describeConversionPlan(plan: ConversionPlan, siteLabel = "Actus ERP"): string[] {
  const lines = plan.changes.map((c) =>
    `Convert "${c.slug}" (${c.id}): site ${c.fromSite || "(blank)"} -> ${c.toSite || siteLabel}, status ${c.status || "Draft"} unchanged, template ${c.fromTemplate || "(none)"} -> ${c.templateId}`);
  for (const q of plan.quarantined) {
    lines.push(`Quarantine "${q.slug}" (${q.id}, ${q.status || "Draft"}): ${q.reason}; left exactly as found`);
  }
  return lines;
}

/** Apply a conversion plan to rows (pure; used by tests/rollback). */
export function applyConversion(rows: ConversionRow[], plan: ConversionPlan): ConversionRow[] {
  const byId = new Map(plan.changes.map((c) => [c.id, c]));
  return rows.map((r) => {
    const c = byId.get(r.id);
    return c ? { ...r, body: c.nextBody, site: c.nextSite, template: c.templateId } : r;
  });
}
export function rollbackConversion(rows: ConversionRow[], plan: ConversionPlan): ConversionRow[] {
  const byId = new Map(plan.rollback.map((c) => [c.id, c]));
  return rows.map((r) => {
    const c = byId.get(r.id);
    return c ? { ...r, body: c.body, site: c.site, status: c.status, template: c.template, title: c.title } : r;
  });
}

// ---- Durable conversion change set + restore (W4) --------------------
// Repair persists one versioned change set per conversion run (in
// website:seo-settings, keyed conversion-rollback:<siteId>:<id>) so
// an operator can preview and restore it after a restart. It holds
// the full before/after of every touched row (body incl. custom
// header/footer design, site, status, template, title), rows the
// run created, and the shared site design before/after.

export const CONVERSION_CHANGESET_VERSION = 1;
export type ConversionChangeset = {
  version: number;
  id: string;
  siteId: string;
  entity: string;
  createdAt: string;
  entries: { before: ConversionSnapshot; after: ConversionSnapshot }[];
  created: ConversionSnapshot[];
  siteDesignBefore: string | null;
  siteDesignAfter: string | null;
};

export function buildConversionChangeset(input: {
  id: string; siteId: string; entity: string; createdAt: string;
  plan: ConversionPlan;
  created?: ConversionSnapshot[];
  siteDesignBefore?: string | null;
  siteDesignAfter?: string | null;
}): ConversionChangeset {
  const afterById = new Map(input.plan.after.map((a) => [a.id, a]));
  return {
    version: CONVERSION_CHANGESET_VERSION,
    id: input.id, siteId: input.siteId, entity: input.entity,
    createdAt: input.createdAt,
    entries: input.plan.rollback
      .filter((b) => afterById.has(b.id))
      .map((before) => ({ before, after: afterById.get(before.id) as ConversionSnapshot })),
    created: input.created ?? [],
    siteDesignBefore: input.siteDesignBefore ?? null,
    siteDesignAfter: input.siteDesignAfter ?? null,
  };
}

export type ConversionRestorePlan = {
  /** Rows safe to restore to their before snapshot. */
  restores: ConversionSnapshot[];
  /** Created rows safe to delete (unchanged since creation). */
  deletes: string[];
  /** Rows edited after conversion: restore refuses to overwrite. */
  conflicts: { id: string; slug: string; reason: string }[];
  siteDesign: { restore: string | null } | null;
  lines: string[];
};

const sameSnapshot = (a: ConversionSnapshot, b: ConversionSnapshot): boolean =>
  a.body === b.body && a.site === b.site && a.status === b.status
  && a.template === b.template && a.title === b.title && a.slug === b.slug;

/**
 * Plan restoring a persisted change set against current rows.
 * A row whose current state no longer matches the conversion's
 * after snapshot was edited later: it conflicts and is never
 * overwritten silently. The site design restores only when it
 * still matches the after value.
 */
export function planConversionRestore(
  current: ConversionSnapshot[],
  changeset: ConversionChangeset,
  currentSiteDesign: string | null = null
): ConversionRestorePlan {
  const byId = new Map(current.map((r) => [r.id, r]));
  const restores: ConversionSnapshot[] = [];
  const deletes: string[] = [];
  const conflicts: ConversionRestorePlan["conflicts"] = [];
  const lines: string[] = [];
  for (const entry of changeset.entries) {
    const now = byId.get(entry.after.id);
    if (!now) {
      conflicts.push({ id: entry.after.id, slug: entry.after.slug, reason: "row no longer exists" });
      lines.push(`Conflict "${entry.after.slug}" (${entry.after.id}): row no longer exists; not restored`);
    } else if (sameSnapshot(now, entry.before)) {
      lines.push(`Already restored "${entry.before.slug}" (${entry.before.id}): no change`);
    } else if (!sameSnapshot(now, entry.after)) {
      conflicts.push({ id: entry.after.id, slug: entry.after.slug, reason: "edited after conversion" });
      lines.push(`Conflict "${entry.after.slug}" (${entry.after.id}): edited after conversion; restore would overwrite later edits, so it is refused`);
    } else {
      restores.push(entry.before);
      lines.push(`Restore "${entry.before.slug}" (${entry.before.id}): site ${entry.after.site} -> ${entry.before.site || "(blank)"}, status ${entry.before.status || "Draft"}, template ${entry.before.template || "(none)"}, original body and branding`);
    }
  }
  for (const created of changeset.created) {
    const now = byId.get(created.id);
    if (!now) { lines.push(`Already gone "${created.slug}" (${created.id}): created by conversion, nothing to delete`); continue; }
    if (!sameSnapshot(now, created)) {
      conflicts.push({ id: created.id, slug: created.slug, reason: "created by conversion but edited since" });
      lines.push(`Conflict "${created.slug}" (${created.id}): created by conversion but edited since; kept`);
    } else {
      deletes.push(created.id);
      lines.push(`Delete "${created.slug}" (${created.id}): created by this conversion and unchanged since`);
    }
  }
  let siteDesign: ConversionRestorePlan["siteDesign"] = null;
  if (changeset.siteDesignBefore !== changeset.siteDesignAfter) {
    if (currentSiteDesign === changeset.siteDesignAfter) {
      siteDesign = { restore: changeset.siteDesignBefore };
      lines.push("Restore the shared site header/footer design to its pre-conversion value");
    } else if (currentSiteDesign === changeset.siteDesignBefore) {
      lines.push("Site design already at its pre-conversion value: no change");
    } else {
      conflicts.push({ id: `site-design:${changeset.siteId}`, slug: "", reason: "site design edited after conversion" });
      lines.push("Conflict site design: edited after conversion; restore refused for the design");
    }
  }
  return { restores, deletes, conflicts, siteDesign, lines };
}

// ---- Dynamic directory / related projection (PR3) -------------------
export type DirectoryPage = {
  id: string; title: string; slug: string; status: string;
  site: string; entity: string; publishAt?: string; unpublishAt?: string;
  text?: string; image?: string; date?: string; author?: string;
};
export type DirectoryItem = { title: string; text: string; href: string; image?: string; date?: string; author?: string };

export function isLivePage(p: DirectoryPage, now = new Date()): boolean {
  // Same predicate as public rendering (F13): Scheduled pages go
  // live at publish time, and a date-only unpublish keeps the page
  // in directories through that date instead of dropping at midnight.
  return isPublicContent({ status: p.status, publishAt: p.publishAt, unpublishAt: p.unpublishAt }, now);
}

/**
 * Project DirectorySearch/RelatedPages items from real records:
 * same business, same site by stable ID or legacy name (a blank
 * Site cell belongs to no site here, W1), children of the archive
 * prefix (or explicit related slugs, or top-level pages for the
 * Pages directory), public audience sees published only. Blog
 * sorts by publication date, newest first (W3); other archives
 * sort by title. Hrefs are site-aware public paths; staging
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
    topLevelOnly?: boolean;
    sort?: "title" | "date-desc";
    now?: Date;
  }
): DirectoryItem[] {
  const prefix = bareSlug(opts.prefix ?? "");
  const related = opts.relatedSlugs?.map(bareSlug);
  const byDate = opts.sort === "date-desc" || prefix === "blog";
  const dateOf = (p: DirectoryPage) => p.date || p.publishAt || "";
  return pages
    .filter((p) => p.entity === opts.site.entity)
    .filter((p) => (opts.site.id && p.site === opts.site.id) || (opts.site.name && p.site === opts.site.name))
    .filter((p) => opts.audience === "editor" || isLivePage(p, opts.now))
    .filter((p) => {
      const slug = bareSlug(p.slug);
      if (opts.excludeSlug && slug === bareSlug(opts.excludeSlug)) return false;
      if (related?.length) return related.includes(slug);
      if (opts.topLevelOnly) {
        return !!slug && !slug.includes("/")
          && !(Object.values(ARCHIVE_SLUGS) as string[]).includes(slug)
          && slug !== "actus-home" && slug !== "404";
      }
      if (prefix) return slug.startsWith(prefix + "/");
      return true;
    })
    .sort((a, b) => {
      if (related?.length) return related.indexOf(bareSlug(a.slug)) - related.indexOf(bareSlug(b.slug));
      if (byDate) return dateOf(b).localeCompare(dateOf(a)) || a.title.localeCompare(b.title);
      return a.title.localeCompare(b.title);
    })
    .map((p) => ({
      title: p.title,
      text: p.text ?? "",
      href: siteUrlFor(opts.site, p.slug, "public"),
      ...(p.image ? { image: p.image } : {}),
      ...(dateOf(p) ? { date: dateOf(p).slice(0, 10) } : {}),
      ...(p.author ? { author: p.author } : {}),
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
