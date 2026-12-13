import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { loadState } from "@/lib/state";
import { ensureProcessCategoryColumns } from "@/lib/process-categories";
import { resolveActingUser } from "@/lib/column-access";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

// Boot payload, filtered for the caller when one is identified (see
// loadState): values in columns the caller may not see are stripped
// before the payload leaves the server. Identity is the Supabase
// session when one exists, else the ?asUser= name, looked up in
// users:users. Unidentified callers get the full payload, the same as
// the page render without a session.
export async function GET(request: Request) {
  const db = getDb();
  const session = await getSessionUser(request);
  const asUser = new URL(request.url).searchParams.get("asUser");
  const caller = await resolveActingUser(db, session, asUser);
  // Existing installs gain the Category column and demo categories on
  // first boot after the update. Idempotent, never overwrites a value.
  await ensureProcessCategoryColumns(db);
  return jsonResponse(await loadState(db, caller ?? undefined));
}
