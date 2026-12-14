// MCP tools for social scheduling (v1 feature 3, Dec 10, 2026).
//
// An AI assistant with a token carrying the "social" scope can draft a
// post and schedule it. The tools only create rows in the Social media
// database (db_key "marketing:social-media") that the existing
// scheduler already knows how to publish: the tick in
// src/lib/social-scheduler.ts picks up Status "Scheduled" rows whose
// Scheduled date has arrived and publishes them through
// src/lib/social.ts. Nothing here publishes directly, and there is no
// approval step: a scheduled post goes out on its date at the next
// tick, so an assistant should only schedule what a human has asked
// for. Drafts (Status "Draft") never publish until they are scheduled.
//
// Validation, in the order it runs for a create:
//   - the post text is non-empty, and each network's text fits that
//     network's character limit (the scheduler's own limits);
//   - the platform names a real channel: linkedin, facebook, or both;
//   - an account is connected for each requested network (a LinkedIn
//     account, a Facebook Page). A draft for a network with no account
//     could never publish, so it is refused up front instead.
// Scheduling also needs a date of today or later: the Scheduled column
// is a date, so the tick publishes on that date, not at a time of day.

import { randomBytes } from "node:crypto";
import { ensureSocialSchema, SOCIAL_DB_KEY, SOCIAL_STATUSES } from "./social-schema";
import { getSocialColumnIndex, todayDateString, validateSocialText } from "./social-scheduler";
import { getSeedRow, insertSeedRow, listSeedRows, updateSeedRow, type SeedRow } from "./website/store";
import type { ActusDb } from "./db";

export type SocialPlatform = "linkedin" | "facebook";

export type SocialConnection = {
  id: string;
  network: string;
  label: string;
  authorType: string | null;
  authorUrn: string | null;
  pageId: string | null;
  createdAt: string;
};

export type SocialPostRecord = {
  id: string;
  title: string;
  platform: string;
  scheduled: string;
  status: string;
  linkedinText: string;
  facebookText: string;
  image: string;
  publishedLink: string;
  error: string;
  entity: string;
};

export type DraftSocialPostInput = {
  text: string;
  platform: string;
  title?: string;
  linkedinText?: string;
  facebookText?: string;
  image?: string;
  entity?: string;
};

export type ScheduleSocialPostInput = {
  id?: string;
  text?: string;
  platform?: string;
  title?: string;
  linkedinText?: string;
  facebookText?: string;
  image?: string;
  scheduledAt: string;
  entity?: string;
};

function newSocialId(): string {
  return "sm-" + Date.now().toString(36) + "-" + randomBytes(3).toString("hex");
}

// The Post column title for a post with no title: the first line of the
// text, cut to 80 characters.
export function defaultSocialTitle(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 80);
}

// Parse a platform argument: "linkedin", "facebook", "both", or a
// "LinkedIn + Facebook" style combination. Anything else is refused
// with the accepted values named.
export function parseSocialPlatformArg(
  value: string
): { ok: true; platforms: SocialPlatform[]; label: string } | { ok: false; error: string } {
  const parts = String(value ?? "")
    .toLowerCase()
    .split(/[,+&]/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const wanted = new Set<SocialPlatform>();
  for (const part of parts) {
    if (part === "linkedin" || part === "linked in") wanted.add("linkedin");
    else if (part === "facebook" || part === "fb") wanted.add("facebook");
    else if (part === "both") {
      wanted.add("linkedin");
      wanted.add("facebook");
    } else {
      return {
        ok: false,
        error:
          "Unknown platform \"" + part + "\". Use linkedin, facebook, or both (for example \"LinkedIn + Facebook\").",
      };
    }
  }
  if (wanted.size === 0) {
    return { ok: false, error: "Pick a platform: linkedin, facebook, or both." };
  }
  const platforms: SocialPlatform[] = [];
  if (wanted.has("linkedin")) platforms.push("linkedin");
  if (wanted.has("facebook")) platforms.push("facebook");
  const label = platforms.length === 2 ? "LinkedIn + Facebook" : platforms[0] === "linkedin" ? "LinkedIn" : "Facebook";
  return { ok: true, platforms, label };
}

// Parse a scheduled date. Accepts a plain date (2026-12-20) or an ISO
// date and time (2026-12-20T15:00:00Z); a plain date is taken literally,
// a date and time is read in the server's local time, because the
// Scheduled column stores a date and the tick publishes by date. The
// date must be today or later: a post for a past date could never be
// published on time, so it is refused instead of queued late.
export function parseScheduledDate(
  value: string,
  today: string = todayDateString()
): { ok: true; date: string } | { ok: false; error: string } {
  const raw = String(value ?? "").trim();
  if (!raw) return { ok: false, error: "scheduledAt is required, e.g. 2026-12-20." };
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
      return { ok: false, error: "\"" + raw + "\" is not a real calendar date." };
    }
    if (raw < today) {
      return { ok: false, error: "scheduledAt " + raw + " is in the past. Pick today or a later date." };
    }
    return { ok: true, date: raw };
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return {
      ok: false,
      error: "Could not understand the date \"" + raw + "\". Use YYYY-MM-DD, or an ISO date and time.",
    };
  }
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  const date = year + "-" + month + "-" + day;
  if (date < today) {
    return { ok: false, error: "scheduledAt " + raw + " is in the past. Pick today or a later date." };
  }
  return { ok: true, date };
}

