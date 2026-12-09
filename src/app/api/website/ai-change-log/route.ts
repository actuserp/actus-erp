// The AI change log: every change an outside AI made to the website,
// newest last as stored. Public read, like the rest of the local app.

import { getDb } from "@/lib/db";
import { listAiChangeLog, websiteErrorResponse } from "@/lib/website";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ log: await listAiChangeLog(getDb()) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
