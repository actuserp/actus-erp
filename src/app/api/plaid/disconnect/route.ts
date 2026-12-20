// POST /api/plaid/disconnect - remove the bank at Plaid and delete
// the stored connection. Body: { entity }. The Item is removed at
// Plaid first (best effort: when Plaid already dropped the Item, the
// local delete still runs), then the stored access token, cursor, and
// accounts are deleted. The Plaid keys in Settings stay: disconnecting
// a bank is not the same as removing the Plaid account.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { decidePermission } from "@/lib/permission-matrix";
import { resolveEntityStrict } from "@/lib/route-auth";
import { createPlaidClient, plaidTableError, removePlaidItem } from "@/lib/plaid";
import { deletePlaidConnection, getPlaidAccessToken, getPlaidConnection, getPlaidSettings } from "@/lib/plaid-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Record<string, unknown> | null;
  try {
    body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  } catch {
    body = null;
  }
  const entity = resolveEntityStrict(session, body && typeof body.entity === "string" ? body.entity : null);
  if (!entity) return authJson({ error: "You do not have access to that business." }, 403);
  if (!decidePermission({ role: session.role, action: "admin", resource: "integrations", entityAllowed: true }).allowed) {
    return authJson({ error: "Your role cannot do that with this bank connection." }, 403);
  }
  const db = getDb();
  try {
    const conn = await getPlaidConnection(entity, db);
    if (!conn) return authJson({ ok: true, connected: false, entity });
    const settings = await getPlaidSettings(entity, db);
    const accessToken = await getPlaidAccessToken(entity, db);
    if (settings && accessToken) {
      try {
        await removePlaidItem(createPlaidClient(settings), accessToken);
      } catch {
        // Plaid already dropped the Item (or cannot be reached). The
        // local token is deleted below either way.
      }
    }
    await deletePlaidConnection(entity, db);
    return authJson({ ok: true, connected: false, entity });
  } catch (err) {
    return authJson({ error: plaidTableError(err) }, 500);
  }
}
