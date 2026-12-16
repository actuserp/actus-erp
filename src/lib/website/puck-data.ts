// Shared Puck page-data helpers for the Actus website builder (V1).
// The page model is Puck JSON, never raw HTML/CSS: { root, content, zones }.
// A page body is stored as a JSON string of this shape in the Body cell of
// website:pages, and a version body the same way in website:page-versions.
// Other builders (public render, MCP write tools, templates) import from
// here so every editor of a page speaks the same shape.

export type PuckComponentData = {
  type: string;
  props: Record<string, unknown> & { id: string };
};

export type PuckData = {
  root: { props: Record<string, unknown> };
  content: PuckComponentData[];
  zones?: Record<string, PuckComponentData[]>;
};

// Every block type the shared library defines. Starter templates, the AI
// generator, the editor, staging preview, and the public site all use
// this one list, so a block can never be authored in one place and
// silently dropped by the parser in another.
export const WEBSITE_BLOCK_TYPES = [
  "Hero",
  "Features",
  "Pricing",
  "Testimonials",
  "Faq",
  "Gallery",
  "ContactForm",
  "Footer",
  "JobsList",
  "Text",
  "Heading",
  "Image",
  "Button",
  "BeforeAfter",
  "Countdown",
  "Tabs",
  "Accordion",
  "SortableTable",
  "QuoteRequest",
  "Booking",
  "ClickToCall",
  "ChatSlot",
  "Spacer",
  "Header",
  "Columns",
  "DatabaseSection",
  "ReusableBlock",
  "CustomCss",
  "VideoEmbed",
  "EmbedHtml",
  "TableOfContents",
  "RelatedPages",
  "AuthorBox",
  "DirectorySearch",
  "NewsletterForm",
  "CookieNotice",
  "AnnouncementBar",
  "DashboardCharts",
  "ProductTour",
] as const;

export type WebsiteBlockType = (typeof WEBSITE_BLOCK_TYPES)[number];

export function isWebsiteBlockType(type: string): type is WebsiteBlockType {
  return (WEBSITE_BLOCK_TYPES as readonly string[]).includes(type);
}

let blockCounter = 0;

/** One block with a unique id, in the shape Puck expects. */
export function makeBlock(type: WebsiteBlockType, props: Record<string, unknown> = {}): PuckComponentData {
  blockCounter += 1;
  return {
    type,
    props: { id: `${type}-${Date.now().toString(36)}-${blockCounter}`, ...props },
  };
}

/** An empty page: title only, no blocks. */
export function createEmptyPage(title = "Untitled page"): PuckData {
  return { root: { props: { title } }, content: [], zones: {} };
}

export type PuckValidation = { data: PuckData | null; errors: string[] };

/**
 * Strict validation for saves (Builder PR1): unknown block types,
 * malformed blocks, and duplicate block IDs are explicit errors, so a
 * save can refuse instead of silently discarding a block. Read paths
 * keep using validatePuckData below, which tolerates legacy bodies.
 */
export function validatePuckDataStrict(value: unknown): PuckValidation {
  const errors: string[] = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { data: null, errors: ["body must be Puck JSON: an object with root and content."] };
  }
  const v = value as { root?: unknown; content?: unknown; zones?: unknown };
  if (!v.root || typeof v.root !== "object" || Array.isArray(v.root)) errors.push("Puck JSON needs a root object.");
  if (!Array.isArray(v.content)) errors.push("Puck JSON needs a content array of blocks.");
  if (errors.length) return { data: null, errors };
  const seen = new Set<string>();
  const check = (items: unknown[], where: string) => {
    items.forEach((item, i) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        errors.push(`${where}[${i}] is not a block object.`);
        return;
      }
      const it = item as { type?: unknown; props?: unknown };
      if (typeof it.type !== "string" || !isWebsiteBlockType(it.type)) {
        errors.push(`${where}[${i}] has unknown block type ${JSON.stringify(it.type ?? null)}.`);
        return;
      }
      const props = it.props && typeof it.props === "object" && !Array.isArray(it.props)
        ? (it.props as Record<string, unknown>) : null;
      if (!props) {
        errors.push(`${where}[${i}] (${it.type}) needs a props object.`);
        return;
      }
      const id = typeof props.id === "string" ? props.id : "";
      if (!id) errors.push(`${where}[${i}] (${it.type}) needs a stable block id.`);
      else if (seen.has(id)) errors.push(`duplicate block id ${id}.`);
      else seen.add(id);
    });
  };
  check(v.content as unknown[], "content");
  if (v.zones !== undefined) {
    if (!v.zones || typeof v.zones !== "object" || Array.isArray(v.zones)) {
      errors.push("Puck JSON zones, when present, must be an object.");
    } else {
      for (const [zone, items] of Object.entries(v.zones as Record<string, unknown>)) {
        if (!Array.isArray(items)) errors.push(`zones.${zone} must be an array of blocks.`);
        else check(items, `zones.${zone}`);
      }
    }
  }
  if (errors.length) return { data: null, errors };
  return { data: validatePuckData(value), errors: [] };
}

