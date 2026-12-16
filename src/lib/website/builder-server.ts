// Website builder server side (Dec 14, 2026): live block data,
// approval queue, AI drafts, and constraint website actions.
// Drafts are created unpublished. Approval creates a draft page and,
// for constraint actions, a tracked experiment. Publishing stays a
// separate owner action in the editor.

import crypto from "node:crypto";
import type { ActusDb } from "@/lib/db";
import { createExperiment } from "@/lib/constraints";
import { applyTemplateBinding, stringifyPuckBody, templateBindingOf, validatePuckData, type PuckData } from "./puck-data";
import {
  actusStarterPage,
  buildAiDraftPage,
  conversionProposals,
  databasePreset,
  proposeWebsiteAction,
  websiteActionsForVerdict,
  type DatabaseRecord,
  type WebsiteActionKind,
  type WebsiteBrandContext,
} from "./builder";
import { getSeedRow, listSeedRows, listSeedRowMetadata } from "./store";
import { DATABASE_PRESETS, mapDatabaseRecords } from "./builder";
import { entityTag, isPublicContent, rowBelongsToSite, type SiteRecord } from "./access";
import { ACTUS_ALL_PAGES, ACTUS_SITE_PAGES, actusSitePageData } from "./actus-site";
import { belongsToActusSite, classifySlug, convertPageData, planSeoUpserts, projectDirectory, templateIdFor, type SeoExisting } from "./site-conversion";

export const WEBSITE_BUILDER_DDL = [
  `CREATE TABLE IF NOT EXISTS website_proposals (
    id TEXT PRIMARY KEY,
    entity TEXT NOT NULL DEFAULT 'Entity 1',
    kind TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    page_id TEXT NOT NULL DEFAULT '',
    experiment_id TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT '',
    decided_by TEXT NOT NULL DEFAULT '',
    decided_at TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS website_proposals_entity_idx ON website_proposals (entity, status, created_at)`,
];

export async function ensureWebsiteBuilderTables(db: ActusDb): Promise<void> {
  for (const ddl of WEBSITE_BUILDER_DDL) await db.exec(ddl);
}

export type WebsiteProposal = {
  id: string;
  entity: string;
  kind: string;
  title: string;
  detail: string;
  status: string;
  pageId: string;
  experimentId: string;
  payload: Record<string, unknown>;
  createdBy: string;
  createdAt: string;
};

function rowToProposal(r: Record<string, unknown>): WebsiteProposal {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(String(r.payload_json ?? "{}")) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return {
    id: String(r.id),
    entity: String(r.entity ?? ""),
    kind: String(r.kind ?? ""),
    title: String(r.title ?? ""),
    detail: String(r.detail ?? ""),
    status: String(r.status ?? "pending"),
    pageId: String(r.page_id ?? ""),
    experimentId: String(r.experiment_id ?? ""),
    payload,
    createdBy: String(r.created_by ?? ""),
    createdAt: String(r.created_at ?? ""),
  };
}

export async function listWebsiteProposals(db: ActusDb, entity: string): Promise<WebsiteProposal[]> {
  await ensureWebsiteBuilderTables(db);
  const rows = (await db
    .prepare("SELECT * FROM website_proposals WHERE entity = ? ORDER BY created_at DESC")
    .all(entity)) as Record<string, unknown>[];
  return rows.map(rowToProposal);
}

