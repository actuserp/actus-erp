// Brand Kit (Dec 16, 2026): one brand board per business, under
// Marketing/advertising, separate from Website. Logo variants,
// colors, fonts, voice, tone, templates, social profiles, assets,
// and guidelines live in one JSON document per entity tag in
// brand_kits (migration 0036), so a business only ever reads or
// writes its own kit. The API route resolves the caller's business
// assignment on the server; this module only normalizes, reads,
// saves, and seeds.
//
// Seeding: a fresh install's Demo business (Entity 1) gets the
// fictional Demo kit from migration 0036. The Doctor adds a kit for
// every business that has none yet, named in its preview: the Demo
// business gets the fictional kit, every other business gets a
// blank starter it fills in itself. An existing kit is never
// overwritten, so user edits survive every repair run.

import type { ActusDb } from "./db";
import { normalizeEntityTag } from "./company-access";

export type BrandLogo = { name: string; url: string; usage: string };
export type BrandColor = { name: string; hex: string; usage: string };
export type BrandFont = { name: string; family: string; usage: string; sample: string };
export type BrandTemplate = { name: string; kind: string; url: string; notes: string };
export type BrandSocial = { platform: string; handle: string; url: string };
export type BrandAsset = { name: string; kind: string; url: string; notes: string };

export type BrandKit = {
  brandName: string;
  tagline: string;
  logos: BrandLogo[];
  colors: BrandColor[];
  fonts: BrandFont[];
  voice: string;
  tone: string;
  voiceExamples: string[];
  templates: BrandTemplate[];
  socialProfiles: BrandSocial[];
  assets: BrandAsset[];
  guidelines: string;
};

const MAX_ITEMS = 60;
const MAX_TEXT = 4000;

function text(value: unknown, max = 300): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function list<T>(value: unknown, map: (item: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const item of value.slice(0, MAX_ITEMS)) {
    if (!item || typeof item !== "object") continue;
    out.push(map(item as Record<string, unknown>));
  }
  return out;
}

/** Only web-safe link shapes survive a save: http(s), a site path,
 *  or a data image for a pasted logo. Anything else reads blank, so
 *  a saved kit can never carry a script link into the preview. */
export function safeBrandUrl(value: unknown): string {
  const url = text(value, 2000);
  if (!url) return "";
  if (/^https?:\/\//i.test(url) || url.startsWith("/")) return url;
  if (/^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);/i.test(url)) return url.slice(0, 400000);
  return "";
}

export function normalizeBrandColorHex(value: unknown): string {
  const raw = text(value, 20);
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw);
  if (!m) return "";
  let hex = m[1].toLowerCase();
  if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
  return "#" + hex;
}

/** Coerce stored or submitted JSON into a safe kit. Unknown fields
 *  drop, lists cap, colors keep only real hex values. */
export function normalizeBrandKit(raw: unknown): BrandKit {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    brandName: text(r.brandName, 120),
    tagline: text(r.tagline, 240),
    logos: list(r.logos, (i) => ({ name: text(i.name, 80), url: safeBrandUrl(i.url), usage: text(i.usage, 240) })),
    colors: list(r.colors, (i) => ({ name: text(i.name, 80), hex: normalizeBrandColorHex(i.hex), usage: text(i.usage, 240) })),
    fonts: list(r.fonts, (i) => ({
      name: text(i.name, 80),
      family: text(i.family, 120),
      usage: text(i.usage, 240),
      sample: text(i.sample, 160),
    })),
    voice: text(r.voice, MAX_TEXT),
    tone: text(r.tone, MAX_TEXT),
    voiceExamples: Array.isArray(r.voiceExamples)
      ? r.voiceExamples.map((v) => text(v, 400)).filter(Boolean).slice(0, 20)
      : [],
    templates: list(r.templates, (i) => ({
      name: text(i.name, 120),
      kind: text(i.kind, 60),
      url: safeBrandUrl(i.url),
      notes: text(i.notes, 400),
    })),
    socialProfiles: list(r.socialProfiles, (i) => ({
      platform: text(i.platform, 60),
      handle: text(i.handle, 120),
      url: safeBrandUrl(i.url),
    })),
    assets: list(r.assets, (i) => ({
      name: text(i.name, 120),
      kind: text(i.kind, 60),
      url: safeBrandUrl(i.url),
      notes: text(i.notes, 400),
    })),
    guidelines: text(r.guidelines, MAX_TEXT * 2),
  };
}

/** The fictional Demo kit. Sample data only: invented business,
 *  invented handles, no real person named anywhere. */
