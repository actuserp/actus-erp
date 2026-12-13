import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { logProposalSent } from "@/lib/audit";
import { canManageEsign, effectiveStatus, validateExpiryDays } from "@/lib/esign";
import {
  addAudit,
  createEnvelope,
  expireEnvelopeIfNeeded,
  getEnvelopeByQuoteId,
  remindEnvelope,
  sendEnvelope,
  updateEnvelopeContentHash,
} from "@/lib/esign-store";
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
// flips the quote to Sent, and returns the copyable signing link
// with its expiry. Only the hash of the link token is stored. Email
// is not sent: the sender copies the link for now, like the PDF
// contracts.
//
// Sending again while a link is live creates a fresh reminder link
// and stops the earlier link from working, so a quote never has two
// live links. A draft saved from the quote sends through this route
// too. A declined proposal starts again with a fresh envelope.
export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (!canManageEsign(session.role)) {
    return authJson(
      { error: "Your role can read signing records. Ask an Admin, Manager, or Staff teammate to send this one." },
      403
    );
  }
  const body = (await request.json().catch(() => null)) as {
    quoteId?: unknown;
    signerName?: unknown;
    signerEmail?: unknown;
    expiryDays?: unknown;
  } | null;
  if (!body || typeof body.quoteId !== "string" || !body.quoteId.trim()) {
    return authJson({ error: "Choose a proposal to send first." }, 400);
  }
  const quoteId = body.quoteId.trim();
  const signerName = typeof body.signerName === "string" ? body.signerName.trim() : "";
  const signerEmail = typeof body.signerEmail === "string" ? body.signerEmail.trim() : "";
  let expiryDays: number;
  try {
    expiryDays = validateExpiryDays(body.expiryDays);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Pick a valid link expiry." }, 400);
  }
  const db = getDb();
  const proposal = await loadProposal(db, quoteId);
  if (!proposal) return authJson({ error: "That proposal could not be found." }, 404);
  const quote = proposal.quote;
  const entity = quote.entity || "Entity 1";
  if (!session.entities.includes(entity)) {
    return authJson({ error: "You do not have access to that business." }, 403);
  }
  if (quote.status === "Accepted") {
    return authJson({ error: "This proposal is already accepted." }, 400);
  }
  const existing = await getEnvelopeByQuoteId(quoteId, db);
  if (existing) {
    const current = await expireEnvelopeIfNeeded(existing, db);
    const status = effectiveStatus(current);
    if (status === "Signed") {
      return authJson({ error: "This proposal is already signed." }, 400);
    }
    if (status === "Draft" || status === "Expired") {
      const hash = proposalAcceptanceHash(proposal);
      if (hash !== current.contentHash) {
        await updateEnvelopeContentHash(current.id, hash, db);
        await addAudit(db, current.id, "terms_refreshed", session.name, "Proposal snapshot refreshed at send time.", null);
      }
      const sent = await sendEnvelope(current.id, { actor: session.name, expiryDays }, db);
      await setQuoteStatus(db, quoteId, "Sent", session.name);
      await logProposalSent(
        db,
        session.name,
        quoteId,
        quote.title,
        current.signerName || current.signerEmail || "the recipient"
      );
      return authJson({
        ok: true,
        envelopeId: current.id,
        signingUrl: sent.signingUrl,
        expiresAt: sent.expiresAt,
        status: "Sent",
      });
    }
    if (status === "Sent" || status === "Viewed") {
      const hash = proposalAcceptanceHash(proposal);
      if (hash !== current.contentHash) {
        await updateEnvelopeContentHash(current.id, hash, db);
        await addAudit(db, current.id, "terms_refreshed", session.name, "Proposal snapshot refreshed with the reminder link.", null);
      }
      const reminded = await remindEnvelope(current.id, { actor: session.name, expiryDays }, db);
      return authJson({
        ok: true,
        envelopeId: current.id,
        signingUrl: reminded.signingUrl,
        expiresAt: reminded.expiresAt,
        lastRemindedAt: reminded.envelope.lastRemindedAt,
        status: reminded.envelope.status,
        alreadySent: true,
      });
    }
    // Declined falls through and starts again with a fresh envelope.
  }
  if (!signerName && !signerEmail) {
    return authJson({ error: "Name the signer first." }, 400);
  }
  if (!canSendForSignature(quote) && quote.status !== "Declined") {
    return authJson(
      { error: "Only a Draft proposal can be sent for signature. This one is " + quote.status + "." },
      400
    );
  }
  const companyId = quote.companyRef.startsWith("@co:") ? quote.companyRef.slice(4) : null;
  const created = await createEnvelope(
    {
      title: "Proposal: " + quote.title,
      entity,
      companyId,
      dealId: null,
      fileName: null,
      signerName: signerName || null,
      signerEmail: signerEmail || null,
      contentHash: proposalAcceptanceHash(proposal),
      seedRowId: null,
      fields: [],
      quoteId,
      status: "Sent",
      expiryDays,
      createdBy: session.name,
    },
    db
  );
  await setQuoteStatus(db, quoteId, "Sent", session.name);
  await logProposalSent(db, session.name, quoteId, quote.title, signerName || signerEmail);
  return authJson({
    ok: true,
    envelopeId: created.envelope.id,
    signingUrl: created.signingUrl,
    expiresAt: created.envelope.expiresAt,
    status: created.envelope.status,
  });
}
