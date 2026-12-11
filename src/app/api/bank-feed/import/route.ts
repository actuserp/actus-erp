import { getDb } from "@/lib/db";
import { jsonResponse, localToday } from "@/lib/crm-server";
import { parseCsv } from "@/lib/saved-search";
import { feedTxnJson, parseFeedRow, suggestFeedCategory, type FeedRule, type FeedTxnRow } from "@/lib/bank-feed";

export const dynamic = "force-dynamic";

// Import a bank statement CSV into the feed inbox. The client sends the
// file text plus the bank account the statement belongs to; rows are
// appended as Inbox transactions with a categorization suggestion computed
// here (keyword rules first, then learning from prior manual
// categorizations). Nothing is posted to the ledger: imported rows stay
// unposted, so the books never move on import.
export async function POST(request: Request) {
  const body = (await request.json()) as { csvText?: string; bankAccount?: string };
  if (typeof body.csvText !== "string" || !body.csvText.trim()) {
    return jsonResponse({ error: "csvText required" }, 400);
  }
  const bankAccount = typeof body.bankAccount === "string" && body.bankAccount.trim() ? body.bankAccount.trim() : "Business checking";
  const db = getDb();
  const ruleRows = (await db
    .prepare("SELECT id, keyword, account_id, position FROM bank_feed_rules ORDER BY position ASC")
    .all()) as { id: string; keyword: string; account_id: string; position: number }[];
  const rules: FeedRule[] = ruleRows.map((r) => ({
    id: r.id,
    keyword: r.keyword,
    accountId: r.account_id,
    position: r.position,
  }));
  const history = (await db
    .prepare("SELECT payee, account_id FROM bank_feed_txns WHERE status = 'Accepted' AND account_id IS NOT NULL")
    .all()) as { payee: string; account_id: string }[];
  const parsed = parseCsv(body.csvText);
  if (parsed.length < 2) return jsonResponse({ error: "No data rows in the CSV." }, 400);
  const headers = parsed[0];
  const today = localToday();
  const stamp = Date.now();
  const insert = db.prepare(
    "INSERT INTO bank_feed_txns (id, bank_account, date, payee, description, amount, status, suggested_account, suggested_confidence, suggested_rule_id, suggested_source, account_id, matched_entry, matched_kind, dismissed_match, created_at) VALUES (?, ?, ?, ?, ?, ?, 'Inbox', ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)"
  );
  const created: Record<string, unknown>[] = [];
  let skipped = 0;
  await db.exec("BEGIN");
  try {
    for (const row of parsed.slice(1)) {
      if (!row.some((c) => (c || "").trim())) continue;
      const txn = parseFeedRow(headers, row);
      if (!txn) { skipped++; continue; }
      const suggestion = suggestFeedCategory(
        txn.payee,
        txn.description,
        rules,
        history.map((h) => ({ payee: h.payee, accountId: h.account_id }))
      );
      const id = "bfi" + stamp + "-" + created.length;
      await insert.run(
        id,
        bankAccount,
        txn.date,
        txn.payee,
        txn.description,
        txn.amount,
        suggestion ? suggestion.accountId : null,
        suggestion ? suggestion.confidence : null,
        suggestion ? suggestion.ruleId : null,
        suggestion ? suggestion.source : null,
        today
      );
      created.push(
        feedTxnJson({
          id,
          bank_account: bankAccount,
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
        } as FeedTxnRow)
      );
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  return jsonResponse({ ok: true, imported: created.length, skipped, txns: created });
}
