// Plaid transaction sync into the bank-feed inbox (Dec 10, 2026).
//
// Shared by POST /api/plaid/sync (manual Sync now) and the Plaid
// webhook receiver (SYNC_UPDATES_AVAILABLE). It walks
// /transactions/sync from the stored cursor until has_more is false,
// then saves the next cursor so the next sync resumes where this one
// stopped. Added rows go into the same inbox the CSV import and the
// SimpleFIN feed use, with the same categorization suggestions.
// Modified rows update the inbox row in place; removed rows delete
// the inbox row when it is still unposted (an Accepted row is already
// in the ledger flow and is left alone). Nothing is posted to the
// ledger here: imported rows stay unposted until the user accepts
// them (accept posts the entry, Batch 4) or matches them. Rows are
// deduped on the Plaid transaction id, so a second sync never
// imports the same transaction twice. Plaid amounts arrive
// sign-flipped against the feed convention (positive means money
// out); mapPlaidTransactions negates them, so the inbox shows money
// out as negative like every other source.

import type { ActusDb } from "./db";
import { getDb } from "./db";
import { feedTxnJson, suggestFeedCategory, type FeedRule, type FeedTxnRow } from "./bank-feed";
import { localToday } from "./crm-server";
import {
  createPlaidClient,
  fetchPlaidAccounts,
  mapPlaidTransactions,
  plaidErrorMessage,
  syncPlaidTransactions,
  type PlaidAccount,
  type PlaidClientLike,
} from "./plaid";
import {
  getPlaidAccessToken,
  getPlaidConnection,
  getPlaidSettings,
  listPlaidAccounts,
  recordPlaidSync,
  savePlaidAccounts,
} from "./plaid-store";

export type PlaidSyncResult = {
  ok: boolean;
  imported: number;
  updated: number;
  removed: number;
  skipped: number;
  pending: number;
  accounts: PlaidAccount[];
  txns: Record<string, unknown>[];
  error?: string;
};

