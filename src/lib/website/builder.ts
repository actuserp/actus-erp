// Website builder platform core (Dec 14, 2026).
//
// Pure functions only: no database, no network, no React. The editor,
// staging preview, public site, AI draft flow, and constraint actions
// share these rules so behavior cannot drift between surfaces.
// Page content stays structured Puck JSON. The one exception is the
// CustomCss block, whose CSS is sanitized and scoped here before any
// surface renders it.

import { makeBlock, stableStarterBlocks, validatePuckData, type PuckData } from "./puck-data";
import { ACTUS_FOOTER, ACTUS_HEADER_LINKS } from "./actus-footer";
import { ACTUS_TOUR_ITEMS } from "./product-tour";

// ---- Global design (Phase 1) -------------------------------------------

export type WebsiteDesign = {
  fontHeading: string;
  fontBody: string;
  colorPrimary: string;
  colorSecondary: string;
  colorBackground: string;
  colorText: string;
  sectionPadding: number;
  headerText: string;
  headerLinks: { label: string; href: string; children?: { label: string; href: string }[] }[];
  footerText: string;
  footerLinks: { label: string; href: string }[];
  customCss: string;
  logoImage?: string;
  stickyHeader?: boolean;
  announcementText?: string;
  announcementHref?: string;
  headerCtaLabel?: string;
  headerCtaHref?: string;
  sourceLinkLabel?: string;
  sourceLinkHref?: string;
  headerPhone?: string;
  footerColumns?: { title: string; links: { label: string; href: string }[] }[];
  copyright?: string;
  socialLinks?: { label: string; href: string }[];
  footerNewsletter?: boolean;
  footerContact?: string;
  aiLink?: boolean;
};

export const DEFAULT_DESIGN: WebsiteDesign = {
  fontHeading: "system-ui, -apple-system, sans-serif",
  fontBody: "system-ui, -apple-system, sans-serif",
  colorPrimary: "#2563eb",
  colorSecondary: "#0f766e",
  colorBackground: "#ffffff",
  colorText: "#1a1d21",
  sectionPadding: 56,
  headerText: "",
  headerLinks: [],
  footerText: "",
  footerLinks: [],
  customCss: "",
  logoImage: "",
  stickyHeader: true,
  announcementText: "",
  announcementHref: "",
  headerCtaLabel: "",
  headerCtaHref: "",
  sourceLinkLabel: "",
  sourceLinkHref: "",
  headerPhone: "",
  footerColumns: [],
  copyright: "",
  socialLinks: [],
  footerNewsletter: false,
  footerContact: "",
  aiLink: true,
};

