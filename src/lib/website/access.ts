// Website ownership and authorization (audit Batch 2, Dec 15, 2026).
//
// One place decides who may read or write website content and which
// site a public request belongs to, so REST, MCP, the editor routes,
// staging, public rendering, search, and the sitemap cannot drift:
//
//   F01  Draft reads need an authorized editor (signed-in profile
//        assigned to the business, or an MCP grant for that business).
//        Anonymous, revoked, and wrong-business callers get 401/403
//        with no content markers.
//   F04  Every edit authorizes the target row's site and business
//        before writing, and patches only the named cells.
//   F13  A public request resolves its site by stable site ID or by
//        host (the site Domain cell), never by first row or by name
//        alone when names collide across businesses. One public
//        predicate (isPublicContent) decides visibility everywhere.
//   F38  Keyed reads and metadata reads live in store.ts; design is
//        stored once per site (site-design rows), not copied into
//        every page body.
//
// Ownership cells: website:pages/posts carry Site (site name or stable
// site ID) and Entity (owning business tag, blank reads as Entity 1).
// website:sites carries Site, Entity, Domain, Status.

import { createHash } from "node:crypto";
import { getSessionUser } from "../auth";
import type { ActusDb } from "../db";
import {
  parseBearerToken,
  validateMcpToken,
  WebsiteHttpError,
  type McpTokenAuth,
  type WebsiteScope,
} from "../website";
import { listSeedRows, getSeedRow, type SeedRow } from "./store";

export const EDITOR_ROLES = ["Admin", "Manager", "Staff"] as const;
export const PUBLISH_ROLES = ["Admin", "Manager"] as const;

export type WebsiteEditor = {
  via: "session" | "token";
  /** Business this request acts on. */
  entity: string;
  /** Every business the caller may open. */
  entities: string[];
  role: string;
  name: string;
  canPublish: boolean;
  auth?: McpTokenAuth;
};

export type SiteRecord = {
  id: string;
  name: string;
  entity: string;
  domain: string;
  status: string;
};

/** Blank Entity cells read as the default business, everywhere. */
export function entityTag(value: unknown): string {
  return String(value ?? "").trim() || "Entity 1";
}

export function rowEntity(row: { get: (label: string) => string }): string {
  return entityTag(row.get("Entity"));
}

/**
 * Authorize an editor request. A Bearer MCP grant is checked first and
 * fails closed when present but unknown or revoked. Otherwise the
 * signed-in profile must hold an editor role and be assigned to the
 * requested business (a requested business the caller cannot open is
 * a 403, never a silent fallback). No identity at all is a 401.
 */
export async function requireWebsiteEditor(
  db: ActusDb,
  request: Request,
  opts: { scope?: WebsiteScope | "any"; publish?: boolean; entity?: string | null } = {}
): Promise<WebsiteEditor> {
  const raw = parseBearerToken(request);
  if (raw) {
    const auth = await validateMcpToken(db, raw);
    if (!auth) {
      throw new WebsiteHttpError(401, "Unknown MCP token. Create one in Settings, MCP tokens, and try again.");
    }
    if (opts.scope && opts.scope !== "any" && !auth.scopes.includes(opts.scope)) {
      throw new WebsiteHttpError(403, "Token \"" + auth.name + "\" does not have the \"" + opts.scope + "\" scope.");
    }
    if (opts.publish && !auth.canPublish) {
      throw new WebsiteHttpError(403, "Token \"" + auth.name + "\" is draft-only; publishing needs a token with publish permission.");
    }
    const entity = entityTag(auth.entity);
    const wanted = typeof opts.entity === "string" ? opts.entity.trim() : "";
    if (wanted && wanted !== entity) {
      throw new WebsiteHttpError(403, "You do not have access to that business.");
    }
    return { via: "token", entity, entities: [entity], role: "Token", name: auth.name, canPublish: auth.canPublish, auth };
  }
  const session = await getSessionUser(request);
  if (!session) {
    throw new WebsiteHttpError(401, "Not signed in. Website drafts need a signed-in editor or an MCP token.");
  }
  if (!(EDITOR_ROLES as readonly string[]).includes(session.role)) {
    throw new WebsiteHttpError(403, "Your role cannot edit website content.");
  }
  if (opts.publish && !(PUBLISH_ROLES as readonly string[]).includes(session.role)) {
    throw new WebsiteHttpError(403, "Publishing needs an Admin or Manager.");
  }
  const wanted = typeof opts.entity === "string" ? opts.entity.trim() : "";
  if (wanted && !session.entities.includes(wanted)) {
    throw new WebsiteHttpError(403, "You do not have access to that business.");
  }
  const entity = wanted || session.defaultEntity;
  if (!session.entities.includes(entity)) {
    throw new WebsiteHttpError(403, "You do not have access to that business.");
  }
  return {
    via: "session",
    entity,
    entities: session.entities,
    role: session.role,
    name: session.name,
    canPublish: (PUBLISH_ROLES as readonly string[]).includes(session.role),
  };
}

