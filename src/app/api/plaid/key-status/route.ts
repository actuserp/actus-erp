// GET /api/plaid/key-status - is the Plaid encryption key set?
// Any signed-in user: the bank-feeds page needs this to decide whether
// to show the keys form. It reports only whether ACTUS_PLAID_KEY holds
// base64 of exactly 32 bytes, never a key value.
import { authJson, getSessionUser } from "@/lib/auth";
import { getPlaidKeyStatus } from "@/lib/plaid-crypto";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  return authJson(getPlaidKeyStatus());
}