export function demoBrandKit(): BrandKit {
  return normalizeBrandKit({
    brandName: "Demo Company",
    tagline: "Built in, finished right.",
    logos: [
      { name: "Primary logo", url: "", usage: "Light backgrounds, proposals, and the website header." },
      { name: "Reversed logo", url: "", usage: "Dark backgrounds and photo overlays." },
      { name: "Icon mark", url: "", usage: "Avatars, favicons, and small spaces." },
    ],
    colors: [
      { name: "Workshop green", hex: "#16685a", usage: "Primary buttons and headings." },
      { name: "Leaf", hex: "#279763", usage: "Accents, charts, and highlights." },
      { name: "Warm paper", hex: "#f6f1e7", usage: "Page backgrounds and cards." },
      { name: "Charcoal ink", hex: "#23272b", usage: "Body text." },
      { name: "Brass", hex: "#c08a3e", usage: "Small calls to action and rules." },
    ],
    fonts: [
      { name: "Headings", family: "Georgia, serif", usage: "Page titles and proposal covers.", sample: "Built in, finished right" },
      { name: "Body", family: "system-ui, sans-serif", usage: "Body copy, tables, and email.", sample: "Your install is booked for Tuesday morning." },
    ],
    voice: "Plain, warm, and specific. Say what happens next, name the date, and skip the sales talk.",
    tone: "Confident on proposals, friendly on social, short and clear in reminders.",
    voiceExamples: [
      "Your shelves are cut and ready. We install Tuesday between 9 and 11.",
      "One flat price, written down before we start. No surprises later.",
    ],
    templates: [
      { name: "Proposal cover", kind: "Document", url: "", notes: "Logo top left, brass rule, photo of the finished room." },
      { name: "Social post frame", kind: "Social", url: "", notes: "Warm paper border, icon mark bottom right." },
      { name: "Email header", kind: "Email", url: "", notes: "Primary logo on warm paper, one line of tagline." },
    ],
    socialProfiles: [
      { platform: "Instagram", handle: "@democompanybuilds", url: "" },
      { platform: "Facebook", handle: "Demo Company Builds", url: "" },
      { platform: "YouTube", handle: "@DemoCompanyBuilds", url: "" },
    ],
    assets: [
      { name: "Finished room photos", kind: "Photos", url: "", notes: "Before and after pairs, named by room." },
      { name: "Logo pack", kind: "Logos", url: "", notes: "Primary, reversed, and icon mark in SVG and PNG." },
    ],
    guidelines:
      "Keep clear space around the logo equal to the height of the icon mark. Never stretch the logo or set it on a busy photo without the reversed version. Body text stays charcoal ink on warm paper or white.",
  });
}

/** A blank starter for a real business: structure with no sample
 *  content, so nothing fictional lands in a live kit. */
export function blankBrandKit(brandName = ""): BrandKit {
  return normalizeBrandKit({
    brandName,
    logos: [{ name: "Primary logo", url: "", usage: "" }],
    colors: [{ name: "Primary", hex: "", usage: "" }],
    fonts: [{ name: "Headings", family: "", usage: "", sample: "" }],
  });
}

async function tableExists(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM brand_kits LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

export type StoredBrandKit = { entity: string; kit: BrandKit; updatedAt: string; updatedBy: string; exists: boolean };

/** The kit for one business. A business with no saved kit reads as
 *  a blank starter with exists false; nothing is written on read. */
export async function getBrandKit(db: ActusDb, entity: string): Promise<StoredBrandKit> {
  const tag = normalizeEntityTag(entity);
  if (!(await tableExists(db))) {
    return { entity: tag, kit: blankBrandKit(), updatedAt: "", updatedBy: "", exists: false };
  }
  const row = (await db
    .prepare("SELECT data_json, updated_at, updated_by FROM brand_kits WHERE entity = ?")
    .get(tag)) as { data_json: string; updated_at: string; updated_by: string } | undefined;
  if (!row) return { entity: tag, kit: blankBrandKit(), updatedAt: "", updatedBy: "", exists: false };
  let parsed: unknown = {};
  try {
    parsed = JSON.parse(row.data_json || "{}");
  } catch {
    parsed = {};
  }
  return {
    entity: tag,
    kit: normalizeBrandKit(parsed),
    updatedAt: String(row.updated_at || ""),
    updatedBy: String(row.updated_by || ""),
    exists: true,
  };
}

/** Save one business's kit. The route proves the caller may open
 *  that business before this runs. */
export async function saveBrandKit(
  db: ActusDb,
  input: { entity: string; kit: unknown; updatedBy: string }
): Promise<StoredBrandKit> {
  const tag = normalizeEntityTag(input.entity);
  if (!(await tableExists(db))) {
    throw new Error("Brand Kit is not migrated yet. Run the doctor, then try again.");
  }
  const kit = normalizeBrandKit(input.kit);
  const now = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO brand_kits (entity, data_json, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT (entity) DO UPDATE SET data_json = EXCLUDED.data_json, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by"
    )
    .run(tag, JSON.stringify(kit), now, now, text(input.updatedBy, 120));
  return { entity: tag, kit, updatedAt: now, updatedBy: text(input.updatedBy, 120), exists: true };
}

/** Businesses with no kit yet, for the Doctor preview. The caller
 *  passes every business tag in the install. A missing table names
 *  nothing: the migration lands first, like Demo locations. */
export async function missingBrandKits(db: ActusDb, entities: string[]): Promise<string[]> {
  if (!(await tableExists(db))) return [];
  const rows = (await db.prepare("SELECT entity FROM brand_kits").all()) as { entity: string }[];
  const have = new Set(rows.map((r) => normalizeEntityTag(r.entity)));
  return [...new Set(entities.map((e) => normalizeEntityTag(e)))].filter((tag) => !have.has(tag));
}

/** Add a kit for each listed business that has none. The Demo
 *  business gets the fictional Demo kit; every other business gets
 *  a blank starter named for it. Existing kits are never touched,
 *  so a second run adds nothing. Returns the tags added. */
export async function ensureBrandKits(
  db: ActusDb,
  input: { entities: { tag: string; legalName: string }[]; demoTag: string; actor: string }
): Promise<string[]> {
  if (!(await tableExists(db))) return [];
  const missing = new Set(await missingBrandKits(db, input.entities.map((e) => e.tag)));
  const added: string[] = [];
  const now = new Date().toISOString();
  for (const entity of input.entities) {
    const tag = normalizeEntityTag(entity.tag);
    if (!missing.has(tag)) continue;
    const kit = tag === normalizeEntityTag(input.demoTag)
      ? demoBrandKit()
      : blankBrandKit(text(entity.legalName, 120));
    await db
      .prepare(
        "INSERT INTO brand_kits (entity, data_json, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT (entity) DO NOTHING"
      )
      .run(tag, JSON.stringify(kit), now, now, text(input.actor, 120));
    added.push(tag);
  }
  return added;
}
