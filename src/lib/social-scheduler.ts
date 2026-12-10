// Social publishing scheduler (Stream C, Dec 8, 2026).
//
// The tick is driven by POST /api/social/tick (Vercel Cron, guarded by
// CRON_SECRET), NOT by an in-process timer: the app runs serverless, so
// a setInterval in one instance would never fire reliably. Each tick
// looks for rows in the Social media database (db_key
// "marketing:social-media") with Status "Scheduled" and a Scheduled date
// of today or earlier, and publishes them through Stream B's
// publishSocialPost. LinkedIn and Facebook only in v1. Text and image posts
// only. No analytics, no teams, no AI writing, no assistant connection, no
// public API, no blog feed automation.
//
// Cross-stream wiring: the schema guarantee comes from Stream A's
// src/lib/social-schema.ts, and publishing from Stream B's
// src/lib/social.ts. Both files are present, so this module imports them
// statically. The shared column list is Post, LinkedIn text, Facebook
// text, Image, Platform, Scheduled, Status, Published link, Error, Entity.

import { getDb } from "./db";
import { ensureSocialSchema, SOCIAL_COLUMNS, SOCIAL_DB_KEY } from "./social-schema";
import { publishSocialPost } from "./social";
import { logSocialPublished } from "./audit";
import type { ActusDb } from "./db";


export { SOCIAL_COLUMNS, SOCIAL_DB_KEY };

// Character limits enforced before a post goes out.
export const LINKEDIN_MAX_CHARS = 3000;
export const FACEBOOK_MAX_CHARS = 63206;

// Publish attempts per due row inside one tick (first try plus retries).
export const SOCIAL_PUBLISH_ATTEMPTS = 3;

// Wait between retries, in milliseconds. The tick passes [0, 0] in tests.
export const SOCIAL_RETRY_BACKOFF_MS = [1000, 2000];

export type SocialPublishResult =
  | { ok: true; links: Record<string, string> }
  | { ok: false; error: string };

export type SocialPublishInput = {
  rowId: string;
  linkedinText: string;
  facebookText: string;
  imagePath: string;
  platforms: string[];
  entity: string;
};

export type SocialPublishFn = (input: SocialPublishInput) => Promise<SocialPublishResult>;

