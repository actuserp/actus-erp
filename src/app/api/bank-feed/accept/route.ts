import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { feedTxnJson, type FeedTxnRow } from "@/lib/bank-feed";

export const dynamic = "force-dynamic";

// Accept a feed transaction's categorization, or override it with a
// different account. Accept with no account takes the suggestion; override
// passes the account the user picked. The transaction is marked Accepted
// with the account it was filed under, which is also what the suggestion
// engine learns from on the next import. Accepting does NOT post a journal
// entry: v1 records the categorization decision only, so accepting never
// moves the books.
export async function POST(request: Request) {
  const body = (await request.json()) as { id?: string; accountId?: string | null };
  if (typeof body.id !== "string" || !body.id.trim()) {
    return jsonResponse({ error: "id required" }, 400);
  }
  const db = getDb();
  const row = (await db.prepare("SELECT * FROM bank_feed_txns WHERE id = ?").get(body.id)) as FeedTxnRow | undefined;
  if (!row) return jsonResponse({ error: "unknown transaction" }, 404);
  if (row.status === "Matched") {
    return jsonResponse({ error: "This transaction is already matched to the books." }, 400);
  }
  const accountId =
    typeof body.accountId === "string" && body.accountId ? body.accountId : row.suggested_account;
  if (!accountId) {
    return jsonResponse({ error: "Pick an account first: this transaction has no suggested category." }, 400);
  }
  const known = await db.prepare("SELECT id FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts' AND id = ?").get(accountId);
  if (!known) return jsonResponse({ error: "unknown account" }, 400);
  await db.prepare("UPDATE bank_feed_txns SET status = 'Accepted', account_id = ? WHERE id = ?").run(accountId, body.id);
  const updated = (await db.prepare("SELECT * FROM bank_feed_txns WHERE id = ?").get(body.id)) as FeedTxnRow;
  return jsonResponse({ ok: true, txn: feedTxnJson(updated) });
}
