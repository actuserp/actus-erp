import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { canTransition } from "@/lib/esign";
import {
  addAudit,
  businessNameForEntity,
  expireEnvelopeIfNeeded,
  getEnvelopeByToken,
  getEnvelopeFields,
  setEnvelopeStatus,
  syncSeedRowStatus,
} from "@/lib/esign-store";
import { loadProposal } from "@/lib/proposals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Open a signing link: marks the envelope Viewed the first time it is
// opened (Sent to Viewed), and returns the public envelope details
// the signer needs. The token is the only credential: no account, no
// password. Signed, declined, and expired links answer with their
// status so the signing page can say plainly what happened.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  if (!body || typeof body.token !== "string" || !body.token.trim()) {
    return jsonResponse({ error: "A signing link token is required." }, 400);
  }
  const db = getDb();
  const found = await getEnvelopeByToken(body.token.trim(), db);
  if (!found) return jsonResponse({ error: "That signing link is not valid." }, 404);
  const envelope = await expireEnvelopeIfNeeded(found, db);
  const businessName = await businessNameForEntity(envelope.entity, db);
  if (envelope.status === "Signed") {
    return jsonResponse({
      ok: true,
      alreadySigned: true,
      envelope: {
        id: envelope.id,
        title: envelope.title,
        status: envelope.status,
        businessName,
        signedAt: envelope.signedAt,
        signedFileName: envelope.signedFileName,
        signedUrl: envelope.signedFileName
          ? "/api/uploads/" + envelope.signedFileName + "?signer=" + encodeURIComponent(body.token.trim())
          : null,
      },
    });
  }
  if (envelope.status === "Declined") {
    return jsonResponse({
      ok: true,
      declined: true,
      envelope: {
        id: envelope.id,
        title: envelope.title,
        status: envelope.status,
        businessName,
        declinedAt: envelope.declinedAt,
        declineReason: envelope.declineReason,
      },
    });
  }
  if (envelope.status === "Expired") {
    return jsonResponse({
      ok: true,
      expired: true,
      envelope: {
        id: envelope.id,
        title: envelope.title,
        status: envelope.status,
        businessName,
        expiresAt: envelope.expiresAt,
      },
    });
  }
  if (envelope.status === "Draft") {
    return jsonResponse({ error: "That signing link is not valid." }, 404);
  }
  if (envelope.status === "Sent" && canTransition("Sent", "Viewed")) {
    const now = new Date().toISOString();
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
    await setEnvelopeStatus(envelope.id, "Viewed", { viewedAt: now }, db);
    await addAudit(db, envelope.id, "viewed", envelope.signerName || "Signer", "Signing link opened.", ip);
    if (envelope.seedRowId) await syncSeedRowStatus(envelope.seedRowId, "Viewed", db);
  }
  const fields = await getEnvelopeFields(envelope.id, db);
  // A proposal envelope has no PDF: the signer reads the proposal
  // document itself (lines, totals, terms) on the signing page.
  let proposal = null;
  if (envelope.quoteId) {
    const loaded = await loadProposal(db, envelope.quoteId);
    if (loaded) {
      proposal = {
        id: loaded.quote.id,
        title: loaded.quote.title,
        companyName: loaded.quote.companyName,
        contact: loaded.quote.contact,
        lines: loaded.lines.map((l) => l.name),
        subtotal: loaded.quote.subtotal,
        tax: loaded.quote.tax,
        total: loaded.quote.total,
        validUntil: loaded.quote.validUntil,
        terms: loaded.quote.terms,
        status: loaded.quote.status,
      };
    }
  }
  return jsonResponse({
    ok: true,
    alreadySigned: false,
    envelope: {
      id: envelope.id,
      title: envelope.title,
      status: envelope.status === "Sent" ? "Viewed" : envelope.status,
      businessName,
      signerName: envelope.signerName,
      signerEmail: envelope.signerEmail,
      fileName: envelope.fileName,
      fileUrl: envelope.fileName ? "/api/uploads/" + envelope.fileName + "?signer=" + encodeURIComponent(body.token.trim()) : null,
      expiresAt: envelope.expiresAt,
    },
    fields: fields.map((f) => ({
      id: f.id,
      type: f.type,
      page: f.page,
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
    })),
    proposal,
  });
}
