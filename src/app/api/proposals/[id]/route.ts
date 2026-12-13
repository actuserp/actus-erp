import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import {
  businessNameForEntity,
  envelopeSummary,
  expireEnvelopeIfNeeded,
  getEnvelopeByQuoteId,
  listAudit,
} from "@/lib/esign-store";
import { loadProposal } from "@/lib/proposals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Owner view of one proposal: the quote as a commercial document, its
// line items, and the signing envelope and audit trail when the
// quote was sent for signature. Signed in users with access to the
// quote business only. The signing link is never returned here. Only
// the hash of each link token is stored, so a copyable link comes
// from the send and reminder responses.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const { id } = await params;
  const db = getDb();
  const proposal = await loadProposal(db, id);
  if (!proposal) return authJson({ ok: false, error: "That proposal could not be found." }, 404);
  const entity = proposal.quote.entity || "Entity 1";
  if (!session.entities.includes(entity)) {
    return authJson({ ok: false, error: "You do not have access to that business." }, 403);
  }
  const found = await getEnvelopeByQuoteId(id, db);
  const envelope = found ? await expireEnvelopeIfNeeded(found, db) : null;
  const audit = envelope ? await listAudit(envelope.id, db) : [];
  return authJson({
    ok: true,
    quote: proposal.quote,
    lines: proposal.lines,
    businessName: await businessNameForEntity(entity, db),
    envelope: envelope
      ? envelopeSummary(envelope, await businessNameForEntity(entity, db))
      : null,
    audit: audit.map((r) => ({ event: r.event, actor: r.actor, detail: r.detail, createdAt: r.createdAt })),
  });
}
