// Shared types for the website builder V2 (custom post types, field
// groups, query listings, dynamic tokens, templates).
//
// The page/post body contract shared with builders A (Puck editor) and B
// (content model) is Puck JSON:
//   { root: { props: Record<string, unknown> },
//     content: [{ type: string, props: Record<string, unknown> }],
//     zones: Record<string, unknown> }
// A template stores exactly that shape as a JSON string in the
// website:templates seed DB. The render layer (src/lib/website/render.ts)
// reads the same shape, so the visual editor, the AI, and the public
// renderer never diverge.

export type PuckData = {
  root: { props: Record<string, unknown> };
  content: { type: string; props: Record<string, unknown> }[];
  zones: Record<string, unknown>;
};

export function isPuckData(v: unknown): v is PuckData {
  if (!v || typeof v !== "object") return false;
  const d = v as { root?: unknown; content?: unknown };
  return (
    !!d.root &&
    typeof d.root === "object" &&
    Array.isArray(d.content) &&
    d.content.every((b) => b && typeof b === "object" && typeof (b as { type?: unknown }).type === "string")
  );
}

// ---- Custom post types (website:post-types) ----
// A post type is a VIEW over an existing Actus database, never a copy:
// the same row is edited in Actus and shown on the site.
export type PostType = {
  id: string; // wc-* row id in website:post-types
  label: string;
  dbKey: string; // e.g. "hr:job-postings"
  slugPattern: string; // e.g. "/jobs/:slug" (:slug is replaced by the item slug)
  public: boolean;
  singleTemplateId: string | null;
  schema: string | null; // JSON-LD schema per post type: "JobPosting", "Review", ...
  settings?: {
    singular?: string;
    archiveSlug?: string;
    archive?: boolean;
    supports?: string[];
    menuPosition?: number;
    sitemap?: boolean;
    // Show this content type as its own item in the Website sidebar.
    // Absent means the default in src/lib/nav-rules.js applies; an
    // explicit true or false is the user's choice and is preserved
    // by repair, reseed, and settings saves.
    showInSidebar?: boolean;
  };
};