/**
 * Validate parsed JSON as Puck data for reading. Unknown block types
 * are dropped on read so a legacy body never breaks the editor; saves
 * go through validatePuckDataStrict and refuse unknown types instead.
 */
export function validatePuckData(value: unknown): PuckData | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { root?: unknown; content?: unknown; zones?: unknown };
  if (!v.root || typeof v.root !== "object") return null;
  if (!Array.isArray(v.content)) return null;
  const rootProps =
    (v.root as { props?: unknown }).props && typeof (v.root as { props: unknown }).props === "object"
      ? ((v.root as { props: Record<string, unknown> }).props as Record<string, unknown>)
      : {};
  const content: PuckComponentData[] = [];
  for (const item of v.content as unknown[]) {
    if (!item || typeof item !== "object") continue;
    const it = item as { type?: unknown; props?: unknown };
    if (typeof it.type !== "string" || !isWebsiteBlockType(it.type)) continue;
    const props =
      it.props && typeof it.props === "object" ? (it.props as Record<string, unknown>) : {};
    const id = typeof props.id === "string" && props.id ? props.id : `${it.type}-${content.length + 1}`;
    content.push({ type: it.type, props: { ...props, id } });
  }
  const zones: Record<string, PuckComponentData[]> = {};
  if (v.zones && typeof v.zones === "object") {
    for (const [zone, items] of Object.entries(v.zones as Record<string, unknown>)) {
      if (!Array.isArray(items)) continue;
      zones[zone] = items
        .filter(
          (item): item is { type: string; props: Record<string, unknown> } =>
            !!item && typeof item === "object" && typeof (item as { type?: unknown }).type === "string"
        )
        .filter((item) => isWebsiteBlockType(item.type))
        .map((item, i) => ({
          type: item.type,
          props: {
            ...(item.props && typeof item.props === "object" ? item.props : {}),
            id:
              typeof (item.props as Record<string, unknown> | undefined)?.id === "string"
                ? ((item.props as Record<string, unknown>).id as string)
                : `${item.type}-${zone}-${i + 1}`,
          },
        }));
    }
  }
  return { root: { props: rootProps }, content, zones };
}

/** Parse a stored page-body string; null when it is not valid Puck JSON. */
export function parsePuckBody(body: string): PuckData | null {
  if (!body || typeof body !== "string") return null;
  try {
    return validatePuckData(JSON.parse(body));
  } catch {
    return null;
  }
}

/** Serialize page data for storage in a Body cell. */
export function stringifyPuckBody(data: PuckData): string {
  return JSON.stringify(data);
}

// ---- SEO text extraction (V3, f96) --------------------------------------
// Client-safe: the per-post SEO panel in the editor runs the readability
// + SEO analysis against the live page text, so the editor extracts it
// from the current Puck data. Mirrors the server-side puckText in
// lib/website/seo.ts, which the bulk audit uses.

export type PuckSeoText = {
  bodyText: string;
  headings: string[];
  images: { src: string; alt: string }[];
};

