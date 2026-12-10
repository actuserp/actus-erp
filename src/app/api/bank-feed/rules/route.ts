import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

// Manage the keyword categorization rules (feature f21). Add takes a
// keyword and the chart-of-accounts id it files under; delete removes a
// rule by id. Rules apply to future imports only: transactions already in
// the inbox keep the suggestion they arrived with.
export async function POST(request: Request) {
  const body = (await request.json()) as { action?: string; id?: string; keyword?: string; accountId?: string };
  if (body.action === "add") {
    if (typeof body.keyword !== "string" || !body.keyword.trim()) {
      return jsonResponse({ error: "keyword required" }, 400);
    }
    if (typeof body.accountId !== "string" || !body.accountId) {
      return jsonResponse({ error: "accountId required" }, 400);
    }
    const db = getDb();
    const known = await db
      .prepare("SELECT id FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts' AND id = ?")
      .get(body.accountId);
    if (!known) return jsonResponse({ error: "unknown account" }, 400);
    const max = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM bank_feed_rules").get()) as { m: number };
    const id = "bfr" + Date.now();
    await db.prepare("INSERT INTO bank_feed_rules (id, keyword, account_id, position) VALUES (?, ?, ?, ?)").run(
      id,
      body.keyword.trim(),
      body.accountId,
      max.m + 1
    );
    return jsonResponse({ ok: true, rule: { id, keyword: body.keyword.trim(), accountId: body.accountId, position: max.m + 1 } });
  }
  if (body.action === "delete") {
    if (typeof body.id !== "string" || !body.id) return jsonResponse({ error: "id required" }, 400);
    const db = getDb();
    const changed = (await db.prepare("DELETE FROM bank_feed_rules WHERE id = ?").run(body.id)).changes;
    if (!changed) return jsonResponse({ error: "unknown rule" }, 404);
    return jsonResponse({ ok: true });
  }
  return jsonResponse({ error: "action must be add or delete" }, 400);
}
