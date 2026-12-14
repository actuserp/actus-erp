import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { loadState } from "@/lib/state";
import { ensureProcessCategoryColumns } from "@/lib/process-categories";
import { resolveActingUser } from "@/lib/column-access";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

// Boot payload (Batch A P0): session required, company-scoped, and
// column-filtered. A signed-out caller gets 401 and no business
// data. The ?asUser= preview name only narrows column access for a
// signed-in admin preview; it never widens company access.
export async function GET(request: Request) {
  const db = getDb();
  const session = await getSessionUser(request);
  if (!session) return jsonResponse({ error: "Not signed in" }, 401);
  const asUser = new URL(request.url).searchParams.get("asUser");
  const preview = session.role === "Admin" ? await resolveActingUser(db, null, asUser) : null;
  const caller = preview
    ? { ...preview, entities: session.entities, defaultEntity: session.defaultEntity }
    : await resolveActingUser(db, session, null);
  // Existing installs gain the Category column and demo categories on
  // first boot after the update. Idempotent, never overwrites a value.
  await ensureProcessCategoryColumns(db);
  return jsonResponse(await loadState(db, caller ?? undefined));
}
