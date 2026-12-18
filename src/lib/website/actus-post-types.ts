// Seeded Actus post types (Dec 15, 2026): Pages, Features, Industries,
// Blog posts, Use cases, Docs. Each has a single and archive template and
// named section field groups in page order, plus an SEO group. Doctor and
// the seed insert these rows when missing; user edits are never overwritten.

export type ActusPostTypeDef = {
  id: string;
  label: string;
  singular: string;
  slugPattern: string;
  archiveSlug: string;
  schema: string;
  sections: string[];
  // Default for the Website sidebar item when the row is first
  // inserted. An explicit user choice on the row always wins and
  // repair never rewrites an existing row.
  showInSidebar: boolean;
};

export const ACTUS_POST_TYPES: ActusPostTypeDef[] = [
  { id: "wc-pt-pages", label: "Pages", singular: "Page", slugPattern: "/:slug", archiveSlug: "/directory", schema: "WebPage",
    showInSidebar: false, sections: ["Hero", "Body", "FAQ", "Call to action"] },
  { id: "wc-pt-features", label: "Features", singular: "Feature", slugPattern: "/features/:slug", archiveSlug: "/features", schema: "WebPage",
    showInSidebar: true, sections: ["Hero", "Problem", "How Actus handles it", "Customization", "Widgets or examples", "FAQ", "Related industries", "Call to action"] },
  { id: "wc-pt-industries", label: "Industries", singular: "Industry", slugPattern: "/industries/:slug", archiveSlug: "/industries", schema: "WebPage",
    showInSidebar: true, sections: ["Hero with industry image", "Daily problems", "Jobs and scheduling flow", "Custom fields and tabs for this trade", "Custom reporting", "FAQ", "Related features", "Call to action"] },
  { id: "wc-pt-blog", label: "Blog posts", singular: "Blog post", slugPattern: "/blog/:slug", archiveSlug: "/blog", schema: "Article",
    showInSidebar: false, sections: ["Answer first intro", "Body", "Examples", "FAQ", "Author box", "Related posts"] },
  { id: "wc-pt-use-cases", label: "Use cases", singular: "Use case", slugPattern: "/use-cases/:slug", archiveSlug: "/use-cases", schema: "WebPage",
    showInSidebar: true, sections: ["Situation", "Constraint", "Steps", "Result", "FAQ"] },
  { id: "wc-pt-docs", label: "Docs", singular: "Doc", slugPattern: "/docs/:slug", archiveSlug: "/docs", schema: "TechArticle",
    showInSidebar: true, sections: ["Task", "Steps", "Screenshots", "Next steps"] },
];

export const SEO_SECTION_FIELDS = [
  { colId: "focus_keyphrase", type: "text", label: "Focus keyphrase" },
  { colId: "seo_title", type: "text", label: "SEO title" },
  { colId: "meta_description", type: "text", label: "Meta description" },
  { colId: "canonical", type: "text", label: "Canonical URL" },
  { colId: "robots", type: "select", label: "Robots", options: ["index,follow", "noindex,follow", "noindex,nofollow"] },
  { colId: "schema_type", type: "text", label: "Schema type" },
  { colId: "social_image", type: "image", label: "Social image" },
];

export function sectionFields(section: string) {
  const key = section.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (section === "FAQ") return [{ colId: `${key}_items`, type: "repeater", label: "Questions and answers", itemType: "text" }];
  if (section.includes("image") || section === "Screenshots")
    return [
      { colId: `${key}_heading`, type: "text", label: "Heading", required: true },
      { colId: `${key}_image`, type: "image", label: "Image" },
      { colId: `${key}_text`, type: "text", label: "Text" },
    ];
  if (section.startsWith("Related"))
    return [{ colId: `${key}_links`, type: "repeater", label: "Related links", itemType: "text" }];
  return [
    { colId: `${key}_heading`, type: "text", label: "Heading", required: true },
    { colId: `${key}_text`, type: "text", label: "Text" },
  ];
}

const sectionKey = (section: string) =>
  section.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Block type for a named single section, by post type (W3). */
function singleSectionBlock(def: ActusPostTypeDef, section: string, i: number) {
  const key = sectionKey(section);
  const base = { id: `Section-${i + 1}`, sectionKey: key, heading: section, text: "", items: [] as unknown[] };
  if (section === "FAQ") return { type: "Faq", props: base };
  if (section.startsWith("Related")) {
    const prefix = def.id === "wc-pt-blog" ? "blog" : def.archiveSlug.replace(/^\//, "");
    return { type: "RelatedPages", props: { ...base, sourcePrefix: prefix, ...(def.id === "wc-pt-blog" ? { sort: "date-desc" } : {}) } };
  }
  if (section === "Author box")
    return { type: "AuthorBox", props: { id: base.id, sectionKey: key, name: "Actus ERP team", role: "Operations guides", bio: "Process mapping, constraint finding, and practical systems for small and mid-size businesses." } };
  if (section === "Steps" || section === "Widgets or examples")
    return { type: "Features", props: base };
  if (section === "Task")
    return { type: "TableOfContents", props: { ...base, items: [] } };
  if (section === "Next steps")
    return { type: "RelatedPages", props: { ...base, sourcePrefix: "docs" } };
  if (section.includes("image") || section === "Screenshots")
    return { type: "Image", props: { id: base.id, sectionKey: key, heading: section, image: "", alt: "" } };
  if (section === "Call to action")
    return { type: "Button", props: { id: base.id, sectionKey: key, label: "Join the waitlist", href: "/waitlist" } };
  return { type: "Text", props: base };
}

export function templateBody(def: ActusPostTypeDef, kind: "single" | "archive"): string {
  const prefix = def.archiveSlug.replace(/^\//, "");
  const content =
    kind === "archive"
      ? [
          { type: "Hero", props: { id: "Hero-archive", sectionKey: "hero", heading: def.label, subheading: `Browse ${def.label.toLowerCase()}.`, ctaLabel: "Join the waitlist", ctaHref: "/waitlist", align: "left", background: "dark" } },
          { type: "DirectorySearch", props: { id: "DirectorySearch-archive", sectionKey: "directory", heading: `Find a ${def.singular.toLowerCase()}`, items: [],
            sourcePrefix: def.id === "wc-pt-pages" ? "" : prefix,
            ...(def.id === "wc-pt-pages" ? { topLevelOnly: true } : {}),
            ...(def.id === "wc-pt-blog" ? { sort: "date-desc" } : {}),
            emptyText: `No ${def.label.toLowerCase()} published yet. Check back soon, or join the waitlist.` } },
          { type: "RelatedPages", props: { id: "RelatedPages-archive", sectionKey: "related", heading: def.label, items: [],
            sourcePrefix: def.id === "wc-pt-pages" ? "" : prefix,
            ...(def.id === "wc-pt-pages" ? { topLevelOnly: true } : {}),
            ...(def.id === "wc-pt-blog" ? { sort: "date-desc" } : {}) } },
        ]
      : def.sections.map((section, i) => singleSectionBlock(def, section, i));
  return JSON.stringify({ root: { props: { title: `${def.label} ${kind}` } }, content, zones: {} });
}
