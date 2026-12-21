// Pick which Facebook Page a connection posts to. The stored long-lived
// user token is used to fetch /me/accounts; the chosen Page's access token
// is stored encrypted on its own row.

import { getDb } from "@/lib/db";
import { decryptToken, encryptToken } from "@/lib/social-crypto";
import { jsonResponse } from "@/lib/crm-server";
import { isoInSeconds, newConnectionId } from "../../_shared";
import { isResponse, requirePermission } from "@/lib/route-auth";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  // A03 matrix: selecting a Page stores a credential (Admin/Owner).
  const gate = await requirePermission(request, { action: "admin", resource: "integrations" });
  if (isResponse(gate)) return gate;
  const body = (await request.json()) as { connectionId?: string; pageId?: string };
  if (typeof body.connectionId !== "string" || typeof body.pageId !== "string") {
    return jsonResponse({ error: "connectionId and pageId are required" }, 400);
  }
  const db = getDb();
  const row = await db.prepare("SELECT * FROM social_connections WHERE id = ?").get(body.connectionId) as
    | { network: string; author_type: string | null; encrypted_token: string }
    | undefined;
  if (!row || row.network !== "facebook") {
    return jsonResponse({ error: "Facebook connection not found" }, 404);
  }
  let userToken: string;
  try {
    userToken = decryptToken(row.encrypted_token);
  } catch {
    return jsonResponse({ error: "The stored Facebook token could not be decrypted. Reconnect Facebook." }, 400);
  }
  const url = new URL("https://graph.facebook.com/v21.0/me/accounts");
  url.searchParams.set("access_token", userToken);
  const res = await fetch(url);
  const parsed = (await res.json()) as {
    data?: { id: string; name: string; access_token: string }[];
    error?: { message?: string };
  };
  if (!res.ok || parsed.error) {
    return jsonResponse({ error: parsed.error?.message ?? "Facebook could not list your Pages" }, 400);
  }
  const page = (parsed.data ?? []).find((p) => p.id === body.pageId);
  if (!page) {
    return jsonResponse({ error: "That Page was not found on this Facebook account" }, 404);
  }
  const createdAt = new Date().toISOString();
  const existing = await db.prepare("SELECT id FROM social_connections WHERE network = 'facebook' AND page_id = ?").get(page.id) as
    | { id: string }
    | undefined;
  if (existing) {
    await db.prepare("UPDATE social_connections SET encrypted_token = ?, label = ? WHERE id = ?").run(
      encryptToken(page.access_token),
      page.name,
      existing.id
    );
    return jsonResponse({ ok: true, connectionId: existing.id, pageName: page.name });
  }
  const id = newConnectionId("facebook");
  await db.prepare(
    "INSERT INTO social_connections (id, network, label, author_type, author_urn, page_id, encrypted_token, expires_at, created_at) VALUES (?, 'facebook', ?, 'page', NULL, ?, ?, ?, ?)"
  ).run(id, page.name, page.id, encryptToken(page.access_token), isoInSeconds(60 * 24 * 3600), createdAt);
  return jsonResponse({ ok: true, connectionId: id, pageName: page.name });
}
