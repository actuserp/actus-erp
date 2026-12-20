import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import { logAuditExported } from "@/lib/audit";
import { auditEntriesToCsv, auditFilterOptions, listAuditEntries, type AuditFilters } from "@/lib/audit-view";
import { activeEntityFor } from "@/lib/active-entity";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/audit — the audit trail (admin only).
// Query: actor, entity, action, from, to (YYYY-MM-DD), q (search),
// limit (default 200, max 500), offset. Returns the filtered page,
// the total, and the actor/entity values for the filter dropdowns.
//
// Scope (Dec 19, 2026 audit, High 2): with no entity named, results
// cover the active business only, so search never surfaces another
// business's trail entries by default. Cross-business reading is
// explicit: entity=all (the standalone audit page's "All
// businesses" pick) or a named business tag or legal name.
// With ?format=csv the whole filtered list downloads as a CSV file,
// and the download itself is logged in the trail (one row per export).
export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "audit", session.role, session.userId))) {
    return authJson({ error: "The audit log is not visible for your role." }, 403);
  }
  const url = new URL(request.url);
  const entityParam = url.searchParams.get("entity") || "";
  const entityScope = entityParam === "all"
    ? undefined
    : entityParam || (await activeEntityFor(db, session, session));
  const filters: AuditFilters = {
    actor: url.searchParams.get("actor") || undefined,
    entity: entityScope,
    action: url.searchParams.get("action") || undefined,
    from: url.searchParams.get("from") || undefined,
    to: url.searchParams.get("to") || undefined,
    q: url.searchParams.get("q") || undefined,
  };
  if (url.searchParams.get("format") === "csv") {
    const all = await listAuditEntries(db, filters, 5000, 0);
    await logAuditExported(db, session.name);
    return new Response(auditEntriesToCsv(all.entries), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="actus-audit-log.csv"',
      },
    });
  }
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 200) || 200, 1), 500);
  const offset = Math.max(Number(url.searchParams.get("offset") || 0) || 0, 0);
  const { entries, total } = await listAuditEntries(db, filters, limit, offset);
  const options = await auditFilterOptions(db);
  return authJson({ entries, total, limit, offset, actors: options.actors, entities: options.entities, entityScope: entityScope ?? "all" });
}