// Connected social accounts, without their tokens. A missing
// social_connections table counts as no accounts, same as the tick.
export async function listSocialConnections(db: ActusDb): Promise<SocialConnection[]> {
  let rows: {
    id: string;
    network: string;
    label: string;
    author_type: string | null;
    author_urn: string | null;
    page_id: string | null;
    created_at: string;
  }[];
  try {
    rows = (await db
      .prepare(
        "SELECT id, network, label, author_type, author_urn, page_id, created_at FROM social_connections ORDER BY created_at ASC"
      )
      .all()) as typeof rows;
  } catch {
    return [];
  }
  return rows.map((r) => ({
    id: r.id,
    network: r.network,
    label: r.label,
    authorType: r.author_type,
    authorUrn: r.author_urn,
    pageId: r.page_id,
    createdAt: r.created_at,
  }));
}

// Refuse a post for a network with no connected account. LinkedIn needs
// an account row with an author URN; Facebook needs a Page row (a
// Facebook user-token row alone cannot publish, same as the publish path
// in src/lib/social.ts).
async function requireSocialConnections(db: ActusDb, platforms: SocialPlatform[]): Promise<void> {
  const connections = await listSocialConnections(db);
  for (const platform of platforms) {
    if (platform === "linkedin") {
      const connected = connections.some((c) => c.network === "linkedin" && c.authorUrn);
      if (!connected) {
        throw new Error(
          "No LinkedIn account is connected. Connect one from the Social media database first, then draft the post."
        );
      }
    } else {
      const connected = connections.some((c) => c.network === "facebook" && c.pageId);
      if (!connected) {
        throw new Error(
          "No Facebook Page is connected. Connect one from the Social media database first, then draft the post."
        );
      }
    }
  }
}

// Shared text checks for a create: non-empty text, per-network
// overrides fall back to the main text, and each network's text fits
// that network's character limit.
function checkedTexts(input: { text?: string; linkedinText?: string; facebookText?: string }, platforms: SocialPlatform[]): {
  text: string;
  linkedinText: string;
  facebookText: string;
} {
  const text = String(input.text ?? "").trim();
  if (!text) throw new Error("text is required: the post needs some words to publish.");
  const linkedinText = String(input.linkedinText ?? "").trim() || text;
  const facebookText = String(input.facebookText ?? "").trim() || text;
  if (platforms.includes("linkedin")) {
    const check = validateSocialText("linkedin", linkedinText);
    if (!check.ok) throw new Error(check.error);
  }
  if (platforms.includes("facebook")) {
    const check = validateSocialText("facebook", facebookText);
    if (!check.ok) throw new Error(check.error);
  }
  return { text, linkedinText, facebookText };
}

function toSocialPost(row: SeedRow): SocialPostRecord {
  return {
    id: row.id,
    title: row.get("Post"),
    platform: row.get("Platform"),
    scheduled: row.get("Scheduled"),
    status: row.get("Status"),
    linkedinText: row.get("LinkedIn text"),
    facebookText: row.get("Facebook text"),
    image: row.get("Image"),
    publishedLink: row.get("Published link"),
    error: row.get("Error"),
    entity: row.get("Entity"),
  };
}

async function assertSocialDbReady(db: ActusDb): Promise<void> {
  await ensureSocialSchema(db);
  const index = await getSocialColumnIndex(db);
  if (!index.has("Post") || !index.has("Status")) {
    throw new Error("The Social media database is not set up in this install, so no social post can be created.");
  }
}

async function createSocialRow(
  db: ActusDb,
  input: DraftSocialPostInput,
  status: "Draft" | "Scheduled",
  scheduled: string,
  createdBy: string
): Promise<SocialPostRecord> {
  await assertSocialDbReady(db);
  const parsed = parseSocialPlatformArg(input.platform);
  if (!parsed.ok) throw new Error(parsed.error);
  const { text, linkedinText, facebookText } = checkedTexts(input, parsed.platforms);
  await requireSocialConnections(db, parsed.platforms);
  const title = String(input.title ?? "").trim() || defaultSocialTitle(text);
  const entity = String(input.entity ?? "").trim() || "Entity 1";
  const image = String(input.image ?? "").trim();
  const id = newSocialId();
  const cells: unknown[] = [id, title, linkedinText, facebookText, image, parsed.label, scheduled, status, "", "", entity];
  await insertSeedRow(db, SOCIAL_DB_KEY, cells, createdBy);
  const row = await getSeedRow(db, SOCIAL_DB_KEY, id);
  if (!row) throw new Error("The social post was created but could not be read back: " + id);
  return toSocialPost(row);
}