export type SocialTickSummary = {
  due: number;
  published: number;
  failed: number;
  skippedNoAccounts: boolean;
  errors: string[];
};

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Local date as YYYY-MM-DD, so a Scheduled date compares date to date.
export function todayDateString(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Pure due check, kept separate so tests can cover it without a database.
// A post is due when its status is Scheduled and its Scheduled date is
// today or in the past. The Scheduled column is a date, so only the first
// 10 characters take part in the comparison.
export function isSocialPostDue(row: { status: string; scheduled: string }, today: string): boolean {
  const status = (row.status ?? "").trim();
  const scheduled = (row.scheduled ?? "").trim();
  if (status !== "Scheduled") return false;
  if (!scheduled) return false;
  return scheduled.slice(0, 10) <= today;
}

// Character limit check for one network's text. Empty text is allowed here:
// the tick falls back to the Post title when a network text cell is empty.
export function validateSocialText(
  platform: "linkedin" | "facebook",
  text: string
): { ok: true } | { ok: false; error: string } {
  const limit = platform === "linkedin" ? LINKEDIN_MAX_CHARS : FACEBOOK_MAX_CHARS;
  const name = platform === "linkedin" ? "LinkedIn" : "Facebook";
  if (text.length > limit) {
    return {
      ok: false,
      error: `${name} text is ${text.length} characters, over the ${limit.toLocaleString("en-US")} character limit. Shorten it and set the post back to Scheduled.`,
    };
  }
  return { ok: true };
}

// True when a publish failure is worth retrying: a network failure, a
// server error (5xx), or a rate limit (429). Anything else, such as an
// invalid token or a rejected post, fails straight away.
export function isTransientSocialError(error: string): boolean {
  const message = error ?? "";
  return (
    /rate limit/i.test(message) ||
    /too many requests/i.test(message) ||
    /fetch failed/i.test(message) ||
    /network error/i.test(message) ||
    /\b429\b/.test(message) ||
    /\b50[0234]\b/.test(message) ||
    /ECONNRESET/.test(message) ||
    /ETIMEDOUT/.test(message) ||
    /EAI_AGAIN/.test(message)
  );
}

// Which v1 networks a row is for, from its Platform cell. A row that names
// only other networks (for example Instagram, from the older seed rows) is
// not a v1 post, so it returns an empty list and the tick leaves it alone.
// An empty Platform cell falls back to the networks that have text, or to
// both networks when the Post title is the text.
export function parseSocialPlatforms(
  platformCell: string,
  linkedinText: string,
  facebookText: string
): string[] {
  const raw = (platformCell ?? "").toLowerCase();
  const out: string[] = [];
  if (raw.includes("linkedin")) out.push("linkedin");
  if (raw.includes("facebook")) out.push("facebook");
  if (out.length > 0) return out;
  if (raw.trim()) return [];
  if (linkedinText.trim()) out.push("linkedin");
  if (facebookText.trim()) out.push("facebook");
  if (out.length === 0) out.push("linkedin", "facebook");
  return out;
}

// Column label to cell index (cells[0] is the row id, so the first column
// sits at index 1). Labels that are missing from seed_dbs are absent from
// the map, and readers treat them as empty.
export async function getSocialColumnIndex(db: ActusDb): Promise<Map<string, number>> {
  const index = new Map<string, number>();
  const row = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(SOCIAL_DB_KEY) as
    | { cols: string }
    | undefined;
  if (!row) return index;
  let cols: [string, string?][];
  try {
    cols = JSON.parse(row.cols) as [string, string?][];
  } catch {
    return index;
  }
  cols.forEach((col, i) => index.set(col[0], i + 1));
  return index;
}

function readCell(cells: unknown[], colIndex: Map<string, number>, label: string): string {
  const idx = colIndex.get(label);
  if (idx === undefined) return "";
  const value = cells[idx];
  return value === null || value === undefined ? "" : String(value);
}

async function writeCell(
  db: ActusDb,
  rowId: string,
  cells: unknown[],
  colIndex: Map<string, number>,
  label: string,
  value: string
): Promise<void> {
  const idx = colIndex.get(label);
  if (idx === undefined) return;
  while (cells.length <= idx) cells.push("");
  cells[idx] = value;
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(
    JSON.stringify(cells),
    SOCIAL_DB_KEY,
    rowId
  );
}

async function readRowCells(db: ActusDb, rowId: string): Promise<unknown[] | null> {
  const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(
    SOCIAL_DB_KEY,
    rowId
  ) as { cells: string } | undefined;
  if (!row) return null;
  try {
    const cells = JSON.parse(row.cells) as unknown[];
    return Array.isArray(cells) ? cells : null;
  } catch {
    return null;
  }
}

// True when at least one social account looks connected, from Stream B's
// social_connections table. The tick skips quietly when nothing is
// connected, so a due post waits for the user to connect instead of
// failing. A missing table counts as no accounts.
export async function hasConnectedSocialAccounts(db: ActusDb): Promise<boolean> {
  try {
    const exists = await db.prepare(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'social_connections'"
    ).get() as { name: string } | undefined;
    if (!exists) return false;
    const count = await db.prepare("SELECT COUNT(*) AS c FROM social_connections").get() as { c: number };
    return count.c > 0;
  } catch {
    return false;
  }
}

function formatPublishedLinks(links: Record<string, string>): string {
  return Object.entries(links)
    .map(([platform, url]) => `${platform}: ${url}`)
    .join("; ");
}

// One scheduler tick: publish every due Scheduled post. Never throws: a
// failure is recorded on the row and in the returned summary, so a bad row
// or a network outage cannot crash the server.
export async function checkDueSocialPosts(
  opts: {
    today?: string;
    publishFn?: SocialPublishFn;
    backoffMs?: number[];
    db?: ActusDb;
  } = {}
): Promise<SocialTickSummary> {
  const today = opts.today ?? todayDateString();
  const summary: SocialTickSummary = { due: 0, published: 0, failed: 0, skippedNoAccounts: false, errors: [] };
  let db: ActusDb;
  try {
    db = opts.db ?? getDb();
    // getDb already runs this on first access; the call here covers a
    // database handed in directly, and it is idempotent either way.
    await ensureSocialSchema(db);
  } catch (err) {
    const message = `Scheduler setup failed: ${errorMessage(err)}`;
    summary.errors.push(message);
    console.error("[social scheduler]", message);
    return summary;
  }

  try {
    // No accounts connected: skip the tick quietly, with no log spam.
    if (!await hasConnectedSocialAccounts(db)) {
      summary.skippedNoAccounts = true;
      return summary;
    }

    const colIndex = await getSocialColumnIndex(db);
    const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(
      SOCIAL_DB_KEY
    ) as { id: string; cells: string }[];

    const publish = opts.publishFn ?? publishSocialPost;
    const backoffMs = opts.backoffMs ?? SOCIAL_RETRY_BACKOFF_MS;

    for (const row of rows) {
      let cells: unknown[];
      try {
        cells = JSON.parse(row.cells) as unknown[];
      } catch {
        continue;
      }
      if (!Array.isArray(cells)) continue;
      const status = readCell(cells, colIndex, "Status");
      const scheduled = readCell(cells, colIndex, "Scheduled");
      if (!isSocialPostDue({ status, scheduled }, today)) continue;

      const postTitle = readCell(cells, colIndex, "Post");
      const linkedinText = readCell(cells, colIndex, "LinkedIn text") || postTitle;
      const facebookText = readCell(cells, colIndex, "Facebook text") || postTitle;
      const platforms = parseSocialPlatforms(readCell(cells, colIndex, "Platform"), linkedinText, facebookText);
      // Not a LinkedIn or Facebook post: leave it exactly as it is.
      if (platforms.length === 0) continue;
      summary.due += 1;

      try {
        // Mark Publishing BEFORE calling publish, so a crash or an
        // overlapping tick can never publish the same row twice.
        await writeCell(db, row.id, cells, colIndex, "Status", "Publishing");

        // Length limits are checked before any network call, and a post
        // over the limit fails at once with no retries.
        const linkedinCheck = platforms.includes("linkedin")
          ? validateSocialText("linkedin", linkedinText)
          : { ok: true as const };
        const facebookCheck = platforms.includes("facebook")
          ? validateSocialText("facebook", facebookText)
          : { ok: true as const };
        const limitError = !linkedinCheck.ok
          ? linkedinCheck.error
          : !facebookCheck.ok
            ? facebookCheck.error
            : null;
        if (limitError) {
          await writeCell(db, row.id, cells, colIndex, "Status", "Failed");
          await writeCell(db, row.id, cells, colIndex, "Error", limitError);
          summary.failed += 1;
          continue;
        }

        const input: SocialPublishInput = {
          rowId: row.id,
          linkedinText,
          facebookText,
          imagePath: readCell(cells, colIndex, "Image"),
          platforms,
          entity: readCell(cells, colIndex, "Entity") || "Entity 1",
        };

        let result: SocialPublishResult | null = null;
        let lastError = "";
        for (let attempt = 0; attempt < SOCIAL_PUBLISH_ATTEMPTS; attempt++) {
          try {
            result = await publish(input);
          } catch (err) {
            result = { ok: false, error: errorMessage(err) };
          }
          if (result.ok) break;
          lastError = result.error;
          if (!isTransientSocialError(lastError)) break;
          if (attempt < SOCIAL_PUBLISH_ATTEMPTS - 1) await sleep(backoffMs[attempt] ?? 1000);
        }

        if (result && result.ok) {
          await writeCell(db, row.id, cells, colIndex, "Status", "Published");
          await writeCell(db, row.id, cells, colIndex, "Published link", formatPublishedLinks(result.links));
          await writeCell(db, row.id, cells, colIndex, "Error", "");
          // Scheduled publish, logged in the audit trail (Dec 10, 2026,
          // item 7). Best-effort: a failed entry never fails the tick.
          await logSocialPublished(db, "Scheduler", row.id, platforms);
          summary.published += 1;
        } else {
          await writeCell(db, row.id, cells, colIndex, "Status", "Failed");
          await writeCell(db, row.id, cells, colIndex, "Error", lastError.slice(0, 500));
          summary.failed += 1;
        }
      } catch (err) {
        // One bad row must never stop the rest of the tick.
        const message = errorMessage(err);
        summary.errors.push(`Row ${row.id}: ${message}`);
        console.error(`[social scheduler] row ${row.id} failed:`, message);
        try {
          const fresh = await readRowCells(db, row.id);
          if (fresh) {
            await writeCell(db, row.id, fresh, colIndex, "Status", "Failed");
            await writeCell(db, row.id, fresh, colIndex, "Error", message.slice(0, 500));
          }
        } catch {
          // Recording the failure failed too; the error is already logged.
        }
        summary.failed += 1;
      }
    }
  } catch (err) {
    const message = `Scheduler tick failed: ${errorMessage(err)}`;
    summary.errors.push(message);
    console.error("[social scheduler]", message);
  }
  return summary;
}