export async function syncPlaidEntity(
  entity: string,
  db: ActusDb = getDb(),
  clientOverride?: PlaidClientLike
): Promise<PlaidSyncResult> {
  const settings = await getPlaidSettings(entity, db);
  if (!settings) {
    return { ok: false, imported: 0, updated: 0, removed: 0, skipped: 0, pending: 0, accounts: [], txns: [], error: "Plaid keys are not saved yet. Enter the client_id and Sandbox secret first." };
  }
  const conn = await getPlaidConnection(entity, db);
  if (!conn) {
    return { ok: false, imported: 0, updated: 0, removed: 0, skipped: 0, pending: 0, accounts: [], txns: [], error: "No bank is connected yet. Connect a bank with Plaid Link first." };
  }
  const accessToken = await getPlaidAccessToken(entity, db);
  if (!accessToken) {
    await recordPlaidSync(entity, 0, "The stored Plaid connection could not be read. Reconnect the bank.", conn.syncCursor, db);
    return { ok: false, imported: 0, updated: 0, removed: 0, skipped: 0, pending: 0, accounts: [], txns: [], error: "The stored Plaid connection could not be read. Reconnect the bank." };
  }
  const client = clientOverride || createPlaidClient(settings);
  // Refresh the account balances first: transactions/sync carries no
  // balances, and the status page reads the stored snapshot.
  let accounts: PlaidAccount[] = await listPlaidAccounts(entity, db);
  try {
    accounts = await fetchPlaidAccounts(client, accessToken);
    await savePlaidAccounts(entity, accounts, db);
  } catch (err) {
    const message = plaidErrorMessage(err);
    await recordPlaidSync(entity, 0, message, conn.syncCursor, db);
    return { ok: false, imported: 0, updated: 0, removed: 0, skipped: 0, pending: 0, accounts, txns: [], error: message };
  }
  const accountsById = new Map(accounts.map((a) => [a.id, a]));
  const ruleRows = (await db
    .prepare("SELECT id, keyword, account_id, position FROM bank_feed_rules ORDER BY position ASC")
    .all()) as { id: string; keyword: string; account_id: string; position: number }[];
  const rules: FeedRule[] = ruleRows.map((r) => ({ id: r.id, keyword: r.keyword, accountId: r.account_id, position: r.position }));
  const history = (await db
    .prepare("SELECT payee, account_id FROM bank_feed_txns WHERE status = 'Accepted' AND account_id IS NOT NULL")
    .all()) as { payee: string; account_id: string }[];
  await db.exec("ALTER TABLE bank_feed_txns ADD COLUMN IF NOT EXISTS entity TEXT").catch(() => undefined);
  const today = localToday();
  const stamp = Date.now();
  const created: Record<string, unknown>[] = [];
  let imported = 0;
  let updated = 0;
  let removed = 0;
  let skipped = 0;
  let pending = 0;
  let cursor: string | null = conn.syncCursor;
  try {
    let hasMore = true;
    let guard = 0;
    while (hasMore && guard < 20) {
      guard++;
      const page = await syncPlaidTransactions(client, accessToken, cursor);
      cursor = page.nextCursor || null;
      hasMore = page.hasMore;
      const mapped = mapPlaidTransactions(page.added, accountsById);
      const mappedModified = mapPlaidTransactions(page.modified, accountsById);
      await db.exec("BEGIN");
      try {
        for (const txn of mapped) {
          if (!txn.date || !txn.sourceId) { skipped++; continue; }
          const already = (await db.prepare("SELECT id FROM bank_feed_txns WHERE source_id = ?").get(txn.sourceId)) as { id: string } | undefined;
          if (already) { skipped++; continue; }
          if (txn.pending) pending++;
          const suggestion = suggestFeedCategory(
            txn.payee,
            txn.description,
            rules,
            history.map((h) => ({ payee: h.payee, accountId: h.account_id }))
          );
          const id = "bfp" + stamp + "-" + created.length;
          await db
            .prepare(
              "INSERT INTO bank_feed_txns (id, bank_account, date, payee, description, amount, status, suggested_account, suggested_confidence, suggested_rule_id, suggested_source, account_id, matched_entry, matched_kind, dismissed_match, created_at, source_id, source, entity) VALUES (?, ?, ?, ?, ?, ?, 'Inbox', ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, 'plaid', ?)"
            )
            .run(
              id,
              txn.accountName,
              txn.date,
              txn.payee,
              txn.description,
              txn.amount,
              suggestion ? suggestion.accountId : null,
              suggestion ? suggestion.confidence : null,
              suggestion ? suggestion.ruleId : null,
              suggestion ? suggestion.source : null,
              today,
              txn.sourceId,
              entity
            );
          imported++;
          created.push(
            feedTxnJson({
              id,
              bank_account: txn.accountName,
              date: txn.date,
              payee: txn.payee,
              description: txn.description,
              amount: txn.amount,
              status: "Inbox",
              suggested_account: suggestion ? suggestion.accountId : null,
              suggested_confidence: suggestion ? suggestion.confidence : null,
              suggested_rule_id: suggestion ? suggestion.ruleId : null,
              suggested_source: suggestion ? suggestion.source : null,
              account_id: null,
              matched_entry: null,
              matched_kind: null,
              dismissed_match: null,
              posted_entry: null,
              entity,
            } as FeedTxnRow)
          );
        }
        for (const txn of mappedModified) {
          if (!txn.sourceId) continue;
          const existing = (await db
            .prepare("SELECT id, status FROM bank_feed_txns WHERE source_id = ?")
            .get(txn.sourceId)) as { id: string; status: string } | undefined;
          if (!existing) { skipped++; continue; }
          if (txn.pending) pending++;
          await db
            .prepare("UPDATE bank_feed_txns SET date = ?, payee = ?, description = ?, amount = ?, bank_account = ?, entity = COALESCE(entity, ?) WHERE id = ?")
            .run(txn.date, txn.payee, txn.description, txn.amount, txn.accountName, entity, existing.id);
          updated++;
        }
        for (const removedId of page.removedIds) {
          const sourceId = "pl:" + removedId;
          const gone = (await db
            .prepare("DELETE FROM bank_feed_txns WHERE source_id = ? AND status = 'Inbox' RETURNING id")
            .all(sourceId)) as { id: string }[];
          removed += gone.length;
        }
        await db.exec("COMMIT");
      } catch (err) {
        await db.exec("ROLLBACK");
        throw err;
      }
    }
  } catch (err) {
    const message = plaidErrorMessage(err);
    await recordPlaidSync(entity, imported, message, conn.syncCursor, db);
    return { ok: false, imported, updated, removed, skipped, pending, accounts, txns: created, error: message };
  }
  await recordPlaidSync(entity, imported, null, cursor, db);
  return { ok: true, imported, updated, removed, skipped, pending, accounts, txns: created };
}
