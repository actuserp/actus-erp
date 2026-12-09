// SimpleFIN connection storage: one connection per entity, held as an
// encrypted Access URL. The encryption key lives in data/social-token.key
// (mode 0600, gitignored) or ACTUS_SOCIAL_KEY, the same store as the
// social OAuth tokens. Losing the key means reconnecting at the Bridge.
// The Access URL is never logged and never returned from an API route.

import type { ActusDb } from "./db";
import { getDb } from "./db";
import { encryptToken, decryptToken } from "./social-crypto";
import { SIMPLEFIN_MAX_PULLS_PER_DAY } from "./simplefin";

export type SimplefinConnection = {
  id: string;
  entity: string;
  createdAt: string;
  lastSyncAt: string | null;
  lastError: string | null;
  lastPullCount: number;
  pullsToday: number;
  pullsDate: string | null;
};

export function connectionIdFor(entity: string): string {
  return "sf-" + entity.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export async function getConnection(entity: string, db: ActusDb = getDb()): Promise<SimplefinConnection | null> {
  const row = (await db.prepare("SELECT * FROM simplefin_connections WHERE id = ?").get(connectionIdFor(entity))) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    entity: String(row.entity),
    createdAt: String(row.created_at),
    lastSyncAt: row.last_sync_at ? String(row.last_sync_at) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    lastPullCount: Number(row.last_pull_count) || 0,
    pullsToday: Number(row.pulls_today) || 0,
    pullsDate: row.pulls_date ? String(row.pulls_date) : null,
  };
}

/** The decrypted Access URL for an entity, or null when not connected.
 *  Decrypts in memory only; callers must never log or return it. */
export async function getAccessUrl(entity: string, db: ActusDb = getDb()): Promise<string | null> {
  const row = (await db
    .prepare("SELECT encrypted_access_url FROM simplefin_connections WHERE id = ?")
    .get(connectionIdFor(entity))) as { encrypted_access_url: string } | undefined;
  if (!row) return null;
  try {
    return decryptToken(row.encrypted_access_url);
  } catch {
    return null;
  }
}

export async function saveConnection(
  entity: string,
  accessUrl: string,
  db: ActusDb = getDb()
): Promise<SimplefinConnection> {
  const now = new Date().toISOString();
  const id = connectionIdFor(entity);
  await db
    .prepare(
      "INSERT INTO simplefin_connections (id, entity, encrypted_access_url, created_at, last_sync_at, last_error, last_pull_count, pulls_today, pulls_date) " +
        "VALUES (?, ?, ?, ?, NULL, NULL, 0, 0, NULL) " +
        "ON CONFLICT(id) DO UPDATE SET encrypted_access_url = excluded.encrypted_access_url, created_at = excluded.created_at, last_error = NULL"
    )
    .run(id, entity, encryptToken(accessUrl), now);
  const saved = await getConnection(entity, db);
  if (!saved) throw new Error("Could not save the SimpleFIN connection.");
  return saved;
}

export async function deleteConnection(entity: string, db: ActusDb = getDb()): Promise<void> {
  await db.prepare("DELETE FROM simplefin_connections WHERE id = ?").run(connectionIdFor(entity));
}

/** Record a finished sync: pulls today resets on a new calendar day. */
export async function recordSync(
  entity: string,
  pullCount: number,
  error: string | null,
  db: ActusDb = getDb()
): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const existing = await getConnection(entity, db);
  const pullsToday = existing && existing.pullsDate === today ? existing.pullsToday + 1 : 1;
  await db
    .prepare(
      "UPDATE simplefin_connections SET last_sync_at = ?, last_error = ?, last_pull_count = ?, pulls_today = ?, pulls_date = ? WHERE id = ?"
    )
    .run(new Date().toISOString(), error, pullCount, pullsToday, today, connectionIdFor(entity));
}

/** True when another pull today would pass the 24 pulls a day limit. */
export async function pullsRemainingToday(entity: string, db: ActusDb = getDb()): Promise<number> {
  const existing = await getConnection(entity, db);
  if (!existing) return SIMPLEFIN_MAX_PULLS_PER_DAY;
  const today = new Date().toISOString().slice(0, 10);
  if (existing.pullsDate !== today) return SIMPLEFIN_MAX_PULLS_PER_DAY;
  return Math.max(0, SIMPLEFIN_MAX_PULLS_PER_DAY - existing.pullsToday);
}
