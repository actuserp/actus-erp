import { getDb } from "@/lib/db";
import { jsonResponse, localToday } from "@/lib/crm-server";
import {
  SIMPLEFIN_MAX_PULLS_PER_DAY,
  SIMPLEFIN_MIN_SYNC_INTERVAL_MS,
  clampRange,
  fetchSimplefinAccounts,
  mapAccountSet,
} from "@/lib/simplefin";
import { getAccessUrl, getConnection, pullsRemainingToday, recordSync } from "@/lib/simplefin-store";
import { feedTxnJson, suggestFeedCategory, type FeedRule, type FeedTxnRow } from "@/lib/bank-feed";
import { authJson } from "@/lib/auth";
import { isResponse, requireBusinessSession } from "@/lib/route-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Sync now (manual only, no scheduled sync): pull the last 30 days from
// SimpleFIN, 90 days at most, and drop new rows into the same feed inbox
// the CSV import uses, with the same categorization suggestions. Rows
// are deduped on the SimpleFIN transaction id, so a second sync never
// imports the same transaction twice. Nothing is posted to the ledger:
// imported rows stay unposted until the user accepts or matches them.
// Limits: at most 24 pulls a day, at least an hour between pulls unless
// forced, and a 403 means the Bridge revoked the connection.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    entity?: unknown;
    startDate?: unknown;
    endDate?: unknown;
    force?: unknown;
  } | null;
  const gate = await requireBusinessSession(request, body && typeof body.entity === "string" ? body.entity : null);
  if (isResponse(gate)) return gate;
  if (gate.session.role === "Viewer" || gate.session.role === "Contractor") {
    return authJson({ error: "Your role can read bank feeds. Ask an Admin, Manager, or Staff teammate to sync." }, 403);
  }
  const entity = gate.entity;
  const db = getDb();
  const conn = await getConnection(entity, db);
  if (!conn) return jsonResponse({ error: "SimpleFIN is not connected yet. Paste a token from the Bridge first." }, 400);
  if ((await pullsRemainingToday(entity, db)) <= 0) {
    return jsonResponse(
      { error: "SimpleFIN allows at most " + SIMPLEFIN_MAX_PULLS_PER_DAY + " pulls a day. Try again tomorrow." },
      429
    );
  }
  if (!body?.force && conn.lastSyncAt) {
    const gap = Date.now() - new Date(conn.lastSyncAt).getTime();
    if (gap < SIMPLEFIN_MIN_SYNC_INTERVAL_MS) {
      return jsonResponse(
        { error: "SimpleFIN was synced less than an hour ago. Data refreshes about daily; try again later, or sync again to force it." },
        429
      );
    }
  }
  const accessUrl = await getAccessUrl(entity, db);
  if (!accessUrl) {
    await recordSync(entity, 0, "The stored Access URL could not be read. Reconnect with a fresh token.", db);
    return jsonResponse({ error: "The stored SimpleFIN connection could not be read. Reconnect with a fresh token." }, 400);
  }
  const startDate = typeof body?.startDate === "string" ? body.startDate : undefined;
  const endDate = typeof body?.endDate === "string" ? body.endDate : undefined;
  const range = clampRange(startDate, endDate);
  let set;
  try {
    set = await fetchSimplefinAccounts(accessUrl, { startDate, endDate });
  } catch (err) {
    const message = err instanceof Error ? err.message : "SimpleFIN sync failed.";
    await recordSync(entity, 0, message, db);
    return jsonResponse({ error: message }, 502);
  }
  const mapped = mapAccountSet(set);
  const ruleRows = (await db
    .prepare("SELECT id, keyword, account_id, position FROM bank_feed_rules ORDER BY position ASC")
    .all()) as { id: string; keyword: string; account_id: string; position: number }[];
  const rules: FeedRule[] = ruleRows.map((r) => ({ id: r.id, keyword: r.keyword, accountId: r.account_id, position: r.position }));
  const history = (await db
    .prepare("SELECT payee, account_id FROM bank_feed_txns WHERE status = 'Accepted' AND account_id IS NOT NULL AND (entity = ? OR entity IS NULL)")
    .all(entity)) as { payee: string; account_id: string }[];
  const today = localToday();
  const stamp = Date.now();
  const created: Record<string, unknown>[] = [];
  let skipped = 0;
  let pending = 0;
  const insert = db.prepare(
    "INSERT INTO bank_feed_txns (id, bank_account, date, payee, description, amount, status, suggested_account, suggested_confidence, suggested_rule_id, suggested_source, account_id, matched_entry, matched_kind, dismissed_match, created_at, source_id, source, entity) VALUES (?, ?, ?, ?, ?, ?, 'Inbox', ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, 'simplefin', ?)"
  );
  await db.exec("BEGIN");
  try {
    for (const txn of mapped) {
      if (!txn.date || !txn.sourceId) { skipped++; continue; }
      const already = (await db.prepare("SELECT id FROM bank_feed_txns WHERE source_id = ? AND (entity = ? OR entity IS NULL)").get(txn.sourceId, entity)) as { id: string } | undefined;
      if (already) { skipped++; continue; }
      if (txn.pending) pending++;
      const description = txn.pending ? txn.description + " (pending)" : txn.description;
      const suggestion = suggestFeedCategory(
        txn.payee,
        description,
        rules,
        history.map((h) => ({ payee: h.payee, accountId: h.account_id }))
      );
      const id = "bfs" + stamp + "-" + created.length;
      await insert.run(
        id,
        txn.accountName,
        txn.date,
        txn.payee,
        description,
        txn.amount,
        suggestion ? suggestion.accountId : null,
        suggestion ? suggestion.confidence : null,
        suggestion ? suggestion.ruleId : null,
        suggestion ? suggestion.source : null,
        today,
        txn.sourceId,
        entity
      );
      created.push(
        feedTxnJson({
          id,
          bank_account: txn.accountName,
          date: txn.date,
          payee: txn.payee,
          description,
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
        } as FeedTxnRow)
      );
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  await recordSync(entity, created.length, null, db);
  return jsonResponse({
    ok: true,
    imported: created.length,
    skipped,
    pending,
    accounts: (set.accounts || []).map((a) => ({ id: a.id, name: a.name, balance: a.balance, currency: a.currency })),
    range: { start: range.start, end: range.end },
    txns: created,
  });
}