export async function createWebsiteProposal(
  db: ActusDb,
  input: {
    entity: string;
    kind: string;
    title: string;
    detail: string;
    payload: Record<string, unknown>;
    createdBy: string;
  }
): Promise<WebsiteProposal> {
  await ensureWebsiteBuilderTables(db);
  const id = `wp-${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO website_proposals (id, entity, kind, title, detail, status, payload_json, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
    )
    .run(id, input.entity, input.kind, input.title, input.detail, JSON.stringify(input.payload), input.createdBy, now);
  return {
    id,
    entity: input.entity,
    kind: input.kind,
    title: input.title,
    detail: input.detail,
    status: "pending",
    pageId: "",
    experimentId: "",
    payload: input.payload,
    createdBy: input.createdBy,
    createdAt: now,
  };
}

// ---- Live block data -------------------------------------------------------
// F09: public database blocks serialize only declared public fields of
// published rows belonging to the site business. The server projects
// and filters before anything reaches the browser: internal columns,
// draft rows, rows with no visibility value, and foreign-business rows
// are never serialized. Jobs load only when a JobsList block exists.

const PUBLIC_BLOCK_DBS = new Set(DATABASE_PRESETS.map((preset) => preset.dbKey));
const INTERNAL_FIELD = /(password|secret|token|hash|routing|account|salary|payroll|private|internal|notes?)/i;

async function entityRows(
  db: ActusDb,
  dbKey: string,
  entity: string | null
): Promise<DatabaseRecord[]> {
  const table = await listSeedRows(db, dbKey);
  return table.rows
    .filter((row) => {
      if (!entity) return false;
      if (!table.cols.includes("Entity")) return false;
      return entityTag(row.get("Entity")) === entity;
    })
    .map((row) => {
      const record: DatabaseRecord = { id: row.id };
      for (const col of table.cols) record[col] = row.get(col);
      return record;
    });
}

export type WebsiteBlockDataResult = {
  jobs: { id: string; title: string; department: string; location: string; status: string; posted: string; description: string }[];
  records: Record<string, DatabaseRecord[]>;
  directory: Record<string, { title: string; text: string; href: string; image?: string; date?: string; author?: string }[]>;
};


/**
 * Resolve a bound page against its template by stable template ID.
 * Standalone legacy pages return unchanged. A missing or foreign
 * template leaves the page as stored rather than guessing.
 */
export async function resolveBoundTemplate(
  db: ActusDb,
  data: PuckData | null,
  entity?: string | null
): Promise<PuckData | null> {
  if (!data) return data;
  const binding = templateBindingOf(data);
  if (binding.mode !== "bound" || !binding.templateId) return data;
  const tpl = await getSeedRow(db, "website:templates", binding.templateId);
  if (!tpl) return data;
  if (entity && tpl.get("Entity") && entityTag(tpl.get("Entity")) !== entityTag(entity)) return data;
  let template: PuckData | null = null;
  try { template = validatePuckData(JSON.parse(tpl.get("Body"))); } catch { template = null; }
  if (!template) return data;
  return applyTemplateBinding(data, template);
}

export async function loadWebsiteBlockData(
  db: ActusDb,
  data: PuckData,
  entity: string | null,
  opts: { site?: SiteRecord | null; audience?: "public" | "editor"; pageSlug?: string } = {}
): Promise<WebsiteBlockDataResult> {
  const audience = opts.audience ?? "public";
  const hasJobsBlock = data.content.some((block) => block.type === "JobsList");
  const jobs = hasJobsBlock && entity
    ? (await entityRows(db, "hr:job-postings", entity).catch(() => []))
        .filter((r) => audience === "editor" || r.Status === "Open")
        .map((r) => ({
          id: r.id,
          title: r.Title ?? r.Job ?? "",
          department: r.Department ?? "",
          location: r.Location ?? "",
          status: r.Status ?? "",
          posted: r.Posted ?? r["Posted date"] ?? "",
          description: r.Description ?? "",
        }))
    : [];
  const records: Record<string, DatabaseRecord[]> = {};
  const directory: WebsiteBlockDataResult["directory"] = {};
  for (const block of data.content) {
    if (block.type === "DirectorySearch" || block.type === "RelatedPages") {
      // Dynamic projection (PR3): items come from real records of this
      // site/business every render. Baked items only supply card text
      // and images by href; they never decide membership, so a draft
      // child stays out of the public archive and a renamed or newly
      // published child appears without editing the archive.
      if (opts.site) {
        const baked = (Array.isArray(block.props.items) ? block.props.items : []) as { href?: string; text?: string; image?: string }[];
        const bakedByHref = new Map(baked.map((i) => [String(i.href ?? ""), i]));
        const relatedSlugs = baked.map((i) => String(i.href ?? "").replace(/^\/site\//, "").replace(/^\//, "")).filter(Boolean);
        const pageSlug = String(opts.pageSlug ?? data.root?.props?.slug ?? "");
        const { postType, kind } = classifySlug(pageSlug);
        const prefix = String(block.props.sourcePrefix ?? (kind === "archive" ? postType : ""));
        const meta = await listSeedRowMetadata(db, "website:pages").catch(() => null);
        const pages = (meta?.rows ?? []).map((row) => ({
          id: row.id, title: row.get("Page"), slug: row.get("Slug"), status: row.get("Status"),
          site: row.get("Site"), entity: entityTag(row.get("Entity")),
          publishAt: row.get("Publish at"), unpublishAt: row.get("Unpublish at"),
          date: row.get("Publish at") || row.get("Updated"), author: row.get("Author"),
        }));
        // Blog archive also lists blog posts (W3), dated and authored.
        if (prefix === "blog" || postType === "blog") {
          const postMeta = await listSeedRowMetadata(db, "website:posts").catch(() => null);
          for (const row of postMeta?.rows ?? []) {
            const raw = row.get("Slug").replace(/^\/+/, "");
            pages.push({
              id: row.id, title: row.get("Post"),
              slug: raw.startsWith("blog/") ? raw : `blog/${raw}`,
              status: row.get("Status"), site: row.get("Site"),
              entity: entityTag(row.get("Entity")),
              publishAt: row.get("Publish at"), unpublishAt: row.get("Unpublish at"),
              date: row.get("Publish date") || row.get("Published") || row.get("Publish at"),
              author: row.get("Author"),
            });
          }
        }
        const useRelated = block.type === "RelatedPages" && kind !== "archive" && relatedSlugs.length > 0;
        directory[String(block.props.id)] = projectDirectory(pages, {
          site: { id: opts.site.id, name: opts.site.name, entity: opts.site.entity },
          audience,
          prefix: useRelated ? undefined : prefix || undefined,
          relatedSlugs: useRelated ? relatedSlugs : undefined,
          excludeSlug: pageSlug || undefined,
          topLevelOnly: block.props.topLevelOnly === true || pageSlug === "directory",
          sort: block.props.sort === "date-desc" || prefix === "blog" ? "date-desc" : "title",
        }).map((item) => {
          const b = bakedByHref.get(item.href);
          return { ...item, text: item.text || b?.text || "", ...(b?.image ? { image: b.image } : {}) };
        }).filter((item) => item.title);
      }
      continue;
    }
    if (block.type !== "DatabaseSection") continue;
    const preset = databasePreset(String(block.props.preset ?? ""));
    const dbKey = String(block.props.dbKey ?? "") || preset.dbKey;
    if (!entity || !PUBLIC_BLOCK_DBS.has(dbKey)) {
      records[String(block.props.id)] = [];
      continue;
    }
    const mapping = {
      titleField: String(block.props.titleField ?? "") || preset.titleField,
      subtitleField: String(block.props.subtitleField ?? "") || preset.subtitleField,
      bodyField: String(block.props.bodyField ?? "") || preset.bodyField,
      imageField: String(block.props.imageField ?? ""),
      linkField: String(block.props.linkField ?? ""),
      publishField: String(block.props.publishField ?? "") || preset.publishField,
      limit: Number(block.props.limit) || 12,
    };
    const declared = [mapping.titleField, mapping.subtitleField, mapping.bodyField, mapping.imageField, mapping.linkField, mapping.publishField]
      .filter((field) => field && !INTERNAL_FIELD.test(field));
    const table = await listSeedRows(db, dbKey).catch(() => null);
    if (!table || (mapping.publishField && !table.cols.includes(mapping.publishField))) {
      // A named visibility column that does not exist denies rather
      // than publishing all. Presets with no publish field are
      // declared public collections (testimonials, FAQs, locations).
      records[String(block.props.id)] = [];
      continue;
    }
    const rows = table.rows
      .filter((row) => table.cols.includes("Entity") && entityTag(row.get("Entity")) === entity)
      .map((row) => {
        const record: DatabaseRecord = { id: row.id };
        for (const field of declared) record[field] = row.get(field);
        return record;
      });
    // Server-side publication filter; only mapped public fields remain.
    const published = mapping.publishField
      ? mapDatabaseRecords(rows, mapping)
      : rows
          .map((row) => ({
            title: String(row[mapping.titleField] ?? ""),
            subtitle: mapping.subtitleField ? String(row[mapping.subtitleField] ?? "") : "",
            body: mapping.bodyField ? String(row[mapping.bodyField] ?? "") : "",
            image: mapping.imageField ? String(row[mapping.imageField] ?? "") : "",
            href: "",
          }))
          .filter((r) => r.title)
          .slice(0, mapping.limit);
    records[String(block.props.id)] = published.map((item, i) => ({
      id: String(i),
      [mapping.titleField]: item.title,
      ...(mapping.subtitleField ? { [mapping.subtitleField]: item.subtitle } : {}),
      ...(mapping.bodyField ? { [mapping.bodyField]: item.body } : {}),
      ...(mapping.imageField ? { [mapping.imageField]: item.image } : {}),
      ...(mapping.linkField ? { [mapping.linkField]: item.href } : {}),
      ...(mapping.publishField ? { [mapping.publishField]: "Published" } : {}),
    }));
  }
  return { jobs, records, directory };
}

// ---- Brand context, permission scoped --------------------------------------

export async function brandContextFor(
  db: ActusDb,
  entity: string,
  businessName: string
): Promise<WebsiteBrandContext> {
  const projects = (await entityRows(db, "website:portfolio", entity).catch(() => [])).slice(0, 6);
  const reviews = (await entityRows(db, "website:testimonials", entity).catch(() => [])).slice(0, 3);
  return {
    businessName,
    projects: projects.map((p) => ({ title: p.Title ?? "", detail: p.Description ?? "" })).filter((p) => p.title),
    reviews: reviews.map((r) => ({ quote: r.Quote ?? "", author: r.Name ?? "" })).filter((r) => r.quote),
  };
}

// ---- Draft page creation -----------------------------------------------------

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "draft-page"
  );
}

/**
 * Create an unpublished draft page. An existing slug is never
 * overwritten: the draft takes the next free suffix.
 */
export async function createDraftPage(
  db: ActusDb,
  input: { title: string; data: PuckData; entity: string; siteName: string; actor: string }
): Promise<{ pageId: string; slug: string }> {
  const table = await listSeedRows(db, "website:pages");
  const taken = new Set(table.rows.map((r) => r.get("Slug")));
  const base = slugify(input.title);
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
  const pageId = `wb-draft-${crypto.randomUUID().slice(0, 10)}`;
  const cells: unknown[] = [pageId];
  for (const col of table.cols) {
    if (col === "Page") cells.push(input.title);
    else if (col === "Slug") cells.push(slug);
    else if (col === "Status") cells.push("Draft");
    else if (col === "Body") cells.push(stringifyPuckBody(input.data));
    else if (col === "Site") cells.push(input.siteName);
    else if (col === "Entity") cells.push(input.entity);
    else if (col === "Type") cells.push("Page");
    else if (col === "Updated") cells.push(new Date().toISOString().slice(0, 10));
    else cells.push("");
  }
  const max = (await db
    .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'website:pages'")
    .get()) as { m: number };
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('website:pages', ?, ?, ?)")
    .run(pageId, JSON.stringify(cells), max.m + 1);
  const today = new Date().toISOString().slice(0, 10);
  await db
    .prepare(
      "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES ('website:pages', ?, ?, ?, ?, ?)"
    )
    .run(pageId, today, input.actor, today, input.actor);
  return { pageId, slug };
}

/**
 * The Actus starter draft for one business, created once. A second
 * call (reinstall, repair, or clicking Actus starter draft again)
 * returns the existing page in that business instead of piling up
 * actus-home-2, actus-home-3 copies. The seeded wb-actus-home row
 * counts when the repair has scoped it to this business.
 */
export async function ensureActusStarterDraft(
  db: ActusDb,
  input: { entity: string; actor: string }
): Promise<{ pageId: string; slug: string; created: boolean }> {
  const table = await listSeedRows(db, "website:pages");
  const existing = table.rows.find(
    (r) =>
      (r.get("Entity") || "Entity 1") === input.entity &&
      belongsToActusSite({ id: r.id, site: r.get("Site") }, "wb-site-actus") &&
      (r.id === "wb-actus-home" || r.get("Slug") === "actus-home" || r.get("Page") === "Actus ERP home")
  );
  if (existing) return { pageId: existing.id, slug: existing.get("Slug") || "actus-home", created: false };
  const created = await createDraftPage(db, {
    title: "Actus ERP home",
    data: actusStarterPage(),
    entity: input.entity,
    siteName: "Actus ERP",
    actor: input.actor,
  });
  return { ...created, created: true };
}

// ---- AI drafts and proposals --------------------------------------------------

export type DraftProvider = (instruction: string, brand: WebsiteBrandContext) => Promise<PuckData>;

/** Fake provider for tests: deterministic, no network. */
export const fakeDraftProvider: DraftProvider = async (instruction, brand) =>
  buildAiDraftPage(instruction, brand);

export async function proposeAiDraft(
  db: ActusDb,
  input: {
    entity: string;
    businessName: string;
    instruction: string;
    actor: string;
    provider?: DraftProvider;
  }
): Promise<WebsiteProposal> {
  const brand = await brandContextFor(db, input.entity, input.businessName);
  const provider = input.provider ?? fakeDraftProvider;
  const raw = await provider(input.instruction, brand);
  const data = validatePuckData(raw);
  if (!data || data.content.length === 0) throw new Error("The draft came back empty. Try a clearer instruction.");
  return createWebsiteProposal(db, {
    entity: input.entity,
    kind: "ai-draft",
    title: String(data.root.props.title ?? input.instruction).slice(0, 120),
    detail: "AI draft landing page. Approve to create it as an unpublished draft you can edit.",
    payload: { instruction: input.instruction, data },
    createdBy: input.actor,
  });
}

export async function proposeConversionChecks(
  db: ActusDb,
  input: { entity: string; pageId: string; actor: string }
): Promise<WebsiteProposal[]> {
  const table = await listSeedRows(db, "website:pages");
  const page = table.rows.find((r) => r.id === input.pageId);
  if (!page) throw new Error("Page not found.");
  let types = new Set<string>();
  try {
    const data = validatePuckData(JSON.parse(page.get("Body")));
    types = new Set((data?.content ?? []).map((b) => b.type));
  } catch {
    types = new Set();
  }
  const checks = conversionProposals({
    hasContactForm: types.has("ContactForm") || types.has("QuoteRequest") || types.has("Booking"),
    hasPricing: types.has("Pricing"),
    hasReviews: types.has("Testimonials"),
    hasFaq: types.has("Faq") || types.has("Accordion"),
  });
  const out: WebsiteProposal[] = [];
  for (const check of checks) {
    out.push(
      await createWebsiteProposal(db, {
        entity: input.entity,
        kind: `conversion:${check.id}`,
        title: check.title,
        detail: check.detail,
        payload: { pageId: input.pageId },
        createdBy: input.actor,
      })
    );
  }
  return out;
}

// ---- Constraint actions --------------------------------------------------------

export async function proposeConstraintActions(
  db: ActusDb,
  input: {
    entity: string;
    businessName: string;
    verdict: string;
    bottleneckStage?: string;
    capacityBookedPct?: number;
    signalIds?: string[];
    actor: string;
  }
): Promise<WebsiteProposal[]> {
  const brand = await brandContextFor(db, input.entity, input.businessName);
  const kinds = websiteActionsForVerdict(input);
  const out: WebsiteProposal[] = [];
  for (const kind of kinds) {
    const action = proposeWebsiteAction(kind, brand);
    out.push(
      await createWebsiteProposal(db, {
        entity: input.entity,
        kind: `constraint:${kind}`,
        title: action.title,
        detail: action.detail,
        payload: { actionKind: kind, targetMetric: action.targetMetric, verdict: input.verdict, data: action.draft },
        createdBy: input.actor,
      })
    );
  }
  return out;
}

/**
 * Owner decision on a proposal. Approval creates the unpublished
 * draft page. A constraint action also starts a tracked experiment
 * linked back to the proposal. Rejection records the decision only.
 * Nothing here publishes.
 */
export async function decideWebsiteProposal(
  db: ActusDb,
  input: { id: string; entity: string; approve: boolean; actor: string; siteName: string; owner?: string }
): Promise<WebsiteProposal> {
  await ensureWebsiteBuilderTables(db);
  const rows = (await db
    .prepare("SELECT * FROM website_proposals WHERE id = ? AND entity = ?")
    .all(input.id, input.entity)) as Record<string, unknown>[];
  if (!rows.length) throw new Error("Proposal not found for this business.");
  const proposal = rowToProposal(rows[0]);
  if (proposal.status !== "pending") throw new Error(`Proposal already ${proposal.status}.`);
  const now = new Date().toISOString();
  if (!input.approve) {
    await db
      .prepare("UPDATE website_proposals SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ?")
      .run(input.actor, now, input.id);
    return { ...proposal, status: "rejected" };
  }
  let pageId = "";
  const data = validatePuckData(proposal.payload.data);
  if (data) {
    const created = await createDraftPage(db, {
      title: proposal.title,
      data,
      entity: input.entity,
      siteName: input.siteName,
      actor: input.actor,
    });
    pageId = created.pageId;
  }
  let experimentId = "";
  if (proposal.kind.startsWith("constraint:")) {
    const kind = proposal.kind.slice("constraint:".length) as WebsiteActionKind;
    const review = new Date(Date.now() + 28 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const experiment = await createExperiment(db, input.entity, {
      title: proposal.title,
      side: kind === "leads-landing" || kind === "conversion-cta" ? "demand" : "supply",
      bottleneckStage: "website",
      owner: input.owner || input.actor,
      targetMetric: String(proposal.payload.targetMetric ?? "Website conversions"),
      targetValue: 0,
      baselineValue: 0,
      baselineDetail: `Website action approved from proposal ${proposal.id}. Draft page ${pageId || "none"}.`,
      reviewDate: review,
      intervention: proposal.detail,
    }, input.actor);
    experimentId = experiment.id;
  }
  await db
    .prepare(
      "UPDATE website_proposals SET status = 'approved', page_id = ?, experiment_id = ?, decided_by = ?, decided_at = ? WHERE id = ?"
    )
    .run(pageId, experimentId, input.actor, now, input.id);
  return { ...proposal, status: "approved", pageId, experimentId };
}

/** Full Actus site as unpublished bound drafts, once per business.
 * Existing slugs are never overwritten, so Brendan edits survive
 * re-runs. Legal and 404 drafts included. SEO rows gap-fill only
 * (F28): owner overrides and noindex survive. Site cell carries the
 * stable site ID when the Actus site row exists (F30). */
export async function ensureActusSiteDrafts(db: ActusDb, input: { entity: string; actor: string }) {
  const table = await listSeedRows(db, "website:pages");
  const sites = await listSeedRows(db, "website:sites").catch(() => null);
  const actusSites = (sites?.rows ?? []).filter((r) => r.get("Site").trim() === "Actus ERP");
  const actusSite = actusSites.find((r) => r.id === "wb-site-actus")
    ?? actusSites.find((r) => entityTag(r.get("Entity")) === input.entity)
    ?? actusSites[0];
  const siteAliases = actusSites.map((r) => r.id);
  const siteCell = actusSite?.id ?? "Actus ERP";
  // Site identity, not slug alone (W1): another site's about/contact
  // under the same business must not block or become the Actus draft.
  const mine = new Map(table.rows
    .filter((r) => (r.get("Entity") || "Entity 1") === input.entity)
    .filter((r) => belongsToActusSite({ id: r.id, site: r.get("Site") }, actusSite?.id ?? "wb-site-actus", siteAliases))
    .map((r) => [r.get("Slug"), r]));
  let created = 0;
  const desiredSeo: { target: string; slug: string; keyword: string; title: string; answer: string; cornerstone?: boolean }[] = [];
  for (const page of ACTUS_ALL_PAGES) {
    const existing = mine.get(page.slug);
    const pageId = existing?.id ?? `wb-actus-${page.slug}`;
    desiredSeo.push({ target: pageId, slug: page.slug, keyword: page.keyword, title: page.title, answer: page.answer, cornerstone: page.cornerstone });
    if (existing) continue;
    const blocked = table.rows.find((r) => r.id === pageId);
    if (blocked) {
      // Draft exists under another business or site id: re-home it
      // (Entity and Site cells only, body preserved) instead of
      // silently never creating the archive or referral draft.
      if (blocked.get("Slug") === page.slug) {
        const cells: unknown[] = [blocked.id];
        for (const col of table.cols) {
          cells.push(col === "Entity" ? input.entity : col === "Site" ? siteCell : blocked.get(col));
        }
        await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'website:pages' AND id = ?")
          .run(JSON.stringify(cells), pageId);
        created += 1;
      }
      continue;
    }
    const cells: unknown[] = [pageId];
    for (const col of table.cols) {
      cells.push(col === "Page" ? page.title : col === "Slug" ? page.slug : col === "Status" ? "Draft"
        : col === "Body" ? stringifyPuckBody(convertPageData(actusSitePageData(page), page.slug))
        : col === "Site" ? siteCell : col === "Template" ? templateIdFor(page.slug)
        : col === "Entity" ? input.entity : col === "Type" ? "Page"
        : col === "Updated" ? new Date().toISOString().slice(0, 10) : "");
    }
    const max = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'website:pages'").get()) as { m: number };
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('website:pages', ?, ?, ?)").run(pageId, JSON.stringify(cells), max.m + 1);
    created += 1;
  }
  // SEO gap-fill (insert missing, fill blanks, preserve overrides).
  let seoChanged = 0;
  try {
    const seo = await listSeedRows(db, "website:post-seo");
    const existing: SeoExisting[] = seo.rows.map((r) => ({
      id: r.id, target: r.get("Target"), entity: entityTag(r.get("Entity")),
      keyphrase: r.get("Focus keyphrase"), seoTitle: r.get("SEO title"),
      metaDescription: r.get("Meta description"), canonicalUrl: r.get("Canonical URL"),
      robots: r.get("Robots"), cornerstone: r.get("Cornerstone"), breadcrumbs: r.get("Breadcrumbs"),
    }));
    const plan = planSeoUpserts(desiredSeo, existing, input.entity, { id: actusSite?.id, name: "Actus ERP" });
    for (const ins of plan.inserts) {
      const cells: unknown[] = [ins.id];
      for (const col of seo.cols) cells.push(
        col === "Target" ? ins.target : col === "Focus keyphrase" ? ins.keyphrase
        : col === "SEO title" ? ins.seoTitle : col === "Meta description" ? ins.metaDescription
        : col === "Canonical URL" ? ins.canonicalUrl
        : col === "Robots" ? (ins.target.endsWith("/404") || ins.target === "wb-actus-404" ? "noindex, follow" : ins.robots)
        : col === "Cornerstone" ? ins.cornerstone : col === "Breadcrumbs" ? ins.breadcrumbs
        : col === "Entity" ? input.entity : "");
      const sm = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'website:post-seo'").get()) as { m: number };
      await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('website:post-seo', ?, ?, ?)").run(ins.id, JSON.stringify(cells), sm.m + 1);
      seoChanged += 1;
    }
    for (const upd of plan.updates) {
      const row = seo.rows.find((r) => r.id === upd.id);
      if (!row) continue;
      const cells: unknown[] = [row.id];
      for (const col of seo.cols) {
        const field = col === "Focus keyphrase" ? upd.fields.keyphrase
          : col === "SEO title" ? upd.fields.seoTitle
          : col === "Meta description" ? upd.fields.metaDescription
          : col === "Canonical URL" ? upd.fields.canonicalUrl
          : col === "Robots" ? upd.fields.robots
          : col === "Cornerstone" ? upd.fields.cornerstone
          : col === "Breadcrumbs" ? upd.fields.breadcrumbs : undefined;
        cells.push(field ?? row.get(col));
      }
      await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'website:post-seo' AND id = ?").run(JSON.stringify(cells), upd.id);
      seoChanged += 1;
    }
  } catch { /* SEO table optional on old installs */ }
  return { created, seoChanged, total: ACTUS_ALL_PAGES.length, coreTotal: ACTUS_SITE_PAGES.length + 1 };
}
