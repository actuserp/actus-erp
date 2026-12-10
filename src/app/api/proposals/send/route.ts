import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { logProposalSent } from "@/lib/audit";
import { newEnvelopeToken } from "@/lib/esign";
import { addAudit, createEnvelope, getEnvelopeByQuoteId } from "@/lib/esign-store";
import {
  canSendForSignature,
  loadProposal,
  proposalAcceptanceHash,
  setQuoteStatus,
} from "@/lib/proposals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Send a proposal for online signature: the quote must be Draft, and
// the signer is named here. Actus creates an e-sign envelope for the
// quote (no PDF: the proposal document itself is what gets accepted),
// flips the quote to Sent, and returns the token signing link. Email
// is not sent: the sender copies the link for now, like the PDF
// contracts. Sending twice returns the same link instead of a second
// envelope, so a quote is never sent twice by accident.
export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const body = (await request.json().catch(() => null)) as {
    quoteId?: unknown;
    signerName?: unknown;
    signerEmail?: unknown;
  } | null;
  if (!body || typeof body.quoteId !== "string" || !body.quoteId.trim()) {
    return authJson({ error: "Choose a proposal to send first." }, 400);
  }
  const quoteId = body.quoteId.trim();
  const signerName = typeof body.signerName === "string" ? body.signerName.trim() : "";
  const signerEmail = typeof body.signerEmail === "string" ? body.signerEmail.trim() : "";
  if (!signerName && !signerEmail) {
    return authJson({ error: "Name the signer first." }, 400);
  }
  const db = getDb();
  const proposal = await loadProposal(db, quoteId);
  if (!proposal) return authJson({ error: "That proposal could not be found." }, 404);
  const quote = proposal.quote;
  const existing = await getEnvelopeByQuoteId(quoteId, db);
  if (existing) {
    if (existing.status === "Signed") {
      return authJson({ error: "This proposal is already signed." }, 400);
    }
    return authJson({
      ok: true,
      envelopeId: existing.id,
      signingUrl: "/sign/" + existing.token,
      status: existing.status,
      alreadySent: true,
    });
  }
  if (!canSendForSignature(quote)) {
    return authJson({ error: "Only a Draft proposal can be sent for signature. This one is " + quote.status + "." }, 400);
  }
  const companyId = quote.companyRef.startsWith("@co:") ? quote.companyRef.slice(4) : null;
  const envelope = await createEnvelope(
    {
      title: "Proposal: " + quote.title,
      companyId,
      dealId: null,
      fileName: null,
      token: newEnvelopeToken(),
      signerName: signerName || null,
      signerEmail: signerEmail || null,
      contentHash: proposalAcceptanceHash(proposal),
      seedRowId: null,
      fields: [],
      quoteId,
    },
    db
  );
  await setQuoteStatus(db, quoteId, "Sent", session.name);
  await addAudit(
    db,
    envelope.id,
    "sent",
    session.name,
    "Proposal sent for signature to " + (signerName || signerEmail) + ".",
    null
  );
  await logProposalSent(db, session.name, quoteId, quote.title, signerName || signerEmail);
  return authJson({
    ok: true,
    envelopeId: envelope.id,
    signingUrl: "/sign/" + envelope.token,
    status: envelope.status,
  });
}
