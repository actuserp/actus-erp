import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { deleteConnection } from "@/lib/simplefin-store";
import { isResponse, requireBusinessSession } from "@/lib/route-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Disconnect SimpleFIN for one entity: deletes the stored Access URL
// from this computer. Revoking at the Bridge is the other half: the user
// revokes the Access URL there, and this route removes the local copy.
// Already imported feed rows stay in the inbox.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { entity?: unknown } | null;
  const gate = await requireBusinessSession(request, body && typeof body.entity === "string" ? body.entity : null, ["Admin"]);
  if (isResponse(gate)) return gate;
  const entity = gate.entity;
  await deleteConnection(entity, getDb());
  return jsonResponse({ ok: true, connected: false, entity });
}
