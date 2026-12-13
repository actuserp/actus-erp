import { getDb } from "@/lib/db";
import { authJson } from "@/lib/auth";
import { esignCaller, requireBusinessAccess } from "@/lib/esign-access";
import { getEnvelopeForBusiness, listAudit } from "@/lib/esign-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Audit trail for one envelope, oldest first. Query: ?id= plus
// ?entity= and ?asUser=. The trail is the evidence for a signature:
// who drafted, sent, reminded, viewed, signed, declined, and when.
// Token values never appear in the trail.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const envelopeId = params.get("id") || "";
  const db = getDb();
  const caller = await esignCaller(request, db, params.get("asUser"));
  if (!caller) return authJson({ error: "Not signed in" }, 401);
  try {
    const entity = await requireBusinessAccess(db, caller, params.get("entity") || "");
    if (!envelopeId) return authJson({ ok: true, audit: [] });
    const envelope = await getEnvelopeForBusiness(envelopeId, entity, db);
    if (!envelope) return authJson({ ok: true, audit: [] });
    const rows = await listAudit(envelopeId, db);
    return authJson({
      ok: true,
      audit: rows.map((r) => ({
        event: r.event,
        actor: r.actor,
        detail: r.detail,
        createdAt: r.createdAt,
      })),
    });
  } catch (err) {
    return authJson(
      { error: err instanceof Error ? err.message : "Could not load the audit trail." },
      400
    );
  }
}
