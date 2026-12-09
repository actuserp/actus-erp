import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { SIMPLEFIN_MAX_PULLS_PER_DAY } from "@/lib/simplefin";
import { getConnection, pullsRemainingToday } from "@/lib/simplefin-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Connection health for the bank feeds page. Never returns the Access
// URL or any credential: only whether a connection exists, when it last
// synced, the last error, and how many pulls are left today.
export async function GET(request: Request) {
  const entity = new URL(request.url).searchParams.get("entity") || "Entity 1";
  const db = getDb();
  const conn = await getConnection(entity, db);
  if (!conn) {
    return jsonResponse({
      ok: true,
      connected: false,
      entity,
      lastSyncAt: null,
      lastError: null,
      lastPullCount: 0,
      pullsRemainingToday: SIMPLEFIN_MAX_PULLS_PER_DAY,
    });
  }
  return jsonResponse({
    ok: true,
    connected: true,
    entity: conn.entity,
    lastSyncAt: conn.lastSyncAt,
    lastError: conn.lastError,
    lastPullCount: conn.lastPullCount,
    pullsRemainingToday: await pullsRemainingToday(entity, db),
  });
}
