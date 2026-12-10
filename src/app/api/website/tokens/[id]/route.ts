// Revoke one MCP token. Local-only management endpoint, like the token
// list/create route. Revoking deletes the row, so the token stops working
// immediately.

import { getDb } from "@/lib/db";
import { revokeMcpToken, websiteErrorResponse } from "@/lib/website";

export const dynamic = "force-dynamic";

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    await revokeMcpToken(getDb(), id);
    return Response.json({ ok: true });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
