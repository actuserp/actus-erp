// Plaid connection storage: one set of Plaid keys and one bank Item
// per entity. The client_id, Sandbox secret, and Item access token are
// held ENCRYPTED (see src/lib/plaid-crypto.ts, key ACTUS_PLAID_KEY).
// Losing the key means re-entering the Plaid keys and reconnecting
// each bank. No credential is ever logged and no route ever returns
// one: the settings route returns only whether keys are saved and the
// last four of the client_id, and the status route returns only
// whether a bank is connected, the bank name, and the last sync.
//
// Plaid tables are deliberately NOT in the backup (see src/lib/backup.ts):
// a restore never carries keys, and the account snapshot is
// re-fetchable from Plaid once the bank is reconnected, so a restore
// leaves Plaid empty and the owner reconnects.

import type { ActusDb } from "./db";
import { getDb } from "./db";
import { decryptPlaidSecret, encryptPlaidSecret } from "./plaid-crypto";
import type { PlaidAccount, PlaidCredentials } from "./plaid";

export type PlaidSettingsStatus = {
  configured: boolean;
  clientIdLast4: string | null;
  updatedAt: string | null;
};

export type PlaidConnection = {
  id: string;
  entity: string;
  itemId: string;
  institutionId: string | null;
  institutionName: string | null;
  createdAt: string;
  lastSyncAt: string | null;
  lastError: string | null;
  lastPullCount: number;
  syncCursor: string | null;
};

function slug(entity: string): string {
  return entity.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export function plaidSettingsIdFor(entity: string): string {
  return "pls-" + slug(entity);
}

export function plaidConnectionIdFor(entity: string): string {
  return "pl-" + slug(entity);
}

/** The decrypted Plaid keys for an entity, or null when not saved.
 *  Decrypts in memory only; callers must never log or return it. */
export async function getPlaidSettings(
  entity: string,
  db: ActusDb = getDb()
): Promise<PlaidCredentials | null> {
  const row = (await db
    .prepare("SELECT encrypted_client_id, encrypted_secret FROM plaid_settings WHERE id = ?")
    .get(plaidSettingsIdFor(entity))) as
    | { encrypted_client_id: string; encrypted_secret: string }
    | undefined;
  if (!row) return null;
  try {
    return {
      clientId: decryptPlaidSecret(row.encrypted_client_id),
      secret: decryptPlaidSecret(row.encrypted_secret),
    };
  } catch {
    return null;
  }
}

export async function getPlaidSettingsStatus(
  entity: string,
  db: ActusDb = getDb()
): Promise<PlaidSettingsStatus> {
  const row = (await db
    .prepare("SELECT encrypted_client_id, updated_at FROM plaid_settings WHERE id = ?")
    .get(plaidSettingsIdFor(entity))) as
    | { encrypted_client_id: string; updated_at: string }
    | undefined;
  if (!row) return { configured: false, clientIdLast4: null, updatedAt: null };
  let clientIdLast4: string | null = null;
  try {
    const clientId = decryptPlaidSecret(row.encrypted_client_id);
    clientIdLast4 = clientId.length >= 4 ? clientId.slice(-4) : null;
  } catch {
    clientIdLast4 = null;
  }
  return { configured: true, clientIdLast4, updatedAt: String(row.updated_at) };
}

export async function savePlaidSettings(
  entity: string,
  credentials: PlaidCredentials,
  db: ActusDb = getDb()
): Promise<void> {
  const now = new Date().toISOString();
  const id = plaidSettingsIdFor(entity);
  await db
    .prepare(
      "INSERT INTO plaid_settings (id, entity, encrypted_client_id, encrypted_secret, updated_at) " +
        "VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET encrypted_client_id = excluded.encrypted_client_id, encrypted_secret = excluded.encrypted_secret, updated_at = excluded.updated_at"
    )
    .run(id, entity, encryptPlaidSecret(credentials.clientId), encryptPlaidSecret(credentials.secret), now);
}

export async function deletePlaidSettings(entity: string, db: ActusDb = getDb()): Promise<void> {
  await db.prepare("DELETE FROM plaid_settings WHERE id = ?").run(plaidSettingsIdFor(entity));
}

export async function getPlaidConnection(
  entity: string,
  db: ActusDb = getDb()
): Promise<PlaidConnection | null> {
  const row = (await db.prepare("SELECT * FROM plaid_connections WHERE id = ?").get(plaidConnectionIdFor(entity))) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    entity: String(row.entity),
    itemId: String(row.item_id),
    institutionId: row.institution_id ? String(row.institution_id) : null,
    institutionName: row.institution_name ? String(row.institution_name) : null,
    createdAt: String(row.created_at),
    lastSyncAt: row.last_sync_at ? String(row.last_sync_at) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    lastPullCount: Number(row.last_pull_count) || 0,
    syncCursor: row.sync_cursor ? String(row.sync_cursor) : null,
  };
}

/** The decrypted access token for an entity, or null when not
 *  connected. Decrypts in memory only; callers must never log or
 *  return it. */
