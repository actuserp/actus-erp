// Dynamic tags / tokens for the website builder V2.
//
// Token syntax, resolved at render time inside any block's text or
// setting:
//   {{post.title}}            title column of the item
//   {{post.slug}}             URL slug of the item
//   {{post.date}}             first date column (e.g. Posted)
//   {{post.status}}           first status column (e.g. Open)
//   {{post.<label-slug>}}     any base column, by slugified label
//                             ({{post.department}}, {{post.location}})
//   {{field.<colId>}}         a field-group / custom column, by colId
//                             ({{field.salary}}, {{field.closing_date}})
//   {{field.<label-slug>}}    same field, by slugified label
//   {{author.name}}           record author (record_meta created_by)
//   {{related.<colId>.name}}  title of the related record
//   {{related.<colId>.url}}   public URL of the related record, when its
//                             database is itself a post type, else ""
//   {{listing.count}}         number of items in an archive / listing
//
// Unknown tokens are left as-is (never silently blanked), so a typo in a
// template shows up in preview instead of vanishing. Values are escaped
// by the HTML renderer, not here: resolveTokens returns plain text.

import type { FieldGroup, PostItem, TokenContext, TokenDef } from "./types";

export function slugifyLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map((x) => formatValue(x)).filter(Boolean).join(", ");
  if (typeof v === "object") return "";
  return String(v);
}