// ---- Field groups / ACF (website:field-groups) ----
export const FIELD_TYPES = [
  "text",
  "textarea",
  "rich text",
  "number",
  "date",
  "image",
  "gallery",
  "url",
  "email",
  "file",
  "select",
  "checkbox",
  "true/false",
  "relation",
  "relationship",
  "taxonomy",
  "repeater",
  "group",
  "color",
  "embed",
  "FAQ repeater",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export type FieldDef = {
  colId: string; // custom_cols id on the post type's database
  type: FieldType;
  label: string;
  help?: string;
  required?: boolean;
  options?: string[]; // select choices
  target?: string; // relation: target database key, e.g. "hr:employees"
  itemType?: string; // repeater: type of each item ("text" today)
};

export type FieldGroup = {
  id: string; // wc-* row id in website:field-groups
  name: string;
  postTypeId: string;
  fields: FieldDef[];
};

// ---- Templates (website:templates) ----
export type TemplateKind = "single" | "archive";
export type WebsiteTemplate = {
  id: string; // wc-* row id in website:templates
  name: string;
  kind: TemplateKind;
  postTypeId: string;
  puck: PuckData;
};

// ---- One public item of a post type ----
export type PostItem = {
  id: string;
  dbKey: string;
  postTypeId: string;
  title: string;
  slug: string;
  url: string; // public URL from the slug pattern, e.g. "/jobs/service-technician"
  date: string | null; // first date column value, or null
  author: string | null; // record_meta created_by
  status: string | null; // first status column value, or null
  // Base columns keyed by slugified label (e.g. fields.department) plus
  // custom/field-group columns keyed by colId (e.g. fields.salary) and by
  // slugified label. Relation values stay as raw markers ("@co:co1",
  // "@sb:hr:employees:e2"); tokens resolve them to names.
  fields: Record<string, unknown>;
  // Resolved display values for the API/JSON consumer: relation markers
  // replaced by the related record's title, repeaters kept as arrays.
  display: Record<string, unknown>;
  meta: { createdAt: string; createdBy: string; updatedAt: string; updatedBy: string };
};

export type QueryFilter = {
  category?: string;
  tag?: string;
  status?: string;
  author?: string;
  dateFrom?: string; // YYYY-MM-DD, inclusive, on the first date column
  dateTo?: string; // YYYY-MM-DD, inclusive
  search?: string; // substring match on title + text columns
  field?: Record<string, string>; // exact match on custom-field values, by colId
  limit?: number;
  offset?: number;
};

export type QueryListingProps = {
  postType: string; // post type id (wc-*) or database key
  skin?: "grid" | "list" | "carousel" | "filterable";
  category?: string;
  tag?: string;
  status?: string;
  perPage?: number;
};

export type TokenDef = {
  token: string; // e.g. "{{post.title}}"
  label: string;
  group: "Post" | "Field" | "Author" | "Related" | "Listing";
  example: string;
};

// Context handed to the token resolver at render time.
export type TokenContext = {
  post?: PostItem;
  listingCount?: number;
  // Related-record titles, keyed by the relation field's colId, resolved
  // by the caller (post-types.ts) so tokens.ts stays free of DB access.
  related?: Record<string, { name: string; url: string | null }>;
};

// Minimal Puck-compatible block config shape, written without importing
// Puck (builder A owns the @measured/puck dependency). Builder A wires a
// block into the editor config as:
//   config.components.QueryListing = queryListingBlock
// where queryListingBlock satisfies this shape.
export type WebsiteBlockConfig = {
  type: string;
  label: string;
  fields: Record<string, { type: string; label?: string; options?: { label: string; value: string }[] }>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  component: React.ComponentType<any>;
  defaultProps?: Record<string, unknown>;
};

// ---- from F (features 1-32) ----
// Website builder (builder F, features 1-32): shared types.
// Pages and posts live in the seed-row databases website:pages and
// website:posts; every other website content type is a seed-row database
// too (see src/lib/website/store.ts), so the ERP database engine is the
// single source of truth and the website admin edits the same rows the
// public site renders.

export type ContentKind = "pages" | "posts";
export type ContentStatus = "Draft" | "Published" | "Scheduled" | "Trashed";

export interface WebsiteBlock {
  type: string;
  [key: string]: unknown;
}

export interface PageContent {
  blocks: WebsiteBlock[];
}





export interface RevisionRow {
  id: string;
  pageId: string;
  version: string;
  created: string;
  author: string;
  snapshot: PageContent;
  note: string;
}

export interface MediaRow {
  id: string;
  file: string;
  folder: string;
  alt: string;
  type: string;
  size: string;
  url: string;
}

export interface FormField {
  id: string;
  label: string;
  type: "text" | "email" | "tel" | "textarea" | "select" | "file" | "checkbox";
  required?: boolean;
  options?: string[];
  /** Show this field only when another field's value matches. Feature 30. */
  showIf?: { field: string; equals: string };
}

export interface FormDef {
  id: string;
  name: string;
  type: string;
  fields: FormField[];
  created: string;
}

export interface SearchHit {
  kind: string;
  dbKey: string;
  id: string;
  title: string;
  snippet: string;
  url: string;
}

/** Database keys the website builder reads. Reuses seeded DBs where they
 *  exist (jobs, products, events); website:* keys are new seed DBs. */
export const WEBSITE_DBS = {
  pages: "website:pages",
  posts: "website:posts",
  versions: "website:page-versions",
  media: "website:media",
  testimonials: "website:testimonials",
  faqs: "website:faqs",
  offers: "website:offers",
  forms: "website:forms",
  submissions: "website:form-submissions",
  caseStudies: "website:case-studies",
  portfolio: "website:portfolio",
  locations: "website:locations",
  jobs: "hr:job-postings",
  products: "purchasing:products-and-stock",
  events: "marketing:events",
  employees: "hr:employees",
} as const;

export function newWfId(prefix: string): string {
  return `wf-${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

// Merged PageRow/PostRow: union of F (content-bearing) and G (site/type) shapes.
// Fields only one builder sets are optional so both builders' constructors compile.
export interface PageRow {
  id: string;
  title: string;
  slug: string;
  status: string;
  site?: string;
  type?: string;
  updated?: string;
  publishAt?: string;
  unpublishAt?: string;
  author?: string;
  category?: string;
  content?: PageContent;
  entity?: string;
}

export interface PostRow {
  id: string;
  title: string;
  slug: string;
  status: string;
  category?: string;
  tags?: string;
  author?: string;
  publishAt?: string;
  unpublishAt?: string;
  published?: string;
  excerpt?: string;
  content?: PageContent;
  site?: string;
  publishDate?: string;
  entity?: string;
}

// ---- from G (features 33-72) ----
// Website builder (features 33-72): shared types and the seed-row store.
// All website content lives in seeded databases (website:*) in the local
// SQLite file, read/written through the same seed_rows tables as the rest
// of Actus. Row ids are wg-* for website rows. Nothing here touches the
// ERP client; API routes and the preview renderer are the consumers.
//
// Interface notes for the other website builders (A-F):
// - website:sites is the shared site registry: one row per site, Entity
//   column is the Actus entity tag ("Entity 1" / "Entity 2").
// - website:pages / website:posts are the shared content tables. Column
//   order is fixed by seed-data/seed.json; use the named index maps in
//   store.ts (PAGE_COLS / POST_COLS) rather than numeric indexes.
// - Puck page data lives in custom_values on website:pages under col id
//   "puck" (JSON string). Builders A/B own the editor; this module only
//   reads it for preview/render and writes it on template import.

export type SiteRow = {
  id: string;
  name: string;
  entity: string;
  domain: string;
  status: string;
  stagingUrl: string;
};





export type DesignTokens = {
  colors: { primary: string; secondary: string; background: string; text: string };
  fonts: { heading: string; body: string };
  spacing: { section: string };
  buttons: { radius: string };
};

export const DEFAULT_TOKENS: DesignTokens = {
  colors: { primary: "#0e7490", secondary: "#f59e0b", background: "#ffffff", text: "#1f2937" },
  fonts: { heading: "system-ui", body: "system-ui" },
  spacing: { section: "4rem" },
  buttons: { radius: "0.5rem" },
};

// Puck data shape (subset): the editor (builder A) owns the full schema.
// This module only needs content/root/props to render a preview.


export type BlockType =
  | "Hero"
  | "Text"
  | "Heading"
  | "Image"
  | "Button"
  | "BeforeAfter"
  | "Countdown"
  | "Tabs"
  | "Accordion"
  | "SortableTable"
  | "QuoteRequest"
  | "Booking"
  | "ClickToCall"
  | "ChatSlot"
  | "Spacer";

export type EditorialStatus = "Draft" | "In review" | "Approved" | "Published" | "Scheduled";

// Allowed editorial transitions (feature 65). Publish is the only move
// out of Approved; anything can go back to Draft.
export const WORKFLOW_TRANSITIONS: Record<EditorialStatus, EditorialStatus[]> = {
  Draft: ["In review", "Scheduled", "Published"],
  "In review": ["Approved", "Draft"],
  Approved: ["Published", "Draft"],
  Published: ["Draft"],
  Scheduled: ["Published", "Draft"],
};

export type WebsiteRole = "Editor" | "Author" | "Contributor";

export const WEBSITE_ROLE_PERMS: Record<WebsiteRole, { canPublish: boolean; canEditAll: boolean; canModerate: boolean }> = {
  Editor: { canPublish: true, canEditAll: true, canModerate: true },
  Author: { canPublish: false, canEditAll: false, canModerate: false },
  Contributor: { canPublish: false, canEditAll: false, canModerate: false },
};