export async function getPlaidAccessToken(
  entity: string,
  db: ActusDb = getDb()
): Promise<string | null> {
  const row = (await db
    .prepare("SELECT encrypted_access_token FROM plaid_connections WHERE id = ?")
    .get(plaidConnectionIdFor(entity))) as { encrypted_access_token: string } | undefined;
  if (!row) return null;
  try {
    return decryptPlaidSecret(row.encrypted_access_token);
  } catch {
    return null;
  }
}

/** The connection that owns an Item id, for webhook routing. The
 *  item_id is only a lookup key: the webhook signature still has to
 *  verify before anything is trusted. */
export async function getPlaidConnectionByItem(
  itemId: string,
  db: ActusDb = getDb()
): Promise<PlaidConnection | null> {
  const row = (await db.prepare("SELECT * FROM plaid_connections WHERE item_id = ?").get(itemId)) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    entity: String(row.entity),
    itemId: String(row.item_id),
    institutionId: row.institution_id ? String(row.institution_id) : null,
    institutionName: row.institution_name ? String(row.institution_name) : null,
    createdAt: String(row.created_at),
    lastSyncAt: row.last_sync_at ? String(row.last_sync_at) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    lastPullCount: Number(row.last_pull_count) || 0,
    syncCursor: row.sync_cursor ? String(row.sync_cursor) : null,
  };
}

export async function savePlaidConnection(
  entity: string,
  opts: { itemId: string; institutionId?: string | null; institutionName?: string | null; accessToken: string },
  db: ActusDb = getDb()
): Promise<PlaidConnection> {
  const now = new Date().toISOString();
  const id = plaidConnectionIdFor(entity);
  await db
    .prepare(
      "INSERT INTO plaid_connections (id, entity, item_id, institution_id, institution_name, encrypted_access_token, sync_cursor, created_at, last_sync_at, last_error, last_pull_count, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, 0, ?) " +
        "ON CONFLICT(id) DO UPDATE SET item_id = excluded.item_id, institution_id = excluded.institution_id, institution_name = excluded.institution_name, encrypted_access_token = excluded.encrypted_access_token, sync_cursor = NULL, last_error = NULL, updated_at = excluded.updated_at"
    )
    .run(
      id,
      entity,
      opts.itemId,
      opts.institutionId || null,
      opts.institutionName || null,
      encryptPlaidSecret(opts.accessToken),
      now,
      now
    );
  const saved = await getPlaidConnection(entity, db);
  if (!saved) throw new Error("Could not save the Plaid connection.");
  return saved;
}

export async function deletePlaidConnection(entity: string, db: ActusDb = getDb()): Promise<void> {
  await db.prepare("DELETE FROM plaid_connections WHERE id = ?").run(plaidConnectionIdFor(entity));
  await db.prepare("DELETE FROM plaid_accounts WHERE entity = ?").run(entity);
}

/** Record a finished sync: the cursor is what the next sync resumes
 *  from, so it is only saved on a clean run. */
export async function recordPlaidSync(
  entity: string,
  pullCount: number,
  error: string | null,
  cursor: string | null,
  db: ActusDb = getDb()
): Promise<void> {
  await db
    .prepare(
      "UPDATE plaid_connections SET last_sync_at = ?, last_error = ?, last_pull_count = ?, sync_cursor = ?, updated_at = ? WHERE id = ?"
    )
    .run(new Date().toISOString(), error, pullCount, cursor, new Date().toISOString(), plaidConnectionIdFor(entity));
}

export async function recordPlaidError(entity: string, error: string, db: ActusDb = getDb()): Promise<void> {
  await db
    .prepare("UPDATE plaid_connections SET last_error = ?, updated_at = ? WHERE id = ?")
    .run(error, new Date().toISOString(), plaidConnectionIdFor(entity));
}

export async function savePlaidAccounts(
  entity: string,
  accounts: PlaidAccount[],
  db: ActusDb = getDb()
): Promise<void> {
  const now = new Date().toISOString();
  await db.exec("BEGIN");
  try {
    await db.prepare("DELETE FROM plaid_accounts WHERE entity = ?").run(entity);
    for (const a of accounts) {
      await db
        .prepare(
          "INSERT INTO plaid_accounts (id, entity, plaid_account_id, name, mask, type, subtype, balance_current, balance_available, currency, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .run(
          "pla-" + slug(entity) + "-" + a.id,
          entity,
          a.id,
          a.name,
          a.mask,
          a.type,
          a.subtype,
          a.balanceCurrent,
          a.balanceAvailable,
          a.currency,
          now
        );
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
}

export async function listPlaidAccounts(entity: string, db: ActusDb = getDb()): Promise<PlaidAccount[]> {
  const rows = (await db
    .prepare(
      "SELECT plaid_account_id, name, mask, type, subtype, balance_current, balance_available, currency FROM plaid_accounts WHERE entity = ? ORDER BY name ASC"
    )
    .all(entity)) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.plaid_account_id),
    name: String(r.name),
    mask: r.mask ? String(r.mask) : null,
    type: String(r.type || ""),
    subtype: r.subtype ? String(r.subtype) : null,
    balanceCurrent: typeof r.balance_current === "number" ? r.balance_current : null,
    balanceAvailable: typeof r.balance_available === "number" ? r.balance_available : null,
    currency: r.currency ? String(r.currency) : null,
  }));
}
