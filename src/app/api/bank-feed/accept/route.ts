import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { postFeedTransaction } from "@/lib/bank-feed-posting";

export const dynamic = "force-dynamic";

// Accept a feed transaction's categorization, or override it with a
// different account. Accept with no account takes the suggestion; override
// passes the account the user picked. Accepting POSTS to the ledger
// (Dec 11, 2026, Batch 4): one balanced journal entry, dated at the
// transaction date, in the bank account's entity (see
// src/lib/bank-feed-posting.ts). The entry id is stored on the
// transaction, so accepting the same row twice posts once. A row
// accepted before Batch 4 has no entry and stays unposted.
export async function POST(request: Request) {
  const body = (await request.json()) as { id?: string; accountId?: string | null; entity?: string | null };
  if (typeof body.id !== "string" || !body.id.trim()) {
    return jsonResponse({ error: "id required" }, 400);
  }
  const db = getDb();
  await db.exec("BEGIN");
  try {
    const result = await postFeedTransaction(db, body.id, {
      accountId: typeof body.accountId === "string" ? body.accountId : null,
      entity: typeof body.entity === "string" ? body.entity : null,
    });
    await db.exec("COMMIT");
    return jsonResponse({
      ok: true,
      txn: result.txn,
      alreadyPosted: result.alreadyPosted,
      entryId: result.entryId,
      entryNumber: result.entryNumber,
    });
  } catch (err) {
    await db.exec("ROLLBACK");
    const message = err instanceof Error ? err.message : "Could not file that transaction.";
    if (message === "unknown transaction") return jsonResponse({ error: message }, 404);
    return jsonResponse({ error: message }, 400);
  }
}
