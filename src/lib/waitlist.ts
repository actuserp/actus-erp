// Waitlist signups (Dec 13, 2026).
//
// The landing page form posts here through POST /api/waitlist. A
// signup is stored in waitlist_signups (migration 0016), lowercased
// and unique, so a repeat join keeps one row. An admin reads the
// list at /waitlist. No email provider is connected yet: the stored
// list is the audience list until one exists, the same pattern the
// website newsletter signup uses.
import crypto from "node:crypto";
import type { ActusDb } from "./db";

export type WaitlistSignup = {
  id: string;
  email: string;
  source: string;
  page: string;
  referrer: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  createdAt: string;
};
export type WaitlistAttribution = {
  source?: unknown; page?: unknown; referrer?: unknown;
  utmSource?: unknown; utmMedium?: unknown; utmCampaign?: unknown;
};
/** Bounded, plain-text attribution; first touch wins on dedupe. */
export function normalizeAttribution(input: WaitlistAttribution = {}) {
  const clean = (v: unknown, cap: number) => String(v ?? "").trim().slice(0, cap);
  return {
    source: clean(input.source, 40) || "landing",
    page: clean(input.page, 200),
    referrer: clean(input.referrer, 300),
    utmSource: clean(input.utmSource, 80),
    utmMedium: clean(input.utmMedium, 80),
    utmCampaign: clean(input.utmCampaign, 120),
  };
}

/** Lowercase and trim an email for storage and comparison. */
export function normalizeWaitlistEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/** Plain email shape check, shared by the form route and the tests. */
export function isValidWaitlistEmail(email: string): boolean {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

const CREATE_TABLE =
  "CREATE TABLE IF NOT EXISTS waitlist_signups (" +
  "id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, " +
  "source TEXT NOT NULL DEFAULT 'landing', " +
  "created_at TIMESTAMPTZ NOT NULL DEFAULT now())";

// An install that has not run the doctor yet has no table. Creating
// it here keeps a public signup from failing on that install. The
// statement matches migration 0016 and is safe to run every time.
async function ensureWaitlistTable(db: ActusDb): Promise<void> {
  await db.exec(CREATE_TABLE);
  for (const col of ["page", "referrer", "utm_source", "utm_medium", "utm_campaign"]) {
    await db.exec(`ALTER TABLE waitlist_signups ADD COLUMN IF NOT EXISTS ${col} TEXT NOT NULL DEFAULT ''`);
  }
}

/**
 * Store one signup. Returns created false when the email is already
 * on the list. Throws on an invalid email so the route can answer
 * with a plain message.
 */
export async function addWaitlistSignup(
  db: ActusDb,
  rawEmail: unknown,
  source: string | WaitlistAttribution = "landing"
): Promise<{ email: string; created: boolean }> {
  const email = normalizeWaitlistEmail(rawEmail);
  if (!isValidWaitlistEmail(email)) {
    throw new Error("Enter a valid email address.");
  }
  await ensureWaitlistTable(db);
  const id = "wl" + crypto.randomBytes(8).toString("hex");
  const attr = normalizeAttribution(typeof source === "string" ? { source } : source);
  const res = (await db
    .prepare(
      "INSERT INTO waitlist_signups (id, email, source, page, referrer, utm_source, utm_medium, utm_campaign) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT (email) DO NOTHING"
    )
    .run(id, email, attr.source, attr.page, attr.referrer, attr.utmSource, attr.utmMedium, attr.utmCampaign)) as { changes?: number };
  return { email, created: Number(res.changes ?? 0) > 0 };
}

/** Every signup, oldest first. Admin view only; the route guards it. */
export async function listWaitlistSignups(db: ActusDb): Promise<WaitlistSignup[]> {
  await ensureWaitlistTable(db);
  const rows = (await db
    .prepare("SELECT id, email, source, page, referrer, utm_source, utm_medium, utm_campaign, created_at FROM waitlist_signups ORDER BY created_at ASC, email ASC")
    .all()) as { id: string; email: string; source: string; page?: string; referrer?: string; utm_source?: string; utm_medium?: string; utm_campaign?: string; created_at: string | Date }[];
  return rows.map((r) => ({
    id: String(r.id),
    email: String(r.email),
    source: String(r.source || "landing"),
    page: String(r.page || ""), referrer: String(r.referrer || ""),
    utmSource: String(r.utm_source || ""), utmMedium: String(r.utm_medium || ""),
    utmCampaign: String(r.utm_campaign || ""),
    createdAt:
      r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || ""),
  }));
}
