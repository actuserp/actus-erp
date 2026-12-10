// Website builder (builder F, feature 13): sanitized custom HTML.
// No new dependency: a small allowlist sanitizer. It drops script, iframe,
// object, embed, form, style, link, meta and base tags entirely, strips
// every on* event-handler attribute and javascript:/data:text/html hrefs,
// and keeps only the allowlisted tags and attributes below. Anything not
// on the list is unwrapped (its children survive) or dropped with its
// content for the dangerous tags.

const ALLOWED_TAGS: Record<string, string[]> = {
  p: [], h1: [], h2: [], h3: [], h4: [], h5: [], h6: [],
  a: ["href", "title"],
  strong: [], b: [], em: [], i: [], u: [], s: [], small: [], mark: [],
  ul: [], ol: [], li: [], blockquote: [], br: [], hr: [],
  img: ["src", "alt", "title", "width", "height", "loading"],
  div: ["class"], span: ["class"],
  table: [], thead: [], tbody: [], tr: [], th: [], td: [],
  pre: [], code: [],
};

const DROP_WITH_CONTENT = new Set([
  "script", "iframe", "object", "embed", "form", "style", "link", "meta",
  "base", "title", "noscript", "template", "svg", "math", "video", "audio",
  "input", "button", "select", "textarea",
]);

function cleanAttrValue(name: string, value: string): string | null {
  const v = value.trim();
  if (name === "href" || name === "src") {
    if (/^\s*(javascript|data\s*:\s*text\/html|vbscript)\s*:/i.test(v)) return null;
    if (name === "src" && !/^(https?:|\/|data:image\/)/i.test(v)) return null;
    if (name === "href" && !/^(https?:|mailto:|tel:|#|\/)/i.test(v)) return null;
  }
  if (name === "class") return v.replace(/[^a-zA-Z0-9 _-]/g, "").slice(0, 120);
  return v.replace(/"/g, "&quot;");
}

export function sanitizeHtml(input: string): string {
  if (!input) return "";
  let html = String(input);
  // Drop dangerous tags together with everything inside them.
  for (const tag of DROP_WITH_CONTENT) {
    const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, "gi");
    html = html.replace(re, "");
    html = html.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi"), "");
  }
  // Rewrite the tags that survive: keep allowlisted attributes only.
  return html.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (whole, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    const closing = whole.startsWith("</");
    if (!(tag in ALLOWED_TAGS)) return "";
    if (closing) return `</${tag}>`;
    const allowed = ALLOWED_TAGS[tag];
    const out: string[] = [];
    const attrRe = /([a-zA-Z_:][a-zA-Z0-9_:\-.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(rawAttrs))) {
      const name = m[1].toLowerCase();
      if (name.startsWith("on")) continue;
      if (!allowed.includes(name)) continue;
      const cleaned = cleanAttrValue(name, m[2] ?? m[3] ?? m[4] ?? "");
      if (cleaned !== null) out.push(`${name}="${cleaned}"`);
    }
    const selfClose = tag === "br" || tag === "hr" || tag === "img";
    return `<${tag}${out.length ? " " + out.join(" ") : ""}${selfClose ? " /" : ""}>`;
  });
}
