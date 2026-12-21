// Disconnect a social account: delete its stored (encrypted) token row.
// The user can reconnect any time; nothing else is touched.

import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { isResponse, requirePermission } from "@/lib/route-auth";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  // A03 matrix: disconnecting deletes a stored credential, so it
  // is an integrations delete (Admin or Owner), not any session.
  const gate = await requirePermission(request, { action: "delete", resource: "integrations" });
  if (isResponse(gate)) return gate;
  const { id } = await params;
  const db = getDb();
  const result = await db.prepare("DELETE FROM social_connections WHERE id = ?").run(id);
  if (result.changes === 0) {
    return jsonResponse({ error: "Connection not found" }, 404);
  }
  return jsonResponse({ ok: true });
}