/** Refuse when the editor cannot open the row's owning business. */
export function assertEditorEntity(editor: WebsiteEditor, entity: unknown): void {
  if (!editor.entities.includes(entityTag(entity))) {
    throw new WebsiteHttpError(403, "You do not have access to that business.");
  }
}

export async function loadSites(db: ActusDb): Promise<SiteRecord[]> {
  const table = await listSeedRows(db, "website:sites");
  return table.rows.map((r) => ({
    id: r.id,
    name: r.get("Site"),
    entity: entityTag(r.get("Entity")),
    domain: r.get("Domain"),
    status: r.get("Status"),
  }));
}

function bareHost(value: string): string {
  return value.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].split(":")[0].replace(/^www\./, "");
}

/**
 * Resolve a site by stable ID first, then by host against the Domain
 * cell, then by name only when the business disambiguates it. A name
 * shared by two businesses resolves to null without a business, so
 * duplicate names can never leak across owners. For a public request
 * with no host match, a single Published site is the local default;
 * several Published sites with no host match resolve to null rather
 * than guessing the first row.
 */
export function resolveSite(
  sites: SiteRecord[],
  ref: { siteId?: string | null; host?: string | null; siteName?: string | null; entity?: string | null; publicOnly?: boolean }
): SiteRecord | null {
  const pool = ref.publicOnly ? sites.filter((s) => s.status === "Published") : sites;
  const byId = ref.siteId ? pool.find((s) => s.id === ref.siteId) : undefined;
  if (byId) return byId;
  if (ref.siteId) return null;
  const host = ref.host ? bareHost(ref.host) : "";
  if (host) {
    const byHost = pool.find((s) => s.domain && bareHost(s.domain) === host);
    if (byHost) return byHost;
  }
  const name = typeof ref.siteName === "string" ? ref.siteName.trim() : "";
  if (name) {
    const named = pool.filter((s) => s.name === name);
    if (ref.entity) return named.find((s) => s.entity === entityTag(ref.entity)) ?? null;
    return named.length === 1 ? named[0] : null;
  }
  if (ref.entity) {
    const mine = pool.filter((s) => s.entity === entityTag(ref.entity));
    return mine.length === 1 ? mine[0] : null;
  }
  if (ref.publicOnly) return pool.length === 1 ? pool[0] : null;
  return null;
}

/** The site a public request belongs to: host match, else the one Published site. */
export async function publicSiteForRequest(db: ActusDb, request: Request): Promise<SiteRecord | null> {
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
  return resolveSite(await loadSites(db), { host, publicOnly: true });
}

/**
 * Whether a page/post row belongs to a site. The Site cell may hold
 * the stable site ID or the site name; a name only counts together
 * with the owning business, so two sites with the same name in
 * different businesses stay isolated. A blank Site cell is a legacy
 * row owned by its business alone.
 */
export function rowBelongsToSite(
  row: { site?: string; entity?: string },
  site: SiteRecord
): boolean {
  const cell = String(row.site ?? "").trim();
  const entity = entityTag(row.entity);
  if (cell === site.id) return entity === site.entity;
  if (cell === site.name) return entity === site.entity;
  if (!cell) return entity === site.entity;
  return false;
}

