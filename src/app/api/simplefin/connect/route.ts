import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { claimAccessUrl, decodeClaimToken } from "@/lib/simplefin";
import { saveConnection } from "@/lib/simplefin-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Connect SimpleFIN: the user pastes a token from the Bridge
// (bridge.simplefin.org/simplefin/create). Actus decodes it to a claim
// URL, claims the Access URL, and stores that URL encrypted. The token
// and the Access URL are never returned or logged: the reply only says
// whether the connection is live.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { token?: unknown; entity?: unknown } | null;
  if (!body || typeof body.token !== "string" || !body.token.trim()) {
    return jsonResponse({ error: "Paste a SimpleFIN token first." }, 400);
  }
  const entity = typeof body.entity === "string" && body.entity.trim() ? body.entity.trim() : "Entity 1";
  let claimUrl: string;
  try {
    claimUrl = decodeClaimToken(body.token);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : "That token is not valid." }, 400);
  }
  let accessUrl: string;
  try {
    accessUrl = await claimAccessUrl(claimUrl);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : "The Bridge could not claim that token." }, 502);
  }
  try {
    await saveConnection(entity, accessUrl, getDb());
  } catch {
    return jsonResponse({ error: "Connected to the Bridge, but the Access URL could not be saved on this computer." }, 500);
  }
  return jsonResponse({ ok: true, connected: true, entity });
}
