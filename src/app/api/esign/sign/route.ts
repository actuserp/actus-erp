import { getDb } from "@/lib/db";
import { jsonResponse, localToday } from "@/lib/crm-server";
import { readUploadBytes, uploadToStorage } from "@/lib/uploads";
import { contentHash } from "@/lib/esign";
import {
  addAudit,
  expireEnvelopeIfNeeded,
  getEnvelopeByToken,
  getEnvelopeFields,
  setEnvelopeStatus,
  syncSeedRowStatus,
} from "@/lib/esign-store";
import { logProposalAccepted } from "@/lib/audit";
import { loadProposal, proposalAcceptanceHash, setQuoteStatus } from "@/lib/proposals";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import crypto from "node:crypto";
import { recordUploadEntitlement } from "@/lib/upload-entitlements";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Sign an envelope: the signer types or draws a signature, Actus draws
// it onto the PDF at each placed field (signature, initials, date, text),
// saves the signed PDF to Supabase Storage (object `signed-<id>-<random>.pdf`,
// stored as the envelope's signed_file_name), marks the envelope Signed,
// and writes the audit trail with a SHA-256 hash of the signed file.
// A signed envelope cannot be signed again.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    token?: unknown;
    signerName?: unknown;
    signatureText?: unknown;
    signatureImage?: unknown;
    fieldValues?: unknown;
  } | null;
  if (!body || typeof body.token !== "string" || !body.token.trim()) {
    return jsonResponse({ error: "A signing link token is required." }, 400);
  }
  const signerName = typeof body.signerName === "string" ? body.signerName.trim() : "";
  if (!signerName) return jsonResponse({ error: "Type your name to sign." }, 400);
  const signatureText = typeof body.signatureText === "string" ? body.signatureText.trim() : "";
  const signatureImage = typeof body.signatureImage === "string" ? body.signatureImage.trim() : "";
  if (!signatureText && !signatureImage) {
    return jsonResponse({ error: "Type or draw your signature first." }, 400);
  }
  if (signatureImage && !/^data:image\/(png|jpeg);base64,/.test(signatureImage)) {
    return jsonResponse({ error: "That drawn signature could not be read. Draw it again." }, 400);
  }
  const db = getDb();
  const found = await getEnvelopeByToken(body.token.trim(), db);
  if (!found) return jsonResponse({ error: "That signing link is not valid." }, 404);
  const envelope = await expireEnvelopeIfNeeded(found, db);
  if (envelope.status === "Signed") return jsonResponse({ error: "This document is already signed." }, 400);
  if (envelope.status === "Declined") {
    return jsonResponse({ error: "This document was declined, so it can no longer be signed." }, 400);
  }
  if (envelope.status === "Expired") {
    return jsonResponse(
      { error: "This signing link has expired. Ask the sender for a fresh link." },
      400
    );
  }
  if (envelope.status !== "Sent" && envelope.status !== "Viewed") {
    return jsonResponse({ error: "That signing link is not valid." }, 404);
  }
  // Proposal envelopes (feature f19) have no PDF: the signer accepts
  // the proposal document itself. The acceptance record is the
  // envelope row plus the SHA-256 hash of the proposal snapshot, and
  // the quote flips to Accepted. Signing is refused when the proposal
  // changed since it was sent, so nobody accepts edited terms.
  if (!envelope.fileName && envelope.quoteId) {
    const proposal = await loadProposal(db, envelope.quoteId);
    if (!proposal) return jsonResponse({ error: "That proposal could not be found." }, 400);
    if (proposal.quote.status === "Accepted") {
      return jsonResponse({ error: "This proposal was already accepted." }, 400);
    }
    if (proposal.quote.status === "Declined") {
      return jsonResponse({ error: "This proposal was declined, so it can no longer be signed." }, 400);
    }
    const hash = proposalAcceptanceHash(proposal);
    if (hash !== envelope.contentHash) {
      return jsonResponse(
        { error: "This proposal changed since it was sent. Ask the sender to send a fresh signing link." },
        400
      );
    }
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
    const today = localToday();
    const now = new Date().toISOString();
    await setEnvelopeStatus(envelope.id, "Signed", { signedAt: now, signerIp: ip, contentHash: hash }, db);
    await addAudit(db, envelope.id, "signed", signerName, "Proposal accepted and signed by " + signerName + " on " + today + ".", ip);
    await setQuoteStatus(db, envelope.quoteId, "Accepted", signerName);
    await logProposalAccepted(db, signerName, envelope.quoteId, proposal.quote.title, signerName);
    return jsonResponse({
      ok: true,
      envelopeId: envelope.id,
      status: "Signed",
      signedAt: now,
      contentHash: hash,
      proposalId: envelope.quoteId,
    });
  }
  if (!envelope.fileName) return jsonResponse({ error: "This envelope has no PDF to sign." }, 400);
  const originalBytes = await readUploadBytes(envelope.fileName);
  if (!originalBytes) return jsonResponse({ error: "The original PDF could not be found." }, 400);
  const fieldValues = (body.fieldValues && typeof body.fieldValues === "object" ? body.fieldValues : {}) as Record<string, string>;
  const fields = await getEnvelopeFields(envelope.id, db);
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const today = localToday();
  let signedBytes: Uint8Array;
  try {
    const pdf = await PDFDocument.load(originalBytes);
    const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
    const script = await pdf.embedFont(StandardFonts.HelveticaOblique);
    let image: Awaited<ReturnType<typeof pdf.embedPng>> | null = null;
    if (signatureImage) {
      const base64 = signatureImage.split(",")[1];
      const bytes = Buffer.from(base64, "base64");
      image = signatureImage.startsWith("data:image/jpeg")
        ? await pdf.embedJpg(bytes)
        : await pdf.embedPng(bytes);
    }
    const pages = pdf.getPages();
    for (const field of fields) {
      const page = pages[Math.min(field.page - 1, pages.length - 1)];
      if (!page) continue;
      const { width: pw, height: ph } = page.getSize();
      const x = field.x * pw;
      const boxW = field.width * pw;
      const boxH = field.height * ph;
      const y = ph - (field.y + field.height) * ph;
      const value = fieldValues[field.id] ?? "";
      if (field.type === "signature") {
        if (image) {
          page.drawImage(image, { x, y, width: boxW, height: boxH });
        } else {
          page.drawText(signatureText || signerName, { x: x + 2, y: y + boxH * 0.25, size: Math.min(20, boxH * 0.6), font: script, color: rgb(0.1, 0.1, 0.4) });
        }
      } else if (field.type === "initials") {
        const initials = signerName.split(/\s+/).map((w) => w[0] || "").join("").toUpperCase();
        page.drawText(initials, { x: x + 2, y: y + boxH * 0.25, size: Math.min(16, boxH * 0.6), font: script, color: rgb(0.1, 0.1, 0.4) });
      } else if (field.type === "date") {
        page.drawText(value || today, { x: x + 2, y: y + boxH * 0.25, size: Math.min(12, boxH * 0.5), font: helvetica });
      } else {
        page.drawText(value, { x: x + 2, y: y + boxH * 0.25, size: Math.min(12, boxH * 0.5), font: helvetica });
      }
    }
    signedBytes = await pdf.save();
  } catch (err) {
    return jsonResponse({ error: "The PDF could not be signed: " + (err instanceof Error ? err.message : "unknown error") }, 500);
  }
  const signedFileName = "signed-" + envelope.id + "-" + crypto.randomUUID() + ".pdf";
  try {
    await uploadToStorage(signedFileName, Buffer.from(signedBytes), "application/pdf");
  } catch (err) {
    return jsonResponse(
      {
        error:
          "The signed PDF could not be stored in Supabase Storage, so nothing was signed. " +
          "Signed copies live in the private actus-uploads bucket. Check SUPABASE_URL and " +
          "SUPABASE_SERVICE_ROLE_KEY, run the database migrations, then sign again. Detail: " +
          (err instanceof Error ? err.message : "unknown error"),
      },
      500
    );
  }
  await recordUploadEntitlement(db, {
    name: signedFileName,
    entity: envelope.entity,
    ownerEmail: envelope.signerEmail ?? "",
    kind: "esign-signed",
  });
  const now = new Date().toISOString();
  await setEnvelopeStatus(
    envelope.id,
    "Signed",
    { signedAt: now, signerIp: ip, contentHash: contentHash(Buffer.from(signedBytes)), signedFileName },
    db
  );
  await addAudit(db, envelope.id, "signed", signerName, "Signed by " + signerName + " on " + today + ".", ip);
  if (envelope.seedRowId) await syncSeedRowStatus(envelope.seedRowId, "Signed", db);
  return jsonResponse({
    ok: true,
    envelopeId: envelope.id,
    status: "Signed",
    signedAt: now,
    signedFileName,
    signedUrl: "/api/uploads/" + signedFileName + "?signer=" + encodeURIComponent(body.token.trim()),
    contentHash: contentHash(Buffer.from(signedBytes)),
  });
}
