// MCP token management, used by the Settings page.
// No Bearer token is needed here: this is the local-only management
// endpoint (same trust boundary as the rest of the app, which has no
// sign-in until module 11). The raw token is returned once, at creation,
// and never again; only its SHA-256 hash is stored.

import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  createMcpToken,
  listMcpTokens,
  websiteErrorResponse,
  WebsiteHttpError,
} from "@/lib/website";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    // Display fields only; the hash column is never sent to the client.
    return Response.json({ tokens: await listMcpTokens(getDb()) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new WebsiteHttpError(400, "request body must be JSON.");
    }
    const session = await getSessionUser(request).catch(() => null);
    const token = await createMcpToken(getDb(), {
      name: body.name as string,
      scopes: Array.isArray(body.scopes) ? (body.scopes as string[]) : [],
      canPublish: body.canPublish === true,
      entity: typeof body.entity === "string" && body.entity ? body.entity : session?.defaultEntity ?? "",
    });
    // The raw token rides in this one response. Show it once and store it
    // somewhere safe: it cannot be recovered from Actus afterwards.
    return Response.json({ token }, { status: 201 });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
