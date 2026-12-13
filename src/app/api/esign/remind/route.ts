import { getDb } from "@/lib/db";
import { authJson } from "@/lib/auth";
import { esignCaller, requireBusinessAccess, requireManageAccess } from "@/lib/esign-access";
import {
  addAudit,
  businessNameForEntity,
  envelopeSummary,
  getEnvelopeForBusiness,
  remindEnvelope,
  updateEnvelopeContentHash,
} from "@/lib/esign-store";
import { loadProposal, proposalAcceptanceHash, setQuoteStatus } from "@/lib/proposals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Manual reminder. Body: { envelopeId, entity, actor, expiryDays }.
// Makes a fresh signing link for the sender to copy, records the
// reminder date, and stops the earlier link from working. Email is
// not sent. The sender sends the copied link however they like.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return authJson({ error: "Choose a signing record first." }, 400);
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
    const envelopeId = typeof body.envelopeId === "string" ? body.envelopeId.trim() : "";
    if (!envelopeId) return authJson({ error: "Choose a signing record first." }, 400);
    const envelope = await getEnvelopeForBusiness(envelopeId, entity, db);
    if (!envelope) return authJson({ error: "That signing record could not be found." }, 404);
    if (envelope.quoteId) {
      const proposal = await loadProposal(db, envelope.quoteId);
      if (proposal && proposal.quote.status !== "Accepted") {
        const hash = proposalAcceptanceHash(proposal);
        if (hash !== envelope.contentHash) {
          await updateEnvelopeContentHash(envelope.id, hash, db);
          await addAudit(
            db,
            envelope.id,
            "terms_refreshed",
            caller.name,
            "Proposal snapshot refreshed with the reminder link.",
            null
          );
        }
        await setQuoteStatus(db, envelope.quoteId, "Sent", caller.name);
      }
    }
    const reminded = await remindEnvelope(
      envelope.id,
      { actor: caller.name, expiryDays: body.expiryDays },
      db
    );
    return authJson({
      ok: true,
      signingUrl: reminded.signingUrl,
      expiresAt: reminded.expiresAt,
      lastRemindedAt: reminded.envelope.lastRemindedAt,
      envelope: envelopeSummary(reminded.envelope, await businessNameForEntity(entity, db)),
    });
  } catch (err) {
    return authJson(
      { error: err instanceof Error ? err.message : "Could not create that reminder link." },
      400
    );
  }
}
