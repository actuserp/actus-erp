import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { listAudit } from "@/lib/esign-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Audit trail for one envelope, newest last. The trail is the evidence
// for a signature: who opened the link, who signed, and when.
export async function GET(request: Request) {
  const envelopeId = new URL(request.url).searchParams.get("id") || "";
  if (!envelopeId) return jsonResponse({ ok: true, audit: [] });
  const rows = await listAudit(envelopeId, getDb());
  return jsonResponse({
    ok: true,
    audit: rows.map((r) => ({ event: r.event, actor: r.actor, detail: r.detail, createdAt: r.createdAt })),
  });
}
