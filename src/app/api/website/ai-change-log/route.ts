// The AI change log: every change an outside AI made to the website,
// newest last as stored. Public read, like the rest of the local app.

import { getDb } from "@/lib/db";
import { listAiChangeLog, requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireWebsiteAdminAuth(getDb(), request, "any");
    return Response.json({ log: await listAiChangeLog(getDb()) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
