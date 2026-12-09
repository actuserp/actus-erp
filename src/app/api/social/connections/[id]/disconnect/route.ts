// Disconnect a social account: delete its stored (encrypted) token row.
// The user can reconnect any time; nothing else is touched.

import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  const result = await db.prepare("DELETE FROM social_connections WHERE id = ?").run(id);
  if (result.changes === 0) {
    return jsonResponse({ error: "Connection not found" }, 404);
  }
  return jsonResponse({ ok: true });
}
