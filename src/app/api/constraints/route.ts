// GET /api/constraints — the constraint finder analysis (Dec 10, 2026).
//
// Any signed-in Active user, but only when the Constraints tab is
// visible to them: the owner can hide it per role or per user in the
// visibility settings, and a hidden tab answers 403 here too, so the
// analysis is never reachable by typing the URL. Returns the
// supply/demand verdict, the funnel stages, the bottleneck, the
// rules-based prescriptions, and what the verdict was measured from.
// The verdict comes from real ERP data only; when the data cannot
// support a call the verdict is "unknown" and the reason says what
// is missing.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { analyzeConstraints, resolveConstraintEntity } from "@/lib/constraints";
import { ensureProcessCategoryColumns } from "@/lib/process-categories";
import { isItemVisible } from "@/lib/visibility";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  // The active entity is the ERP switcher pick, stored in the browser
  // and sent as ?entity=. It is validated against the entities this
  // user may access; anything else falls back to the default entity.
  const entity = resolveConstraintEntity(session, new URL(request.url).searchParams.get("entity"));
  const visible = await isItemVisible(db, entity, "constraints", session.role, session.userId);
  if (!visible) return authJson({ error: "Constraints is not visible for your role." }, 403);
  try {
    await ensureProcessCategoryColumns(db);
    const analysis = await analyzeConstraints(db, entity);
    // Business name for display; the tag stays internal.
    let entityName = "";
    try {
      const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'").all()) as { cells: string }[];
      for (const r of rows) {
        const cells = JSON.parse(r.cells) as unknown[];
        if (String(cells[1] ?? "") === entity) entityName = String(cells[2] ?? "");
      }
    } catch { /* name is display only */ }
    return authJson({ ...analysis, entity, entityName });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not read the business data." }, 502);
  }
}
