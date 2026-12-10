// GET /api/plaid/settings - are Plaid keys saved for this company?
// POST /api/plaid/settings - save the Plaid client_id and Sandbox secret.
// DELETE /api/plaid/settings - remove the saved keys.
// Admin only: Plaid keys are company credentials. The client_id and
// secret are encrypted before they are stored and never returned: GET
// only says whether keys are saved and the last four of the client_id.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { resolveEntity } from "@/lib/ai";
import { plaidTableError } from "@/lib/plaid";
import {
  deletePlaidSettings,
  getPlaidSettingsStatus,
  savePlaidSettings,
} from "@/lib/plaid-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  try {
    return authJson({ ...(await getPlaidSettingsStatus(entity, getDb())), entity });
  } catch (err) {
    return authJson({ error: plaidTableError(err) }, 500);
  }
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const entity = resolveEntity(session, typeof body.entity === "string" ? body.entity : null);
  const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
  const secret = typeof body.secret === "string" ? body.secret.trim() : "";
  if (!clientId) return authJson({ error: "Paste the Plaid client_id." }, 400);
  if (!secret) return authJson({ error: "Paste the Plaid Sandbox secret." }, 400);
  try {
    await savePlaidSettings(entity, { clientId, secret }, getDb());
    return authJson({ ...(await getPlaidSettingsStatus(entity, getDb())), entity });
  } catch (err) {
    return authJson({ error: plaidTableError(err) }, 400);
  }
}

export async function DELETE(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  try {
    await deletePlaidSettings(entity, getDb());
    return authJson({ ok: true, configured: false, entity });
  } catch (err) {
    return authJson({ error: plaidTableError(err) }, 500);
  }
}
