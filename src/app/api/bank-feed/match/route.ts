import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { feedTxnJson, type FeedTxnRow } from "@/lib/bank-feed";

export const dynamic = "force-dynamic";

// Confirm a smart match (feature f24): link a feed transaction to the
// journal entry, invoice, or payment the matcher suggested. The
// transaction leaves the inbox as Matched and records which record it
// matched, so the reconciliation page can treat it as accounted for.
// Confirming does not post anything: the matched record is already in the
// books, the bank transaction is just the other side of it.
export async function POST(request: Request) {
  const body = (await request.json()) as { id?: string; entryId?: string; kind?: string };
  if (typeof body.id !== "string" || typeof body.entryId !== "string" || typeof body.kind !== "string") {
    return jsonResponse({ error: "id, entryId and kind required" }, 400);
  }
  if (body.kind !== "journal-entry" && body.kind !== "invoice" && body.kind !== "payment") {
    return jsonResponse({ error: "kind must be journal-entry, invoice or payment" }, 400);
  }
  const db = getDb();
  const row = (await db.prepare("SELECT * FROM bank_feed_txns WHERE id = ?").get(body.id)) as FeedTxnRow | undefined;
  if (!row) return jsonResponse({ error: "unknown transaction" }, 404);
  if (row.status === "Matched") {
    return jsonResponse({ error: "This transaction is already matched." }, 400);
  }
  // The matched record must exist, in the right table for its kind.
  const table =
    body.kind === "journal-entry"
      ? "accounting:journal-entries"
      : body.kind === "invoice"
        ? "accounting:invoices-and-payments"
        : "accounting:payments";
  const known = await db.prepare("SELECT id FROM seed_rows WHERE db_key = ? AND id = ?").get(table, body.entryId);
  if (!known) return jsonResponse({ error: "unknown matched record" }, 404);
  await db.prepare("UPDATE bank_feed_txns SET status = 'Matched', matched_entry = ?, matched_kind = ? WHERE id = ?").run(
    body.entryId,
    body.kind,
    body.id
  );
  const updated = (await db.prepare("SELECT * FROM bank_feed_txns WHERE id = ?").get(body.id)) as FeedTxnRow;
  return jsonResponse({ ok: true, txn: feedTxnJson(updated) });
}
