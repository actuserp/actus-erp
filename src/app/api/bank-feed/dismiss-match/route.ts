import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { feedTxnJson, type FeedTxnRow } from "@/lib/bank-feed";

export const dynamic = "force-dynamic";

// Dismiss a wrong smart-match suggestion (feature f24). The dismissed
// record is remembered on the transaction, so the matcher never suggests
// it again for this transaction; the next-best candidate, if any, takes
// its place. The transaction stays in the inbox.
export async function POST(request: Request) {
  const body = (await request.json()) as { id?: string; entryId?: string };
  if (typeof body.id !== "string" || typeof body.entryId !== "string") {
    return jsonResponse({ error: "id and entryId required" }, 400);
  }
  const db = getDb();
  const row = (await db.prepare("SELECT * FROM bank_feed_txns WHERE id = ?").get(body.id)) as FeedTxnRow | undefined;
  if (!row) return jsonResponse({ error: "unknown transaction" }, 404);
  if (row.status === "Matched") {
    return jsonResponse({ error: "This transaction is already matched." }, 400);
  }
  const dismissed = row.dismissed_match ? row.dismissed_match.split(",") : [];
  if (dismissed.indexOf(body.entryId) === -1) dismissed.push(body.entryId);
  await db.prepare("UPDATE bank_feed_txns SET dismissed_match = ? WHERE id = ?").run(dismissed.join(","), body.id);
  const updated = (await db.prepare("SELECT * FROM bank_feed_txns WHERE id = ?").get(body.id)) as FeedTxnRow;
  return jsonResponse({ ok: true, txn: feedTxnJson(updated) });
}