export function extractPuckSeoText(data: PuckData | null): PuckSeoText {
  const out: PuckSeoText = { bodyText: "", headings: [], images: [] };
  if (!data) return out;
  const walk = (node: PuckComponentData): void => {
    const props = node.props ?? {};
    for (const key of ["heading", "subheading", "text", "content", "label", "title"]) {
      const value = props[key];
      if (typeof value === "string" && value) {
        out.bodyText += " " + value;
        if (key === "heading" || key === "title") out.headings.push(value);
      }
    }
    if (typeof props.image === "string" && props.image) {
      out.images.push({ src: props.image, alt: typeof props.alt === "string" ? props.alt : "" });
    }
    if (Array.isArray(props.images)) {
      // Gallery blocks carry their images as an array of { src, alt }.
      for (const img of props.images as Record<string, unknown>[]) {
        if (typeof img.src === "string" && img.src) {
          out.images.push({ src: img.src, alt: typeof img.alt === "string" ? img.alt : "" });
        }
      }
    }
    if (Array.isArray(props.items)) {
      for (const item of props.items as Record<string, unknown>[]) {
        for (const key of ["title", "text", "quote", "label", "caption", "heading"]) {
          const value = item[key];
          if (typeof value === "string" && value) out.bodyText += " " + value;
        }
        if (typeof item.src === "string" && item.src) {
          out.images.push({ src: item.src, alt: typeof item.alt === "string" ? item.alt : "" });
        }
      }
    }
  };
  data.content.forEach(walk);
  if (data.zones) Object.values(data.zones).forEach((arr) => arr.forEach(walk));
  out.bodyText = out.bodyText.trim();
  return out;
}

// ---- Page template binding (Builder PR1) -----------------------------
// A bound page stores its template ID and version plus its own field
// values in root props, separate from the shared layout. Rendering a
// bound page merges the template layout with the page values, so a
// template spacing change reaches every bound page while each page
// keeps its distinct copy and overrides. Legacy pages with no binding
// are standalone and render their stored body unchanged.

export type TemplateBinding = {
  mode: "bound" | "standalone";
  templateId: string;
  templateVersion: string;
  /** Page-owned field values keyed by section key. */
  fields: Record<string, Record<string, unknown>>;
};

export function templateBindingOf(data: PuckData): TemplateBinding {
  const raw = (data.root?.props?.templateBinding ?? {}) as Record<string, unknown>;
  const templateId = typeof raw.templateId === "string" ? raw.templateId : "";
  return {
    mode: raw.mode === "bound" && templateId ? "bound" : "standalone",
    templateId,
    templateVersion: typeof raw.templateVersion === "string" ? raw.templateVersion : "",
    fields:
      raw.fields && typeof raw.fields === "object" && !Array.isArray(raw.fields)
        ? (raw.fields as Record<string, Record<string, unknown>>)
        : {},
  };
}

export function withTemplateBinding(data: PuckData, binding: TemplateBinding): PuckData {
  return {
    ...data,
    root: { props: { ...(data.root?.props ?? {}), templateBinding: binding } },
  };
}

/** Stable section key for a block: explicit sectionKey, else its ID. */
export function sectionKeyOf(block: PuckComponentData): string {
  const key = block.props.sectionKey;
  return typeof key === "string" && key ? key : String(block.props.id ?? "");
}

/**
 * Merge a template layout with a bound page's field values. Layout
 * props (spacing, responsive overrides, order) come from the
 * template; copy props the page owns (heading, text, subheading,
 * items, image) come from the page fields for that section key, then
 * from the page's own stored block with the same section key.
 */
export function applyTemplateBinding(page: PuckData, template: PuckData): PuckData {
  const binding = templateBindingOf(page);
  if (binding.mode !== "bound") return page;
  const tplByKey = new Map(template.content.map((b) => [sectionKeyOf(b), b]));
  const copyProps = ["heading", "text", "subheading", "items", "image", "alt", "ctaLabel", "ctaHref", "label", "href", "buttonLabel", "formId", "mode", "plans", "tabs", "initialItemId", "enableZoom"];
  // Page order wins; a matching template section supplies layout props
  // (spacing, background, order-independent styling) while the page
  // keeps its copy, block ID, type, and device overrides. Page blocks
  // with no template section (tour, directory, forms) render as stored,
  // so conversion never drops content (Batch 6b, F27).
  const content = page.content.map((own) => {
    const key = sectionKeyOf(own);
    const tplBlock = tplByKey.get(key);
    const fields = binding.fields[key] ?? {};
    const props: Record<string, unknown> = { ...(tplBlock?.props ?? {}), ...own.props };
    for (const prop of copyProps) {
      if (fields[prop] !== undefined) props[prop] = fields[prop];
    }
    if (fields.responsive !== undefined) props.responsive = fields.responsive;
    props.id = String(own.props.id);
    props.sectionKey = key;
    return { type: own.type, props: props as PuckComponentData["props"] };
  });
  return {
    root: { props: { ...(template.root?.props ?? {}), ...(page.root?.props ?? {}) } },
    content,
    zones: page.zones ?? template.zones ?? {},
  };
}
