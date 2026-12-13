import { getDb } from "@/lib/db";
import { authJson } from "@/lib/auth";
import { esignCaller, requireBusinessAccess, requireManageAccess } from "@/lib/esign-access";
import { createDocumentDraft } from "@/lib/esign-draft";
import { businessNameForEntity, envelopeSummary } from "@/lib/esign-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// One step create and send, kept for the first signing flow: upload
// the PDF with /api/uploads, then send its file name here with the
// recipient and the placed fields. Body: { title, companyId, dealId,
// seedRowId, signerName, signerEmail, fileName, fields, entity,
// actor, expiryDays }. The response carries the copyable signing
// link and its expiry. Only the hash of the link token is stored.
// Email is not sent: the sender copies the link. New screens save a
// draft first through /api/esign/draft, then send it.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return authJson({ error: "Give the document a title first." }, 400);
  const db = getDb();
  const caller = await esignCaller(request, db, typeof body.actor === "string" ? body.actor : null);
  if (!caller) return authJson({ error: "Not signed in" }, 401);
  try {
    requireManageAccess(caller);
    const entity = await requireBusinessAccess(
      db,
      caller,
      typeof body.entity === "string" ? body.entity : ""
    );
    const fileName = typeof body.fileName === "string" ? body.fileName.trim() : "";
    if (!fileName) return authJson({ error: "Upload a PDF first, then create the envelope." }, 400);
    const created = await createDocumentDraft(db, {
      entity,
      actor: caller.name,
      title: typeof body.title === "string" ? body.title : undefined,
      companyId: typeof body.companyId === "string" && body.companyId.trim() ? body.companyId.trim() : null,
      dealId: typeof body.dealId === "string" && body.dealId.trim() ? body.dealId.trim() : null,
      seedRowId: typeof body.seedRowId === "string" && body.seedRowId.trim() ? body.seedRowId.trim() : null,
      fileName,
      signerName: body.signerName,
      signerEmail: body.signerEmail,
      fields: body.fields,
      sendNow: true,
      expiryDays: body.expiryDays,
    });
    return authJson({
      ok: true,
      envelopeId: created.envelope.id,
      seedRowId: created.seedRowId,
      signingUrl: created.signingUrl,
      expiresAt: created.expiresAt,
      status: created.envelope.status,
      envelope: envelopeSummary(created.envelope, await businessNameForEntity(entity, db)),
    });
  } catch (err) {
    return authJson(
      { error: err instanceof Error ? err.message : "Could not create the signing link." },
      400
    );
  }
}
