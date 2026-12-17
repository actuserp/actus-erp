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

// For freshly generated templates only. Editor-created and stored block IDs
// are permanent, including explicit anchors referenced by tour buttons.
export function stableStarterBlocks(data: PuckData): PuckData {
  return { ...data, content: data.content.map((block, i) => {
    const { id } = block.props;
    if (!id.startsWith(block.type + "-") || !/^[A-Za-z]+-[a-z0-9]+-\d+$/.test(id)) return block;
    return { ...block, props: { ...block.props, id: "starter-" + block.type + "-" + (i + 1) } };
  }) };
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
 * Props the shared template owns: structure and styling. A template
 * edit to one of these reaches every bound page on the next render.
 * Everything else (heading, text, items, links, form wiring) is page
 * copy and the page block is the single authoritative value (W2):
 * the binding.fields snapshot taken at conversion time is never
 * reapplied over a saved edit. A page may pin a layout prop locally
 * by naming it in props.localOverrides.
 */
export const TEMPLATE_LAYOUT_PROPS = [
  "paddingY", "spacing", "headingScale", "align", "background",
  "backgroundColor", "backgroundImage", "width", "responsive",
  "animation", "parallax", "mediaPosition", "columns", "gap",
] as const;

/** Page-owned copy props, mirrored into binding.fields on save. */
export const PAGE_COPY_PROPS = [
  "heading", "subheading", "text", "items", "image", "alt",
  "ctaLabel", "ctaHref", "secondaryLabel", "secondaryHref",
  "secondaryTargetBlockId", "secondaryStartItemId", "label", "href",
  "buttonLabel", "formId", "mode", "plans", "tabs", "initialItemId",
  "enableZoom", "name", "role", "bio", "url", "src", "phone",
  "whatsapp", "rows", "sourcePrefix", "sort", "topLevelOnly",
] as const;

/**
 * Refresh binding.fields from the page blocks (the authoritative
 * copy) so the stored snapshot can never disagree with a save.
 * Standalone pages return unchanged.
 */
export function syncTemplateBindingFields(data: PuckData): PuckData {
  const binding = templateBindingOf(data);
  if (binding.mode !== "bound") return data;
  const fields: Record<string, Record<string, unknown>> = {};
  for (const block of data.content) {
    const owned: Record<string, unknown> = {};
    for (const prop of PAGE_COPY_PROPS) {
      if (block.props[prop] !== undefined) owned[prop] = block.props[prop];
    }
    fields[sectionKeyOf(block)] = owned;
  }
  return withTemplateBinding(data, { ...binding, fields });
}

/**
 * Merge a template layout with a bound page. The template drives
 * section order and layout props; the page block drives copy, so a
 * saved heading renders as saved and two pages on one template keep
 * distinct copy. Template sections the page does not have yet are
 * inserted (a new shared section appears everywhere); page-only
 * sections are preserved at their relative position. Explicit
 * localOverrides on a page block win over template layout.
 */
export function applyTemplateBinding(page: PuckData, template: PuckData): PuckData {
  const binding = templateBindingOf(page);
  if (binding.mode !== "bound") return page;
  const layout = new Set<string>(TEMPLATE_LAYOUT_PROPS as readonly string[]);
  const pageByKey = new Map(page.content.map((b) => [sectionKeyOf(b), b]));
  const templateKeys = new Set(template.content.map((b) => sectionKeyOf(b)));

  const mergeMatched = (own: PuckComponentData, tpl: PuckComponentData): PuckComponentData => {
    const key = sectionKeyOf(own);
    const overrides = new Set(
      Array.isArray(own.props.localOverrides) ? (own.props.localOverrides as unknown[]).map(String) : []
    );
    const props: Record<string, unknown> = { ...tpl.props };
    for (const [prop, value] of Object.entries(own.props)) {
      if (layout.has(prop) && tpl.props[prop] !== undefined && !overrides.has(prop)) continue;
      props[prop] = value;
    }
    props.id = String(own.props.id);
    props.sectionKey = key;
    return { type: own.type, props: props as PuckComponentData["props"] };
  };
  const templateOnly = (tpl: PuckComponentData): PuckComponentData => {
    const key = sectionKeyOf(tpl);
    const fields = binding.fields[key] ?? {};
    const props: Record<string, unknown> = { ...tpl.props };
    for (const prop of PAGE_COPY_PROPS) {
      if (fields[prop] !== undefined) props[prop] = fields[prop];
    }
    props.id = String(tpl.props.id);
    props.sectionKey = key;
    return { type: tpl.type, props: props as PuckComponentData["props"] };
  };

  // Page-only sections anchor after the previous template-matched
  // section (or before the first one), preserving local structure.
  const extrasAfter = new Map<string, PuckComponentData[]>();
  const leading: PuckComponentData[] = [];
  let anchor = "";
  for (const own of page.content) {
    const key = sectionKeyOf(own);
    if (templateKeys.has(key)) { anchor = key; continue; }
    if (!anchor) leading.push(own);
    else extrasAfter.set(anchor, [...(extrasAfter.get(anchor) ?? []), own]);
  }
  // Scaffold placeholder sections (a heading that just names the
  // section, with no copy yet) stay out of the render until someone
  // writes into them; a template section with real copy is a shared
  // section and appears on every bound page.
  const isPlaceholder = (tpl: PuckComponentData): boolean => {
    const norm = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const empty = (v: unknown) => v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
    return norm(tpl.props.heading) === norm(sectionKeyOf(tpl))
      && empty(tpl.props.text) && empty(tpl.props.subheading)
      && empty(tpl.props.items) && empty(tpl.props.image)
      && empty(tpl.props.sourcePrefix) && empty(tpl.props.ctaLabel);
  };
  const content: PuckComponentData[] = [...leading];
  for (const tpl of template.content) {
    const key = sectionKeyOf(tpl);
    const own = pageByKey.get(key);
    if (own) content.push(mergeMatched(own, tpl));
    else if (!isPlaceholder(tpl)) content.push(templateOnly(tpl));
    content.push(...(extrasAfter.get(key) ?? []));
  }
  return {
    root: { props: { ...(template.root?.props ?? {}), ...(page.root?.props ?? {}) } },
    content,
    zones: page.zones ?? template.zones ?? {},
  };
}