const SAFE_FONT = /^[a-zA-Z0-9 ,\-'"]{1,120}$/;
const SAFE_COLOR = /^#[0-9a-fA-F]{3,8}$/;
const SAFE_HREF = /^(\/|#|https?:\/\/|mailto:|tel:)/;

export function safeHref(value: unknown, fallback = "#"): string {
  const v = typeof value === "string" ? value.trim() : "";
  return v && SAFE_HREF.test(v) && !/["'<>\s]/.test(v) ? v : fallback;
}

function safeLinks(value: unknown, cap = 12): { label: string; href: string; children?: { label: string; href: string }[] }[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((l): l is Record<string, unknown> => !!l && typeof l === "object")
    .map((l) => ({
      label: String(l.label ?? "").slice(0, 80),
      href: safeHref(l.href),
      children: Array.isArray(l.children)
        ? (l.children as Record<string, unknown>[]).map((c) => ({ label: String(c.label ?? "").slice(0, 80), href: safeHref(c.href) })).filter((c) => c.label).slice(0, 12)
        : undefined,
    }))
    .filter((l) => l.label)
    .slice(0, cap);
}

/**
 * Merge design layers (Builder PR1): site design, then page root
 * design, then explicit overrides. A key present with false, empty
 * string, or empty array is an explicit owner choice and wins over
 * every default; only an absent key inherits. Actus constants are
 * initial defaults for a new Actus site, never a render-time override
 * of saved values.
 */
export function mergeDesign(
  ...layers: (Record<string, unknown> | null | undefined)[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const layer of layers) {
    if (!layer) continue;
    for (const [key, value] of Object.entries(layer)) {
      if (value !== undefined) out[key] = value;
    }
  }
  return out;
}

export function resolveDesign(
  rootProps: Record<string, unknown> | undefined,
  siteDesign?: Record<string, unknown> | null,
  defaults?: Record<string, unknown> | null
): WebsiteDesign {
  const pageDesign = (rootProps?.design ?? {}) as Record<string, unknown>;
  return designFromRoot({ design: mergeDesign(defaults, siteDesign, pageDesign) });
}

/** Read the design stored in root props, with safe values throughout. */
export function designFromRoot(rootProps: Record<string, unknown> | undefined): WebsiteDesign {
  const raw = (rootProps?.design ?? {}) as Partial<WebsiteDesign>;
  const font = (v: unknown, fallback: string) =>
    typeof v === "string" && SAFE_FONT.test(v) ? v : fallback;
  const color = (v: unknown, fallback: string) =>
    typeof v === "string" && SAFE_COLOR.test(v) ? v : fallback;
  const padding = Number(raw.sectionPadding);
  return {
    fontHeading: font(raw.fontHeading, DEFAULT_DESIGN.fontHeading),
    fontBody: font(raw.fontBody, DEFAULT_DESIGN.fontBody),
    colorPrimary: color(raw.colorPrimary, DEFAULT_DESIGN.colorPrimary),
    colorSecondary: color(raw.colorSecondary, DEFAULT_DESIGN.colorSecondary),
    colorBackground: color(raw.colorBackground, DEFAULT_DESIGN.colorBackground),
    colorText: color(raw.colorText, DEFAULT_DESIGN.colorText),
    sectionPadding: Number.isFinite(padding) ? Math.min(160, Math.max(0, padding)) : 56,
    headerText: String(raw.headerText ?? "").slice(0, 120),
    headerLinks: safeLinks(raw.headerLinks),
    footerText: String(raw.footerText ?? "").slice(0, 240),
    footerLinks: safeLinks(raw.footerLinks, 128),
    customCss: typeof raw.customCss === "string" ? raw.customCss.slice(0, 8000) : "",
    logoImage: typeof raw.logoImage === "string" && /^(https?:\/\/|\/|data:image\/)/.test(raw.logoImage) ? raw.logoImage.slice(0, 500) : "",
    stickyHeader: raw.stickyHeader !== false,
    announcementText: String(raw.announcementText ?? "").slice(0, 240),
    announcementHref: safeHref(raw.announcementHref, ""),
    headerCtaLabel: String(raw.headerCtaLabel ?? "").slice(0, 80),
    headerCtaHref: safeHref(raw.headerCtaHref, ""),
    sourceLinkLabel: String(raw.sourceLinkLabel ?? "").slice(0, 80),
    sourceLinkHref: safeHref(raw.sourceLinkHref, ""),
    headerPhone: String(raw.headerPhone ?? "").slice(0, 40),
    footerColumns: Array.isArray(raw.footerColumns)
      ? raw.footerColumns.slice(0, 6).map((c) => {
          const col = (c ?? {}) as Record<string, unknown>;
          return { title: String(col.title ?? "").slice(0, 80), links: safeLinks(col.links, 64) };
        })
      : [],
    copyright: String(raw.copyright ?? "").slice(0, 240),
    socialLinks: safeLinks(raw.socialLinks),
    footerNewsletter: raw.footerNewsletter === true,
    footerContact: String(raw.footerContact ?? "").slice(0, 240),
    aiLink: raw.aiLink !== false,
  };
}

/**
 * Sanitize owner-written CSS and scope every selector under one class.
 * At-rules, imports, remote urls, scriptable values, and angle brackets
 * are removed. A rule that cannot be scoped is dropped whole.
 */
export function scopeCustomCss(css: string, scopeClass = "actus-site"): string {
  if (!css) return "";
  let clean = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@import[^;]+;/gi, "")
    .replace(/@charset[^;]+;/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/javascript\s*:/gi, "")
    .replace(/url\s*\(\s*["']?\s*(https?:|data:|javascript:)[^)]*\)/gi, "none")
    .replace(/[<>]/g, "");
  // Drop at-rule blocks (@media is allowed back in scoped form below).
  const media: string[] = [];
  clean = clean.replace(/@media\s*([^{]+)\{((?:[^{}]|\{[^{}]*\})*)\}/g, (_m, query: string, inner: string) => {
    const q = query.trim();
    if (!/^\(?(min|max)-width\s*:\s*\d+px\)?$/.test(q)) return "";
    media.push(`@media ${q}{${scopeRules(inner, scopeClass)}}`);
    return "";
  });
  clean = clean.replace(/@[a-z-]+[^{;]*(\{[\s\S]*?\})?;?/gi, "");
  return [scopeRules(clean, scopeClass), ...media].filter(Boolean).join("\n");
}

function scopeRules(css: string, scopeClass: string): string {
  const out: string[] = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(css))) {
    const selectors = m[1].split(",").map((s) => s.trim()).filter(Boolean);
    const declarations = m[2]
      .split(";")
      .map((d) => d.trim())
      .filter((d) => /^[a-z-]+\s*:\s*[^;{}]+$/i.test(d) && !/url\s*\(/i.test(d));
    if (!selectors.length || !declarations.length) continue;
    const scoped = selectors
      .filter((s) => /^[a-zA-Z0-9 .#:_>+\-[\]="']+$/.test(s))
      .map((s) => (s.startsWith(`.${scopeClass}`) ? s : `.${scopeClass} ${s}`));
    if (scoped.length) out.push(`${scoped.join(",")}{${declarations.join(";")}}`);
  }
  return out.join("\n");
}

// ---- Visual diff (Phase 0) ----------------------------------------------

export type BlockDiff = {
  added: { id: string; type: string }[];
  removed: { id: string; type: string }[];
  changed: { id: string; type: string; fields: string[] }[];
  moved: { id: string; type: string; from: number; to: number }[];
  unchanged: number;
};

export function diffPuckData(before: PuckData | null, after: PuckData | null): BlockDiff {
  const a = before?.content ?? [];
  const b = after?.content ?? [];
  const aById = new Map(a.map((block, i) => [String(block.props.id), { block, i }]));
  const bById = new Map(b.map((block, i) => [String(block.props.id), { block, i }]));
  const diff: BlockDiff = { added: [], removed: [], changed: [], moved: [], unchanged: 0 };
  for (const [id, { block, i }] of bById) {
    const prior = aById.get(id);
    if (!prior) {
      diff.added.push({ id, type: block.type });
      continue;
    }
    if (prior.i !== i) diff.moved.push({ id, type: block.type, from: prior.i, to: i });
    const keys = new Set([...Object.keys(prior.block.props), ...Object.keys(block.props)]);
    const fields = [...keys].filter(
      (k) => JSON.stringify(prior.block.props[k]) !== JSON.stringify(block.props[k])
    );
    if (prior.block.type !== block.type) fields.push("type");
    if (fields.length) diff.changed.push({ id, type: block.type, fields });
    else diff.unchanged += 1;
  }
  for (const [id, { block }] of aById) {
    if (!bById.has(id)) diff.removed.push({ id, type: block.type });
  }
  return diff;
}

// ---- Form guard (Phase 0) ------------------------------------------------

export type FormGuardResult =
  | { ok: true }
  | { ok: false; status: number; error: string; missing?: string[] };

/** Honeypot plus a sliding-window rate limit, keyed by caller and form. */
export class FormRateLimiter {
  private hits = new Map<string, number[]>();
  private limit: number;
  private windowMs: number;
  constructor(limit = 5, windowMs = 10 * 60 * 1000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }
  check(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}

export function guardFormSubmission(input: {
  values: Record<string, string>;
  required: { id: string; label: string }[];
  emailFieldId?: string;
  honeypotField?: string;
}): FormGuardResult {
  const honeypot = input.honeypotField ?? "website_url_hp";
  if (String(input.values[honeypot] ?? "").trim()) {
    return { ok: false, status: 400, error: "submission rejected" };
  }
  const missing = input.required
    .filter((f) => !String(input.values[f.id] ?? "").trim())
    .map((f) => f.label);
  if (missing.length) return { ok: false, status: 400, error: "missing required fields", missing };
  const email = input.emailFieldId ? String(input.values[input.emailFieldId] ?? "").trim() : "";
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, status: 400, error: "invalid email" };
  }
  for (const value of Object.values(input.values)) {
    if (value.length > 5000) return { ok: false, status: 400, error: "field too long" };
  }
  return { ok: true };
}

// ---- Database-driven sections (Phase 2) ----------------------------------

export type DatabasePreset = {
  id: string;
  label: string;
  dbKey: string;
  titleField: string;
  subtitleField: string;
  bodyField: string;
  publishField: string;
};

export const DATABASE_PRESETS: DatabasePreset[] = [
  { id: "products", label: "Products", dbKey: "website:store-products", titleField: "Product", subtitleField: "Price", bodyField: "SKU", publishField: "Status" },
  { id: "services", label: "Services", dbKey: "website:offers", titleField: "Plan", subtitleField: "Period", bodyField: "Features", publishField: "" },
  { id: "team", label: "Team", dbKey: "hr:employees", titleField: "Name", subtitleField: "Role", bodyField: "Department", publishField: "" },
  { id: "jobs", label: "Jobs", dbKey: "hr:job-postings", titleField: "Title", subtitleField: "Location", bodyField: "Description", publishField: "Status" },
  { id: "projects", label: "Projects", dbKey: "website:portfolio", titleField: "Title", subtitleField: "Category", bodyField: "Description", publishField: "" },
  { id: "reviews", label: "Reviews", dbKey: "website:testimonials", titleField: "Name", subtitleField: "Company", bodyField: "Quote", publishField: "" },
  { id: "locations", label: "Locations", dbKey: "website:locations", titleField: "Location", subtitleField: "City", bodyField: "Address", publishField: "" },
  { id: "promotions", label: "Promotions", dbKey: "website:offers", titleField: "Plan", subtitleField: "Price", bodyField: "Features", publishField: "" },
  { id: "availability", label: "Availability", dbKey: "website:bookings", titleField: "Service", subtitleField: "Date", bodyField: "Time", publishField: "Status" },
  { id: "faq", label: "FAQ", dbKey: "website:faqs", titleField: "Question", subtitleField: "Category", bodyField: "Answer", publishField: "" },
];

export function databasePreset(id: string): DatabasePreset {
  return DATABASE_PRESETS.find((p) => p.id === id) ?? DATABASE_PRESETS[0];
}

const PUBLISHED_VALUES = new Set([
  "yes", "true", "1", "published", "publish", "active", "open", "featured", "confirmed", "available",
]);

export type DatabaseRecord = Record<string, string>;

/**
 * Filter and map database rows for a section (F09). Only the declared
 * mapping fields are projected. A named publish field is a visibility
 * declaration: rows missing it, or holding a non-public value, are
 * denied rather than shown, so internal and draft rows never render.
 */
export function mapDatabaseRecords(
  rows: DatabaseRecord[],
  mapping: { titleField: string; subtitleField?: string; bodyField?: string; imageField?: string; linkField?: string; publishField?: string; limit?: number }
): { title: string; subtitle: string; body: string; image: string; href: string }[] {
  const limit = Math.min(60, Math.max(1, Number(mapping.limit) || 12));
  return rows
    .filter((row) => {
      if (!mapping.publishField) return false;
      const value = row[mapping.publishField];
      if (value === undefined || value === "") return false;
      return PUBLISHED_VALUES.has(String(value).trim().toLowerCase());
    })
    .slice(0, limit)
    .map((row) => ({
      title: String(row[mapping.titleField] ?? "").slice(0, 200),
      subtitle: mapping.subtitleField ? String(row[mapping.subtitleField] ?? "").slice(0, 200) : "",
      body: mapping.bodyField ? String(row[mapping.bodyField] ?? "").slice(0, 600) : "",
      image: mapping.imageField ? String(row[mapping.imageField] ?? "") : "",
      href: mapping.linkField ? safeHref(row[mapping.linkField], "") : "",
    }))
    .filter((r) => r.title);
}

// ---- AI website management (Phase 3) -------------------------------------

export type WebsiteBrandContext = {
  businessName: string;
  tagline?: string;
  projects?: { title: string; detail?: string }[];
  reviews?: { quote: string; author?: string }[];
};

/**
 * Deterministic draft builder used by the fake provider in tests and as
 * the fallback when no AI provider answers. The result is always a
 * draft for approval. Nothing here publishes.
 */
export function buildAiDraftPage(instruction: string, brand: WebsiteBrandContext): PuckData {
  const topic = instruction.trim().replace(/\s+/g, " ").slice(0, 140) || "A new landing page";
  const projects = (brand.projects ?? []).slice(0, 6);
  const reviews = (brand.reviews ?? []).slice(0, 3);
  const content = [
    makeBlock("Hero", {
      heading: topic,
      subheading: brand.tagline || `From ${brand.businessName}. Review this draft, edit the words, then publish when it reads right.`,
      ctaLabel: "Get in touch",
      ctaHref: "#contact",
      align: "left",
      background: "dark",
    }),
  ];
  if (projects.length) {
    content.push(
      makeBlock("Features", {
        heading: "Recent work",
        subheading: "Pulled from your project records for this draft.",
        items: projects.map((p) => ({ title: p.title, text: p.detail || "" })),
      })
    );
  }
  if (reviews.length) {
    content.push(
      makeBlock("Testimonials", {
        heading: "What customers say",
        items: reviews.map((r) => ({ quote: r.quote, author: r.author || "Customer", role: "" })),
      })
    );
  }
  content.push(
    makeBlock("ContactForm", {
      heading: "Get in touch",
      subheading: "Tell us what you need and we will reply within one working day.",
      buttonLabel: "Send message",
      formId: "wf-f1",
    })
  );
  const data: PuckData = {
    root: { props: { title: topic, draftSource: "ai", approval: "pending" } },
    content,
    zones: {},
  };
  return validatePuckData(data) ?? data;
}

export type ConversionProposal = {
  id: string;
  title: string;
  detail: string;
  status: "pending" | "approved" | "rejected";
};

export function conversionProposals(input: {
  hasContactForm: boolean;
  hasPricing: boolean;
  hasReviews: boolean;
  hasFaq: boolean;
}): ConversionProposal[] {
  const out: ConversionProposal[] = [];
  if (!input.hasContactForm)
    out.push({ id: "add-contact-form", title: "Add a contact form", detail: "The page has no way for a visitor to ask for help. A short form creates a CRM contact and deal on submit.", status: "pending" });
  if (!input.hasPricing)
    out.push({ id: "add-pricing", title: "Add pricing guidance", detail: "Visitors who see a price range qualify themselves before they call.", status: "pending" });
  if (!input.hasReviews)
    out.push({ id: "add-reviews", title: "Add customer reviews", detail: "Reviews from your records give new visitors proof beside the offer.", status: "pending" });
  if (!input.hasFaq)
    out.push({ id: "add-faq", title: "Answer common questions", detail: "A short FAQ handles repeat questions before they reach your inbox.", status: "pending" });
  return out;
}

// ---- Constraint-connected website actions (Phase 4) ----------------------

export type WebsiteActionKind =
  | "leads-landing"
  | "conversion-cta"
  | "capacity-slots"
  | "waitlist"
  | "aov-packages"
  | "inventory-feature"
  | "hiring-careers"
  | "faq";

export type WebsiteActionProposal = {
  kind: WebsiteActionKind;
  title: string;
  detail: string;
  targetMetric: string;
  draft: PuckData;
};

const ACTION_COPY: Record<WebsiteActionKind, { title: string; detail: string; metric: string; heading: string }> = {
  "leads-landing": { title: "Publish a leads landing page", detail: "Demand is the constraint. A focused landing page gives campaigns one clear destination.", metric: "Qualified leads per week", heading: "Get a clear next step" },
  "conversion-cta": { title: "Strengthen the call to action", detail: "Visitors arrive and stall. A direct call to action beside proof lifts conversion.", metric: "Quote requests per week", heading: "Ready when you are" },
  "capacity-slots": { title: "Show open capacity slots", detail: "Spare capacity is going unsold. Publishing open slots turns idle hours into booked work.", metric: "Booked hours per week", heading: "Open slots this week" },
  waitlist: { title: "Open a waitlist", detail: "Demand exceeds capacity. A waitlist captures overflow and proves the case for hiring.", metric: "Waitlist signups", heading: "Join the waitlist" },
  "aov-packages": { title: "Feature packages", detail: "Average order value is the lever. Packages raise the ticket without more leads.", metric: "Average order value", heading: "Packages that cover more" },
  "inventory-feature": { title: "Feature available inventory", detail: "Stock is sitting. Featuring available items moves it while it is on hand.", metric: "Units sold per week", heading: "Available now" },
  "hiring-careers": { title: "Publish the careers page", detail: "Capacity is capped by headcount. A live careers page widens the applicant pool.", metric: "Qualified applicants", heading: "Join the team" },
  faq: { title: "Answer repeat questions", detail: "The same questions eat team time. An FAQ page answers them once, in public.", metric: "Repeat questions per week", heading: "Common questions" },
};

export function proposeWebsiteAction(
  kind: WebsiteActionKind,
  brand: WebsiteBrandContext
): WebsiteActionProposal {
  const copy = ACTION_COPY[kind];
  const extra =
    kind === "hiring-careers"
      ? makeBlock("JobsList", { heading: "Open roles", subheading: "Live from the hiring database.", showClosed: false })
      : kind === "capacity-slots"
        ? makeBlock("DatabaseSection", { heading: "Open slots", preset: "availability", dbKey: "website:bookings", titleField: "Service", subtitleField: "Date", bodyField: "Time", publishField: "Status", limit: 12 })
        : kind === "inventory-feature"
          ? makeBlock("DatabaseSection", { heading: "Available now", preset: "products", dbKey: "website:store-products", titleField: "Product", subtitleField: "Price", bodyField: "SKU", publishField: "Status", limit: 12 })
          : kind === "aov-packages"
            ? makeBlock("Pricing", { heading: "Packages", subheading: "Edit the packages, then publish.", plans: [{ name: "Essential", price: "$0", period: "", features: ["Core service"], highlighted: false }, { name: "Complete", price: "$0", period: "", features: ["Core service", "Priority scheduling"], highlighted: true }] })
            : kind === "faq"
              ? makeBlock("DatabaseSection", { heading: "Common questions", preset: "faq", dbKey: "website:faqs", titleField: "Question", subtitleField: "Category", bodyField: "Answer", publishField: "", limit: 20 })
              : makeBlock("ContactForm", { heading: "Get in touch", subheading: "Tell us what you need.", buttonLabel: "Send message", formId: "wf-f1" });
  const draft: PuckData = {
    root: { props: { title: copy.title, draftSource: "constraint", actionKind: kind, approval: "pending" } },
    content: [
      makeBlock("Hero", {
        heading: copy.heading,
        subheading: `${brand.businessName}. Review this draft before anything goes live.`,
        ctaLabel: "Get in touch",
        ctaHref: "#contact",
        align: "left",
        background: "dark",
      }),
      extra,
    ],
    zones: {},
  };
  return { kind, title: copy.title, detail: copy.detail, targetMetric: copy.metric, draft };
}

/**
 * Map a constraint verdict plus its strongest signals to website
 * actions. Demand points at leads and conversion. Supply points at
 * waitlist, hiring, and FAQ deflection. Spare capacity points at open
 * slots. The owner approves every action before a draft is created.
 */
export function websiteActionsForVerdict(input: {
  verdict: string;
  bottleneckStage?: string;
  capacityBookedPct?: number;
  signalIds?: string[];
}): WebsiteActionKind[] {
  const kinds: WebsiteActionKind[] = [];
  const signals = new Set(input.signalIds ?? []);
  if (input.verdict === "demand") kinds.push("leads-landing", "conversion-cta");
  if (input.verdict === "supply") kinds.push("waitlist", "hiring-careers", "faq");
  if (signals.has("idle-capacity") || (input.capacityBookedPct !== undefined && input.capacityBookedPct < 60))
    kinds.push("capacity-slots");
  if (signals.has("low-aov")) kinds.push("aov-packages");
  if (signals.has("excess-inventory")) kinds.push("inventory-feature");
  if (input.bottleneckStage === "lead-gen" && !kinds.includes("leads-landing")) kinds.push("leads-landing");
  if (input.bottleneckStage === "conversion" && !kinds.includes("conversion-cta")) kinds.push("conversion-cta");
  return [...new Set(kinds)];
}

// ---- Actus starter draft --------------------------------------------------

export function actusStarterPage(): PuckData {
  const block = (type: Parameters<typeof makeBlock>[0], props: Record<string, unknown>) =>
    makeBlock(type, props);
  const data: PuckData = {
    root: {
      props: {
        title: "Actus ERP: Open-source ERP for small and mid-size businesses",
        design: {
          ...DEFAULT_DESIGN,
          fontHeading: '"Public Sans", Arial, sans-serif',
          fontBody: '"Public Sans", Arial, sans-serif',
          colorPrimary: "#096646",
          colorSecondary: "#279763",
          colorBackground: "#ffffff",
          colorText: "#1c2420",
          headerText: "Actus ERP",
          logoImage: "/actus-logo.svg",
          headerLinks: ACTUS_HEADER_LINKS,
          headerCtaLabel: "Join the waitlist",
          headerCtaHref: "/waitlist",
          sourceLinkLabel: "Source",
          sourceLinkHref: "https://github.com/actuserp/actus-erp",
          footerText: ACTUS_FOOTER.text,
          footerLinks: ACTUS_FOOTER.links,
          footerColumns: ACTUS_FOOTER.columns,
          copyright: ACTUS_FOOTER.copyright,
          socialLinks: ACTUS_FOOTER.socialLinks,
          footerNewsletter: ACTUS_FOOTER.newsletter,
          footerContact: ACTUS_FOOTER.contact,
          aiLink: ACTUS_FOOTER.aiLink,
        },
      },
    },
    content: [
      block("Hero", {
        id: "home-hero",
        heading: "Open-source ERP for small and mid-size businesses.",
        subheading: "Manage sales, accounting, inventory, projects and people in one connected workspace. Customize Actus around the way your business actually works.",
        ctaLabel: "Get Actus",
        ctaHref: "/open-source",
        secondaryLabel: "Take a product tour",
        secondaryTargetBlockId: "home-tour",
        secondaryStartItemId: "crm",
        align: "center",
        background: "light",
        width: "wide",
        headingScale: "large",
        paddingY: 32,
      }),
      block("ProductTour", {
        id: "home-tour",
        heading: "See Actus at work",
        subheading: "Real screens from the demo company. Pick a module, then enlarge any screen.",
        paddingY: 24,
        initialItemId: "orders",
        enableZoom: true,
        items: ACTUS_TOUR_ITEMS,
      }),
      block("Features", {
        heading: "Start with the constraint",
        subheading: "Actus weighs supply against demand with your own numbers, names the limiting step, and turns the fix into a tracked experiment.",
        items: [
          { title: "Evidence first", text: "Deals, quotes, orders, capacity, and overdue work feed one diagnosis with a confidence level." },
          { title: "One bottleneck", text: "The verdict names the side and the step that limits growth, with the signals behind it." },
          { title: "Tracked follow-through", text: "Every prescription becomes an experiment with an owner, a target, and a review date." },
        ],
      }),
      block("Features", {
        heading: "Process mapping: the process tree is the home view",
        subheading: "Demand, supply, and operations processes sit on one tree. Steps belong to roles, and each workflow carries its owner, tools, and handoffs.",
        items: [
          { title: "Map the work", text: "Draw each process once. The tree shows how a lead becomes a delivered, paid job." },
          { title: "Assign roles", text: "Steps name the role responsible, so the process survives staff changes." },
          { title: "Run the workflow", text: "Executable workflows turn the map into tasks, approvals, and AI help at the step." },
        ],
      }),
      block("Features", {
        heading: "AI implementation, inside the ERP",
        subheading: "Connect the AI provider you already pay for. Skills live in Actus as data, linked to the workflow tasks that use them.",
        items: [
          { title: "Any provider", text: "ChatGPT, Claude, Groq, and Flo connect with your own API keys, encrypted per business." },
          { title: "Permission scoped", text: "Retrieval respects the signed-in user, their business, and the fields their role may see." },
          { title: "Grounded answers", text: "The assistant answers from ERP data and says so plainly when the data does not cover a question." },
        ],
      }),
      block("Features", {
        heading: "Field service and agency templates",
        subheading: "Start from a working setup for your trade or agency, then shape it. Field service software for small business and service business management in one open source ERP: open source CRM, open source accounting, accounting and payroll, payroll for small business, and a business dashboard in the same system as jobs, quotes, and invoices. An ERP for small business that grows into mid-size operations.",
        items: [
          { title: "Business templates", text: "Custom fields, custom tabs and subtabs, relational fields, and custom reporting installed in one step, recorded per business." },
          { title: "Website builder", text: "Pages built from structured blocks, published to your site, with forms that create CRM leads." },
          { title: "Database sections", text: "Services, team, jobs, projects, and reviews on the site stay in step with the records behind them." },
        ],
      }),
      block("Pricing", {
        heading: "Pricing",
        subheading: "Monthly only. Download the open source ERP free and host it yourself, or let us host it for you. Built with a business process improvement consultant view of how small and mid-size businesses actually run.",
        plans: [
          { name: "Founders", price: "$0", period: "self-hosted", features: ["Free download", "Deploy on your own Vercel and Supabase", "Your data stays in your accounts"], highlighted: false },
          { name: "Hosted Small Business", price: "$500", period: "per month", features: ["Actus hosted for you", "Updates handled", "Email support"], highlighted: true },
          { name: "Hosted Medium", price: "$1,499", period: "per month", features: ["Higher usage limits", "Priority support", "Onboarding help"], highlighted: false },
          { name: "Enterprise", price: "From $5,999", period: "per month", features: ["Custom limits", "Dedicated support", "Migration planning"], highlighted: false },
        ],
      }),
      block("ContactForm", {
        heading: "Join the waitlist",
        subheading: "Tell us about your business. We reply with next steps and a first look at the build.",
        buttonLabel: "Join the waitlist",
        formId: "wf-f1",
      }),
    ],
    zones: {},
  };
  return stableStarterBlocks(validatePuckData(data) ?? data);
}
