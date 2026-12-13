import { getDb } from "@/lib/db";
import { authJson } from "@/lib/auth";
import { esignCaller, requireBusinessAccess, requireManageAccess } from "@/lib/esign-access";
import { createDocumentDraft, createQuoteDraft } from "@/lib/esign-draft";
import { validateRecipient } from "@/lib/esign";
import {
  businessNameForEntity,
  envelopeSummary,
  getEnvelopeForBusiness,
  updateDraftRecipient,
} from "@/lib/esign-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Save a signing draft. Two sources:
//   document: { source: "document", fileName, title, seedRowId,
//               companyId, signerName, signerEmail, fields }
//   quote:    { source: "quote", quoteId, signerName, signerEmail }
// Both take { entity, actor }. A draft holds no signing link. The
// send route makes the link. Saving over an open draft updates the
// recipient. Viewer and Contractor roles read only.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return authJson({ error: "Send the draft details first." }, 400);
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
    // Recipient edit on an open draft: { envelopeId, signerName,
    // signerEmail, entity, actor }.
    if (typeof body.envelopeId === "string" && body.envelopeId.trim()) {
      const envelope = await getEnvelopeForBusiness(body.envelopeId.trim(), entity, db);
      if (!envelope) return authJson({ error: "That signing record could not be found." }, 404);
      const recipient = validateRecipient(body.signerName, body.signerEmail);
      const updated = await updateDraftRecipient(
        envelope.id,
        { ...recipient, actor: caller.name },
        db
      );
      return authJson({
        ok: true,
        envelope: envelopeSummary(updated, await businessNameForEntity(entity, db)),
      });
    }
    const source = typeof body.source === "string" ? body.source : "document";
    if (source === "quote") {
      const quoteId = typeof body.quoteId === "string" ? body.quoteId.trim() : "";
      if (!quoteId) return authJson({ error: "Choose a quote first." }, 400);
      const draft = await createQuoteDraft(db, {
        entity,
        actor: caller.name,
        quoteId,
        signerName: body.signerName,
        signerEmail: body.signerEmail,
      });
      return authJson({
        ok: true,
        alreadyDraft: draft.alreadyDraft,
        envelope: envelopeSummary(draft.envelope, await businessNameForEntity(entity, db)),
      });
    }
    const fileName = typeof body.fileName === "string" ? body.fileName.trim() : "";
    if (!fileName) return authJson({ error: "Upload a PDF first, then save the draft." }, 400);
    const draft = await createDocumentDraft(db, {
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
    });
    return authJson({
      ok: true,
      alreadyDraft: draft.alreadyDraft,
      seedRowId: draft.seedRowId,
      envelope: envelopeSummary(draft.envelope, await businessNameForEntity(entity, db)),
    });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not save that draft." }, 400);
  }
}
