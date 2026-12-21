// POST /api/plaid/link-token - mint a short-lived link_token for
// Plaid Link. Body: { entity, update?: true }. Update mode opens Link
// for the already-connected Item (reconnect after ITEM_LOGIN_REQUIRED)
// instead of creating a new one. The link_token is short-lived and
// one-time use; the browser opens Link with it and never sees any
// Plaid key.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { decidePermission } from "@/lib/permission-matrix";
import { resolveEntityStrict } from "@/lib/route-auth";
import { createLinkToken, createPlaidClient, plaidErrorMessage, plaidTableError } from "@/lib/plaid";
import { getPlaidAccessToken, getPlaidConnection, getPlaidSettings } from "@/lib/plaid-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const entity = resolveEntityStrict(session, typeof body.entity === "string" ? body.entity : null);
  if (!entity) return authJson({ error: "You do not have access to that business." }, 403);
  if (!decidePermission({ role: session.role, action: "admin", resource: "integrations", entityAllowed: true }).allowed) {
    return authJson({ error: "Your role cannot do that with this bank connection." }, 403);
  }
  const db = getDb();
  try {
    const settings = await getPlaidSettings(entity, db);
    if (!settings) {
      return authJson({ error: "Plaid keys are not saved yet. Enter the client_id and Sandbox secret first." }, 400);
    }
    const update = body.update === true;
    let accessToken: string | undefined;
    if (update) {
      const conn = await getPlaidConnection(entity, db);
      if (!conn) return authJson({ error: "No bank is connected yet, so there is nothing to reconnect." }, 400);
      accessToken = (await getPlaidAccessToken(entity, db)) || undefined;
      if (!accessToken) {
        return authJson({ error: "The stored Plaid connection could not be read. Disconnect and connect the bank again." }, 400);
      }
    }
    const client = createPlaidClient(settings);
    const linkToken = await createLinkToken(client, { entity, accessToken });
    return authJson({ link_token: linkToken, update });
  } catch (err) {
    const message = plaidErrorMessage(err);
    if (/relation .* does not exist|no such table/i.test(message)) return authJson({ error: plaidTableError(err) }, 500);
    return authJson({ error: message }, 502);
  }
}
