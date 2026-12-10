import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { listAudit, getEnvelopeByQuoteId } from "@/lib/esign-store";
import { loadProposal } from "@/lib/proposals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Owner view of one proposal: the quote as a commercial document, its
// line items, and the signing envelope and audit trail when the quote
// was sent for signature. Signed in users only; the signing link token
// is never returned here, the signer uses /sign/<token> instead.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const { id } = await params;
  const db = getDb();
  const proposal = await loadProposal(db, id);
  if (!proposal) return authJson({ ok: false, error: "That proposal could not be found." }, 404);
  const envelope = await getEnvelopeByQuoteId(id, db);
  const audit = envelope ? await listAudit(envelope.id, db) : [];
  return authJson({
    ok: true,
    quote: proposal.quote,
    lines: proposal.lines,
    envelope: envelope
      ? {
          id: envelope.id,
          title: envelope.title,
          status: envelope.status,
          signerName: envelope.signerName,
          signerEmail: envelope.signerEmail,
          createdAt: envelope.createdAt,
          sentAt: envelope.sentAt,
          viewedAt: envelope.viewedAt,
          signedAt: envelope.signedAt,
          signerIp: envelope.signerIp,
          contentHash: envelope.contentHash,
          signingUrl: "/sign/" + envelope.token,
        }
      : null,
    audit: audit.map((r) => ({ event: r.event, actor: r.actor, detail: r.detail, createdAt: r.createdAt })),
  });
}
