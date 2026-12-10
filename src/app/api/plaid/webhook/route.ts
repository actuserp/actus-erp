// POST /api/plaid/webhook - Plaid webhook receiver. Public by
// design: Plaid cannot hold a Supabase session, so the middleware
// exempts this route and the Plaid-Verification signature is the
// credential instead. Nothing runs until the signature verifies:
// the JWT must be ES256, the key must match the kid, the iat must be
// within 5 minutes, and the body hash must match the raw body. An
// unverified webhook gets a 401 and runs nothing.
//
// The Item id in the payload picks which entity's Plaid keys verify
// the signature. The id is only a lookup key: the cryptographic
// check still gates everything, and an unknown Item id gets a 401.
//
// Handled webhooks:
//   TRANSACTIONS SYNC_UPDATES_AVAILABLE - run a sync for that entity.
//   ITEM ERROR with ITEM_LOGIN_REQUIRED - record the error so the
//     bank-feeds page offers a reconnect.
// Everything else is acknowledged and ignored. Plaid retries a
// non-2xx, so the route answers 200 as soon as the sync is queued;
// the sync itself runs before the reply returns here, which is fast
// enough for a cursor sync, and a failure is recorded on the
// connection rather than retried by Plaid.
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import {
  createPlaidClient,
  fetchVerificationKey,
  verifyPlaidWebhook,
  type PlaidJwk,
} from "@/lib/plaid";
import {
  getPlaidConnectionByItem,
  getPlaidSettings,
  recordPlaidError,
} from "@/lib/plaid-store";
import { syncPlaidEntity } from "@/lib/plaid-sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Verification keys rotate, so cache them by kid in memory. A key is
// refetched when its kid is unseen or its expired_at has passed.
const keyCache = new Map<string, { key: PlaidJwk; fetchedAt: number }>();

export async function POST(request: Request) {
  const rawBody = await request.text();
  const verification = request.headers.get("plaid-verification");
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  const itemId = typeof payload.item_id === "string" ? payload.item_id : "";
  const db = getDb();
  const conn = itemId ? await getPlaidConnectionByItem(itemId, db).catch(() => null) : null;
  if (!conn) return jsonResponse({ error: "Unknown Item." }, 401);
  const settings = await getPlaidSettings(conn.entity, db).catch(() => null);
  if (!settings) return jsonResponse({ error: "Plaid keys are not saved for that company." }, 401);
  const client = createPlaidClient(settings);
  const fetchKey = async (keyId: string): Promise<PlaidJwk> => {
    const cached = keyCache.get(keyId);
    const now = Math.floor(Date.now() / 1000);
    if (cached && !(cached.key.expired_at && cached.key.expired_at <= now)) return cached.key;
    const key = await fetchVerificationKey(client, keyId);
    keyCache.set(keyId, { key, fetchedAt: now });
    return key;
  };
  let claims;
  try {
    claims = await verifyPlaidWebhook(rawBody, verification, fetchKey);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : "Webhook verification failed." }, 401);
  }
  const webhookType = typeof payload.webhook_type === "string" ? payload.webhook_type : claims.webhook_type;
  const webhookCode = typeof payload.webhook_code === "string" ? payload.webhook_code : claims.webhook_code;
  if (webhookType === "TRANSACTIONS" && webhookCode === "SYNC_UPDATES_AVAILABLE") {
    const result = await syncPlaidEntity(conn.entity, db);
    if (!result.ok) {
      return jsonResponse({ ok: true, synced: false, error: result.error || "Sync failed." });
    }
    return jsonResponse({ ok: true, synced: true, imported: result.imported });
  }
  if (webhookType === "ITEM" && webhookCode === "ERROR") {
    const error = payload.error as Record<string, unknown> | undefined;
    const code = error && typeof error.error_code === "string" ? error.error_code : "ITEM_ERROR";
    const message = error && typeof error.error_message === "string" ? error.error_message : "";
    await recordPlaidError(conn.entity, code + (message ? ": " + message : ""), db).catch(() => null);
    return jsonResponse({ ok: true, recorded: true });
  }
  return jsonResponse({ ok: true, ignored: true });
}
