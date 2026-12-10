// POST /api/plaid/sync - manual Sync now. Body: { entity }.
// Walks /transactions/sync from the stored cursor and drops new rows
// into the bank-feed inbox, with the same categorization suggestions
// as a CSV import. See src/lib/plaid-sync.ts for the loop.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { resolveEntity } from "@/lib/ai";
import { plaidTableError } from "@/lib/plaid";
import { syncPlaidEntity } from "@/lib/plaid-sync";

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
  const entity = resolveEntity(session, body && typeof body.entity === "string" ? body.entity : null);
  try {
    const result = await syncPlaidEntity(entity, getDb());
    if (!result.ok) return authJson({ error: result.error || "Plaid sync failed." }, 502);
    return authJson(result);
  } catch (err) {
    return authJson({ error: plaidTableError(err) }, 500);
  }
}