/** Authorize one site for an editor; unknown or foreign sites refuse. */
export async function authorizeSite(
  db: ActusDb,
  editor: WebsiteEditor,
  ref: { siteId?: string | null; siteName?: string | null }
): Promise<SiteRecord> {
  const sites = await loadSites(db);
  const site =
    resolveSite(sites, { siteId: ref.siteId }) ??
    resolveSite(sites, { siteName: ref.siteName, entity: editor.entity });
  if (!site) throw new WebsiteHttpError(404, "no such site.");
  assertEditorEntity(editor, site.entity);
  return site;
}

/**
 * Load one row by key and authorize its owning business (and its site,
 * when the row names one). Foreign rows refuse with 403 and no row
 * data; missing rows are 404.
 */
export async function authorizeRow(
  db: ActusDb,
  editor: WebsiteEditor,
  dbKey: string,
  id: string
): Promise<SeedRow> {
  const row = await getSeedRow(db, dbKey, id);
  if (!row) throw new WebsiteHttpError(404, "not found");
  assertEditorEntity(editor, rowEntity(row));
  const siteCell = row.get("Site").trim();
  if (siteCell) {
    const sites = await loadSites(db);
    const site = resolveSite(sites, { siteId: siteCell }) ?? resolveSite(sites, { siteName: siteCell, entity: rowEntity(row) });
    if (site) assertEditorEntity(editor, site.entity);
  }
  return row;
}

/**
 * The one public-visibility predicate (F13): Published or Scheduled
 * inside its publish window. Draft, Trashed, and every other status
 * are private. Rendering, layout, search, archives, and the sitemap
 * all call this, so a draft can never appear in one surface only.
 */
export function isPublicContent(
  item: { status: string; publishAt?: string; unpublishAt?: string },
  now = new Date()
): boolean {
  if (item.status !== "Published" && item.status !== "Scheduled") return false;
  const publishAt = item.publishAt ?? "";
  const unpublishAt = item.unpublishAt ?? "";
  if (publishAt) {
    const from = new Date(publishAt + (publishAt.length === 10 ? "T00:00:00" : ""));
    if (!Number.isNaN(from.getTime()) && now < from) return false;
  }
  if (unpublishAt) {
    const to = new Date(unpublishAt + (unpublishAt.length === 10 ? "T23:59:59" : ""));
    if (!Number.isNaN(to.getTime()) && now >= to) return false;
  }
  return true;
}

/** Content revision for stale-save detection: hash of the stored body. */
export function revisionOf(body: string): string {
  return createHash("sha256").update(body ?? "", "utf8").digest("hex").slice(0, 16);
}

export function assertFreshRevision(body: string, expected: string | undefined | null): void {
  if (expected && expected !== revisionOf(body)) {
    throw new WebsiteHttpError(409, "This page changed since you opened it. Reload and try again.");
  }
}

// ---- Site design, stored once per site (F04/F38) ---------------------
// One row per site in website:seo-settings, keyed by stable site ID,
// tagged with the owning business. Header/footer saves write this row
// only; page bodies are never rewritten for a design change.

export const SITE_DESIGN_PREFIX = "site-design:";

export async function loadSiteDesign(db: ActusDb, site: SiteRecord): Promise<Record<string, unknown> | null> {
  const row = await getSeedRow(db, "website:seo-settings", SITE_DESIGN_PREFIX + site.id);
  if (!row) return null;
  if (entityTag(row.get("Entity")) !== site.entity) return null;
  try {
    const parsed = JSON.parse(row.get("Value")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function saveSiteDesign(
  db: ActusDb,
  site: SiteRecord,
  design: Record<string, unknown>
): Promise<void> {
  const { insertSeedRow, patchSeedCells } = await import("./store");
  const id = SITE_DESIGN_PREFIX + site.id;
  const existing = await getSeedRow(db, "website:seo-settings", id);
  const value = JSON.stringify(design);
  if (existing) {
    await patchSeedCells(db, "website:seo-settings", id, {
      Setting: id,
      Value: value,
      Notes: "Site design for " + site.name,
      Entity: site.entity,
    });
  } else {
    const table = await listSeedRows(db, "website:seo-settings");
    const cells: unknown[] = [id];
    for (const col of table.cols) {
      cells.push(
        col === "Setting" ? id
        : col === "Value" ? value
        : col === "Notes" ? "Site design for " + site.name
        : col === "Entity" ? site.entity
        : ""
      );
    }
    await insertSeedRow(db, "website:seo-settings", cells);
  }
}
