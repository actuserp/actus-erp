import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { getEnvelopeById, getEnvelopeBySeedRow, getEnvelopeFields } from "@/lib/esign-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Owner view of one envelope, by envelope id or by its list row id.
// Used by the record panel in the app. No token is needed here: this is
// the owner's own computer, and the signing link token is never returned
// from this route.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const db = getDb();
  const envelope =
    (params.get("id") ? await getEnvelopeById(params.get("id") as string, db) : null) ||
    (params.get("seedRowId") ? await getEnvelopeBySeedRow(params.get("seedRowId") as string, db) : null);
  if (!envelope) return jsonResponse({ ok: false, envelope: null, fields: [], audit: [] });
  const fields = await getEnvelopeFields(envelope.id, db);
  return jsonResponse({
    ok: true,
    envelope: {
      id: envelope.id,
      seedRowId: envelope.seedRowId,
      title: envelope.title,
      status: envelope.status,
      signerName: envelope.signerName,
      signerEmail: envelope.signerEmail,
      fileName: envelope.fileName,
      createdAt: envelope.createdAt,
      sentAt: envelope.sentAt,
      viewedAt: envelope.viewedAt,
      signedAt: envelope.signedAt,
      contentHash: envelope.contentHash,
      signedFileName: envelope.signedFileName,
      signingUrl: "/sign/" + envelope.token,
    },
    fields: fields.map((f) => ({ id: f.id, type: f.type, page: f.page, x: f.x, y: f.y, width: f.width, height: f.height })),
  });
}
