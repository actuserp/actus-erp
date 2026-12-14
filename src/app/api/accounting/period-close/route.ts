import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { jsonResponse } from "@/lib/crm-server";
import { closePeriod, listPeriodCloses, reopenPeriod } from "@/lib/period-close";
import { resolveEntity } from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Period close by business (Batch A P0). Admin only. Closing locks
// journal writes dated in the period for that business; reopening
// needs a reason and writes an audit entry.
export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  return jsonResponse({ ok: true, entity, closes: await listPeriodCloses(getDb(), entity) });
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  const entity = resolveEntity(session, typeof body.entity === "string" ? body.entity : null);
  const periodStart = typeof body.periodStart === "string" ? body.periodStart : "";
  const periodEnd = typeof body.periodEnd === "string" ? body.periodEnd : "";
  try {
    if (body.action === "reopen") {
      const reopened = await reopenPeriod(getDb(), {
        entity,
        periodStart,
        periodEnd,
        actor: session.name,
        reason: typeof body.reason === "string" ? body.reason : "",
      });
      return jsonResponse({ ok: true, close: reopened });
    }
    const closed = await closePeriod(getDb(), { entity, periodStart, periodEnd, actor: session.name });
    return jsonResponse({ ok: true, close: closed });
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : "Period close failed." }, 400);
  }
}
