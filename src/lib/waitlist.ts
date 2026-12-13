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
  createdAt: string;
};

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
}

/**
 * Store one signup. Returns created false when the email is already
 * on the list. Throws on an invalid email so the route can answer
 * with a plain message.
 */
export async function addWaitlistSignup(
  db: ActusDb,
  rawEmail: unknown,
  source = "landing"
): Promise<{ email: string; created: boolean }> {
  const email = normalizeWaitlistEmail(rawEmail);
  if (!isValidWaitlistEmail(email)) {
    throw new Error("Enter a valid email address.");
  }
  await ensureWaitlistTable(db);
  const id = "wl" + crypto.randomBytes(8).toString("hex");
  const cleanSource = String(source || "landing").trim().slice(0, 40) || "landing";
  const res = (await db
    .prepare(
      "INSERT INTO waitlist_signups (id, email, source) VALUES (?, ?, ?) " +
        "ON CONFLICT (email) DO NOTHING"
    )
    .run(id, email, cleanSource)) as { changes?: number };
  return { email, created: Number(res.changes ?? 0) > 0 };
}

/** Every signup, oldest first. Admin view only; the route guards it. */
export async function listWaitlistSignups(db: ActusDb): Promise<WaitlistSignup[]> {
  await ensureWaitlistTable(db);
  const rows = (await db
    .prepare("SELECT id, email, source, created_at FROM waitlist_signups ORDER BY created_at ASC, email ASC")
    .all()) as { id: string; email: string; source: string; created_at: string | Date }[];
  return rows.map((r) => ({
    id: String(r.id),
    email: String(r.email),
    source: String(r.source || "landing"),
    createdAt:
      r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || ""),
  }));
}
