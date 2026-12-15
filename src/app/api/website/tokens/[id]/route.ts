// Revoke one MCP token. Audit Batch 1: only the token owner, or an
// Admin assigned to the token's business, may revoke it. Revoking
// deletes the row, so the token stops working immediately.

import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { revokeMcpToken, websiteErrorResponse } from "@/lib/website";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSessionUser(request);
    if (!session) return authJson({ error: "Not signed in" }, 401);
    const { id } = await params;
    await revokeMcpToken(getDb(), id, {
      role: session.role,
      email: session.email,
      entities: session.entities,
    });
    return Response.json({ ok: true });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