// Draft a post: a Status "Draft" row in the Social media database.
// Drafts never publish until they are scheduled.
export async function draftSocialPost(
  db: ActusDb,
  input: DraftSocialPostInput,
  opts: { createdBy?: string } = {}
): Promise<SocialPostRecord> {
  return createSocialRow(db, input, "Draft", "", opts.createdBy ?? "MCP");
}

// Schedule a post. With an id it sets the date on an existing draft
// (or a failed post, so a failed post can be tried again); without one
// it creates a new post already scheduled for that date. Either way the
// row is Status "Scheduled", which is what the tick publishes.
export async function scheduleSocialPost(
  db: ActusDb,
  input: ScheduleSocialPostInput,
  opts: { createdBy?: string } = {}
): Promise<SocialPostRecord> {
  const createdBy = opts.createdBy ?? "MCP";
  const parsedDate = parseScheduledDate(input.scheduledAt);
  if (!parsedDate.ok) throw new Error(parsedDate.error);
  const scheduled = parsedDate.date;

  if (input.id) {
    await assertSocialDbReady(db);
    const row = await getSeedRow(db, SOCIAL_DB_KEY, input.id);
    if (!row) {
      throw new Error("No social post " + input.id + ". List the queued posts with list_social_posts to see the ids.");
    }
    const status = row.get("Status");
    if (!["Draft", "Scheduled", "Failed"].includes(status)) {
      throw new Error(
        "Post " + input.id + " is " + (status || "in an unknown state") + " and cannot be scheduled. Only a Draft, Scheduled, or Failed post can be scheduled."
      );
    }
    const parsed = parseSocialPlatformArg(row.get("Platform"));
    if (!parsed.ok) {
      throw new Error("Post " + input.id + " is for an unknown platform (" + row.get("Platform") + "), so it cannot be scheduled.");
    }
    await requireSocialConnections(db, parsed.platforms);
    const table = await listSeedRows(db, SOCIAL_DB_KEY);
    const cells = [...row.cells];
    const scheduledIdx = table.cols.indexOf("Scheduled");
    const statusIdx = table.cols.indexOf("Status");
    if (scheduledIdx < 0 || statusIdx < 0) {
      throw new Error("The Social media database is missing its Scheduled or Status column, so the post cannot be scheduled.");
    }
    cells[scheduledIdx + 1] = scheduled;
    cells[statusIdx + 1] = "Scheduled";
    await updateSeedRow(db, SOCIAL_DB_KEY, input.id, cells, createdBy);
    const updated = await getSeedRow(db, SOCIAL_DB_KEY, input.id);
    if (!updated) throw new Error("The social post was scheduled but could not be read back: " + input.id);
    return toSocialPost(updated);
  }

  if (!input.text || !String(input.text).trim()) {
    throw new Error("text is required when scheduling a new post. To schedule an existing draft, pass its id instead.");
  }
  if (!input.platform || !String(input.platform).trim()) {
    throw new Error("platform is required when scheduling a new post: linkedin, facebook, or both.");
  }
  return createSocialRow(
    db,
    {
      text: input.text,
      platform: input.platform,
      title: input.title,
      linkedinText: input.linkedinText,
      facebookText: input.facebookText,
      image: input.image,
      entity: input.entity,
    },
    "Scheduled",
    scheduled,
    createdBy
  );
}

// List the queued posts: drafts and scheduled posts first, then the
// rest. A status filter narrows to one status; an unknown status is
// refused with the valid ones named.
export async function listSocialPosts(
  db: ActusDb,
  opts: { status?: string; limit?: number; offset?: number; entity?: string } = {}
): Promise<{ posts: SocialPostRecord[]; total: number; limit: number; offset: number }> {
  const limit = opts.limit ?? 50;
  const offset = opts.offset ?? 0;
  const table = await listSeedRows(db, SOCIAL_DB_KEY);
  if (table.cols.length === 0) return { posts: [], total: 0, limit, offset };
  let rows = table.rows;
  if (opts.entity) {
    rows = rows.filter((r) => (r.get("Entity").trim() || "Entity 1") === opts.entity);
  }
  if (opts.status) {
    const wanted = String(opts.status).trim().toLowerCase();
    const match = SOCIAL_STATUSES.find((s) => s.toLowerCase() === wanted);
    if (!match) {
      throw new Error("Unknown status \"" + opts.status + "\". Use one of: " + SOCIAL_STATUSES.join(", ") + ".");
    }
    rows = rows.filter((r) => r.get("Status").toLowerCase() === wanted);
  }
  const total = rows.length;
  return {
    posts: rows.slice(offset, offset + limit).map(toSocialPost),
    total,
    limit,
    offset,
  };
}