export function extractTokens(text: string): string[] {
  const out: string[] = [];
  const re = /\{\{([^{}]+)\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(m[1].trim());
  return out;
}

export function resolveToken(token: string, ctx: TokenContext): string | null {
  const t = token.trim();
  const post = ctx.post;
  if (t === "listing.count") return ctx.listingCount === undefined ? null : String(ctx.listingCount);
  if (t === "author.name") return post?.author ?? null;
  if (t.startsWith("related.")) {
    const rest = t.slice("related.".length);
    const dot = rest.lastIndexOf(".");
    if (dot < 0) return null;
    const colId = rest.slice(0, dot);
    const prop = rest.slice(dot + 1);
    const rel = ctx.related?.[colId];
    if (!rel) return null;
    if (prop === "name") return rel.name;
    if (prop === "url") return rel.url ?? "";
    return null;
  }
  if (!post) return null;
  if (t.startsWith("post.")) {
    const key = t.slice("post.".length);
    if (key === "title") return post.title;
    if (key === "slug") return post.slug;
    if (key === "url") return post.url;
    if (key === "date") return post.date ?? "";
    if (key === "status") return post.status ?? "";
    if (key === "author") return post.author ?? "";
    const v = post.fields[key];
    return v === undefined ? null : formatValue(v);
  }
  if (t.startsWith("field.")) {
    const key = t.slice("field.".length);
    const v = post.fields[key];
    if (v === undefined) return null;
    // A relation marker on its own renders as the related name when the
    // caller resolved it; otherwise fall back to the raw marker text.
    if (typeof v === "string" && (v.startsWith("@co:") || v.startsWith("@ct:") || v.startsWith("@dl:") || v.startsWith("@sb:"))) {
      const rel = ctx.related?.[key];
      return rel ? rel.name : v;
    }
    return formatValue(v);
  }
  return null;
}

// Replace every {{token}} in text. Unknown tokens stay verbatim.
export function resolveTokens(text: string, ctx: TokenContext): string {
  if (!text || !text.includes("{{")) return text;
  return text.replace(/\{\{([^{}]+)\}\}/g, (whole, inner: string) => {
    const v = resolveToken(inner, ctx);
    return v === null ? whole : v;
  });
}

// Token list for the picker UI: static post/author/listing tokens plus
// one {{field.*}} and one {{related.*}} pair per field-group field.
export function listTokensForPostType(fieldGroups: FieldGroup[]): TokenDef[] {
  const tokens: TokenDef[] = [
    { token: "{{post.title}}", label: "Post title", group: "Post", example: "Service Technician" },
    { token: "{{post.slug}}", label: "Post slug", group: "Post", example: "service-technician" },
    { token: "{{post.date}}", label: "Post date", group: "Post", example: "2026-11-24" },
    { token: "{{post.status}}", label: "Post status", group: "Post", example: "Open" },
    { token: "{{author.name}}", label: "Author name", group: "Author", example: "Ron Burgundy" },
    { token: "{{listing.count}}", label: "Listing count", group: "Listing", example: "3" },
  ];
  for (const g of fieldGroups) {
    for (const f of g.fields) {
      tokens.push({
        token: `{{field.${f.colId}}}`,
        label: `${f.label} (${g.name})`,
        group: "Field",
        example: f.type === "number" ? "85000" : f.type,
      });
      if (f.type === "relation") {
        tokens.push({
          token: `{{related.${f.colId}.name}}`,
          label: `${f.label} name`,
          group: "Related",
          example: "Veronica Corningstone",
        });
        tokens.push({
          token: `{{related.${f.colId}.url}}`,
          label: `${f.label} URL`,
          group: "Related",
          example: "/site/wc-pt-jobs/...",
        });
      }
    }
  }
  return tokens;
}

// ---- from g ----
// Website builder: design tokens, custom CSS, and header/footer/menus
// (features 34, 35, 38, 44). Tokens live in website:seo-settings under
// "Design tokens" (JSON); global CSS under "Global CSS"; per-page CSS in
// custom_values on website:pages under col id "customCss". Header/footer
// templates and the mega menu live in website:seo-settings as JSON.

import type { DesignTokens } from "./types";
import { DEFAULT_TOKENS } from "./types";
import { getDb } from "@/lib/db";
import { DB, getSetting, setSetting } from "./store";
import { ACTUS_FOOTER } from "./actus-footer";

// ---- Tokens (feature 44) -------------------------------------------------

export async function getTokens(): Promise<DesignTokens> {
  const raw = await getSetting("Design tokens");
  if (!raw) return DEFAULT_TOKENS;
  try {
    const parsed = JSON.parse(raw) as Partial<DesignTokens>;
    return {
      colors: { ...DEFAULT_TOKENS.colors, ...(parsed.colors ?? {}) },
      fonts: { ...DEFAULT_TOKENS.fonts, ...(parsed.fonts ?? {}) },
      spacing: { ...DEFAULT_TOKENS.spacing, ...(parsed.spacing ?? {}) },
      buttons: { ...DEFAULT_TOKENS.buttons, ...(parsed.buttons ?? {}) },
    };
  } catch {
    return DEFAULT_TOKENS;
  }
}

export async function setTokens(tokens: DesignTokens): Promise<void> {
  await setSetting("Design tokens", JSON.stringify(tokens));
}

export function tokensToCss(tokens: DesignTokens): string {
  return [
    ":root{",
    `--color-primary:${tokens.colors.primary};`,
    `--color-secondary:${tokens.colors.secondary};`,
    `--color-background:${tokens.colors.background};`,
    `--color-text:${tokens.colors.text};`,
    `--font-heading:${tokens.fonts.heading};`,
    `--font-body:${tokens.fonts.body};`,
    `--section-spacing:${tokens.spacing.section};`,
    `--button-radius:${tokens.buttons.radius};`,
    "}",
    "body{background:var(--color-background);color:var(--color-text);font-family:var(--font-body);}",
    "h1,h2,h3{font-family:var(--font-heading);}",
    ".ws-btn{background:var(--color-primary);border-radius:var(--button-radius);color:#fff;padding:0.6rem 1.2rem;display:inline-block;text-decoration:none;}",
    ".ws-section{padding:var(--section-spacing) 1rem;}",
  ].join("\n");
}

// ---- Custom CSS (feature 38) ---------------------------------------------
// Sanitizer: strips anything that can escape the page (script/style
// closing tags, @import of remote URLs, javascript: URLs, expression(),
// and HTML tags). CSS declarations are kept; the result is injected
// inside a <style> tag, never as raw HTML.

const FORBIDDEN_CSS = [
  /<\/?script/i,
  /<\/?style/i,
  /@import/i,
  /javascript\s*:/i,
  /expression\s*\(/i,
  /url\s*\(\s*["']?\s*https?:/i,
  /<\/[^>]+>/,
];

export function sanitizeCss(css: string): { css: string; removed: string[] } {
  const removed: string[] = [];
  let out = css;
  for (const pattern of FORBIDDEN_CSS) {
    if (pattern.test(out)) {
      removed.push(pattern.source);
      out = out.replace(new RegExp(pattern.source, "gi"), "");
    }
  }
  // Drop any leftover angle brackets: CSS has no legitimate use for them.
  if (/[<>]/.test(out)) {
    removed.push("angle-brackets");
    out = out.replace(/[<>]/g, "");
  }
  return { css: out.trim(), removed };
}

export async function getGlobalCss(): Promise<string> {
  return await getSetting("Global CSS");
}

export async function setGlobalCss(css: string): Promise<{ css: string; removed: string[] }> {
  const clean = sanitizeCss(css);
  await setSetting("Global CSS", clean.css);
  return clean;
}

export async function getPageCss(pageId: string): Promise<string> {
  const db = getDb();
  const row = await db
    .prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = 'customCss' AND row_id = ?")
    .get(DB.pages, pageId) as { value: string } | undefined;
  return row ? row.value : "";
}

export async function setPageCss(pageId: string, css: string): Promise<{ css: string; removed: string[] }> {
  const clean = sanitizeCss(css);
  const db = getDb();
  await db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, 'customCss', ?, ?) " +
      "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
  ).run(DB.pages, pageId, clean.css);
  return clean;
}

// ---- Header / footer templates (feature 34) and mega menu (feature 35) ---

export type HeaderTemplate = { logoText: string; logoImage?: string; menuId: string; sticky: boolean; announcement: boolean; ctaLabel?: string; ctaHref?: string; phone?: string };
export type FooterTemplate = { columns: { title: string; links: ({ label: string; href: string } | string)[] }[]; copyright: string; socialLinks?: { label: string; href: string }[]; newsletter?: boolean; contact?: string; aiLink?: boolean; text?: string };
export type MenuItem = { label: string; href?: string; children?: { label: string; href: string }[] };
export type MegaMenu = { id: string; items: MenuItem[] };

function parseJson<T>(raw: string, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function getHeaderTemplate(): Promise<HeaderTemplate> {
  return parseJson(await getSetting("Header template"), {
    logoText: "My Business",
    menuId: "main",
    sticky: true,
    announcement: true,
  });
}

export async function setHeaderTemplate(t: HeaderTemplate): Promise<void> {
  await setSetting("Header template", JSON.stringify(t));
}

export async function getFooterTemplate(): Promise<FooterTemplate> {
  const stored = parseJson<FooterTemplate | null>(await getSetting("Footer template"), null);
  // Replace the old sample footer; a customized footer is kept as saved.
  if (!stored || stored.copyright === "© 2026 My Business") return ACTUS_FOOTER;
  return stored;
}

export async function setFooterTemplate(t: FooterTemplate): Promise<void> {
  await setSetting("Footer template", JSON.stringify(t));
}

export async function getMegaMenu(): Promise<MegaMenu> {
  return parseJson(await getSetting("Mega menu"), { id: "main", items: [] });
}

export async function setMegaMenu(m: MegaMenu): Promise<void> {
  await setSetting("Mega menu", JSON.stringify(m));
}

// ---- Sticky header / announcement bar / cookie banner (features 36, 37) --

export async function getAnnouncement(): Promise<string> {
  return await getSetting("Announcement bar");
}

export async function setAnnouncement(text: string): Promise<void> {
  await setSetting("Announcement bar", text);
}

export async function getCookieBannerText(): Promise<string> {
  return await getSetting("Cookie banner text");
}

export async function setCookieBannerText(text: string): Promise<void> {
  await setSetting("Cookie banner text", text);
}

// Chatwoot URL (feature 56): empty means no live chat server configured;
// the widget slot renders nothing rather than a broken embed.
export async function getChatwootUrl(): Promise<string> {
  return await getSetting("Chatwoot URL");
}

export async function setChatwootUrl(url: string): Promise<void> {
  await setSetting("Chatwoot URL", url.trim());
}
