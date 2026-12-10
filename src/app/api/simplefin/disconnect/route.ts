import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { deleteConnection } from "@/lib/simplefin-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Disconnect SimpleFIN for one entity: deletes the stored Access URL
// from this computer. Revoking at the Bridge is the other half: the user
// revokes the Access URL there, and this route removes the local copy.
// Already imported feed rows stay in the inbox.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { entity?: unknown } | null;
  const entity = body && typeof body.entity === "string" && body.entity.trim() ? body.entity.trim() : "Entity 1";
  await deleteConnection(entity, getDb());
  return jsonResponse({ ok: true, connected: false, entity });
}
