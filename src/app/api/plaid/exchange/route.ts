// POST /api/plaid/exchange - finish a Plaid Link flow. Body:
// { entity, public_token, institution_id?, institution_name? }.
// The public_token is exchanged server-side for a long-lived access
// token and the item_id, which are stored encrypted. The accounts on
// the Item are fetched and saved, so the bank-feeds page can show
// balances without a live call. The access token and item_id are
// never returned to the browser.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { decidePermission } from "@/lib/permission-matrix";
import { resolveEntityStrict } from "@/lib/route-auth";
import {
  createPlaidClient,
  exchangePublicToken,
  fetchPlaidAccounts,
  plaidErrorMessage,
  plaidTableError,
} from "@/lib/plaid";
import { getPlaidSettings, savePlaidAccounts, savePlaidConnection } from "@/lib/plaid-store";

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
  const publicToken = typeof body.public_token === "string" ? body.public_token : "";
  if (!publicToken.trim()) return authJson({ error: "Plaid did not return a token for that bank." }, 400);
  const institutionId = typeof body.institution_id === "string" ? body.institution_id : null;
  const institutionName = typeof body.institution_name === "string" ? body.institution_name : null;
  const db = getDb();
  try {
    const settings = await getPlaidSettings(entity, db);
    if (!settings) {
      return authJson({ error: "Plaid keys are not saved yet. Enter the client_id and Sandbox secret first." }, 400);
    }
    const client = createPlaidClient(settings);
    const { accessToken, itemId } = await exchangePublicToken(client, publicToken);
    await savePlaidConnection(entity, { itemId, institutionId, institutionName, accessToken }, db);
    let accounts: Awaited<ReturnType<typeof fetchPlaidAccounts>> = [];
    try {
      accounts = await fetchPlaidAccounts(client, accessToken);
      await savePlaidAccounts(entity, accounts, db);
    } catch {
      // The bank is connected even if the first accounts fetch fails;
      // Sync now refreshes the accounts.
      accounts = [];
    }
    return authJson({ ok: true, item_id: itemId, institution: institutionName, accounts });
  } catch (err) {
    const message = plaidErrorMessage(err);
    if (/relation .* does not exist|no such table/i.test(message)) return authJson({ error: plaidTableError(err) }, 500);
    return authJson({ error: message }, 502);
  }
}
