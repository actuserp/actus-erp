import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { runHealthChecks } from "@/lib/health";
import { isItemVisible } from "@/lib/visibility";
import { buildVersionLabel, readBuildVersion } from "@/lib/version";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/health — system health report (admin only).
// Returns { ok, checkedAt, checks: [{ id, label, status, detail }] }.
// The report is read-only: it never migrates, seeds, or repairs
// anything. Non-admins get 403 and signed-out callers 401; the page at
// /health shows the sign-in message in those cases instead of data.
// (Middleware also gates this route on a valid Supabase session, so an
// install whose Auth is not configured answers 401 before this route
// runs; the auth check in the report covers the configured-but-
// unreachable case.)
export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "health", session.role, session.userId))) {
    return authJson({ error: "System health is not visible for your role." }, 403);
  }
  const report = await runHealthChecks();
  const version = readBuildVersion();
  // Health already reports installation-wide counts. Never expose payment,
  // business, invoice or amount details through this administrative endpoint.
  const refunds = await db.prepare(
    "SELECT count(*)::int AS pending, count(*) FILTER (WHERE retry_status LIKE 'closed period%')::int AS closed " +
    "FROM stripe_refund_reconciliations"
  ).get<{pending:number;closed:number}>().catch(() => null);
  return authJson({ ...report, refunds, version, versionLabel: buildVersionLabel(version) });
}
