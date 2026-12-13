import { getDb } from "@/lib/db";
import { authJson } from "@/lib/auth";
import { logProposalSent } from "@/lib/audit";
import { esignCaller, requireBusinessAccess, requireManageAccess } from "@/lib/esign-access";
import {
  addAudit,
  businessNameForEntity,
  envelopeSummary,
  getEnvelopeForBusiness,
  sendEnvelope,
  updateEnvelopeContentHash,
} from "@/lib/esign-store";
import { loadProposal, proposalAcceptanceHash, setQuoteStatus } from "@/lib/proposals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Send a draft, or send an expired envelope again. Body:
// { envelopeId, entity, actor, expiryDays }. The response carries
// the copyable signing link and its expiry. The plain link appears
// in this response only. Actus stores its hash. Email is not sent:
// the sender copies the link and sends it however they like.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return authJson({ error: "Choose a draft to send first." }, 400);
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
    if (!envelopeId) return authJson({ error: "Choose a draft to send first." }, 400);
    const envelope = await getEnvelopeForBusiness(envelopeId, entity, db);
    if (!envelope) return authJson({ error: "That signing record could not be found." }, 404);
    // A proposal draft takes its snapshot at send time, so the signer
    // accepts the proposal as it stands when the link goes out.
    if (envelope.quoteId) {
      const proposal = await loadProposal(db, envelope.quoteId);
      if (!proposal) return authJson({ error: "That proposal could not be found." }, 404);
      if (proposal.quote.status === "Accepted") {
        return authJson({ error: "This proposal is already accepted." }, 400);
      }
      const hash = proposalAcceptanceHash(proposal);
      if (hash !== envelope.contentHash) {
        await updateEnvelopeContentHash(envelope.id, hash, db);
        await addAudit(
          db,
          envelope.id,
          "terms_refreshed",
          caller.name,
          "Proposal snapshot refreshed at send time.",
          null
        );
      }
    }
    const sent = await sendEnvelope(
      envelope.id,
      { actor: caller.name, expiryDays: body.expiryDays },
      db
    );
    if (envelope.quoteId) {
      const proposal = await loadProposal(db, envelope.quoteId);
      await setQuoteStatus(db, envelope.quoteId, "Sent", caller.name);
      await logProposalSent(
        db,
        caller.name,
        envelope.quoteId,
        proposal ? proposal.quote.title : envelope.title,
        envelope.signerName || envelope.signerEmail || "the recipient"
      );
    }
    return authJson({
      ok: true,
      signingUrl: sent.signingUrl,
      expiresAt: sent.expiresAt,
      envelope: envelopeSummary(sent.envelope, await businessNameForEntity(entity, db)),
    });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not send that draft." }, 400);
  }
}
