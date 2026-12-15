// MCP token management, used by the Settings page.
//
// Audit Batch 1: minting a token is a grant, so the handler proves a
// signed-in Active profile, scopes the token to a business that
// profile is assigned to, limits scopes/publish to what the issuer's
// own role holds, and records the issuer as the token owner. The raw
// token is returned once, at creation, and never again; only its
// SHA-256 hash is stored. Listing shows Admins their businesses'
// tokens and everyone else only their own.

import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import {
  createMcpToken,
  listMcpTokens,
  websiteErrorResponse,
  WebsiteHttpError,
} from "@/lib/website";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await getSessionUser(request);
    if (!session) return authJson({ error: "Not signed in" }, 401);
    const tokens = await listMcpTokens(getDb(), {
      role: session.role,
      email: session.email,
      entities: session.entities,
    });
    return Response.json({ tokens });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSessionUser(request);
    if (!session) return authJson({ error: "Not signed in" }, 401);
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new WebsiteHttpError(400, "request body must be JSON.");
    }
    const entity =
      typeof body.entity === "string" && body.entity.trim() ? body.entity.trim() : session.defaultEntity;
    const token = await createMcpToken(getDb(), {
      name: body.name as string,
      scopes: Array.isArray(body.scopes) ? (body.scopes as string[]) : [],
      canPublish: body.canPublish === true,
      entity,
      owner: {
        userId: session.userId,
        name: session.name,
        email: session.email,
        role: session.role,
        entities: session.entities,
      },
    });
    return Response.json({ token }, { status: 201 });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
