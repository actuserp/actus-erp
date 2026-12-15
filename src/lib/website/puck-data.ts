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

/**
 * Validate parsed JSON as Puck data. Returns the data with unknown block
 * types dropped (an AI that invents a block must not break the editor),
 * or null when the shape is not a page at all.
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
        for (const key of ["title", "text", "quote"]) {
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
