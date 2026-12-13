import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { validateDeclineReason } from "@/lib/esign";
import { declineEnvelope, getEnvelopeByToken } from "@/lib/esign-store";
import { setQuoteStatus } from "@/lib/proposals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Decline from the signing page. Body: { token, signerName, reason }.
// The token is the only credential, the same as signing. The reason
// is required and lands on the envelope and in the audit trail. The
// signing link stops working as soon as the decline is recorded. A
// declined proposal flips its quote to Declined.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    token?: unknown;
    signerName?: unknown;
    reason?: unknown;
  } | null;
  if (!body || typeof body.token !== "string" || !body.token.trim()) {
    return jsonResponse({ error: "A signing link token is required." }, 400);
  }
  const signerName = typeof body.signerName === "string" ? body.signerName.trim() : "";
  if (!signerName) return jsonResponse({ error: "Type your name to decline." }, 400);
  let reason: string;
  try {
    reason = validateDeclineReason(body.reason);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : "Give a reason for declining." }, 400);
  }
  const db = getDb();
  const envelope = await getEnvelopeByToken(body.token.trim(), db);
  if (!envelope) return jsonResponse({ error: "That signing link is not valid." }, 404);
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  try {
    const declined = await declineEnvelope(
      envelope.id,
      { signerName, reason, ip },
      db
    );
    if (declined.quoteId) {
      await setQuoteStatus(db, declined.quoteId, "Declined", signerName);
    }
    return jsonResponse({
      ok: true,
      envelopeId: declined.id,
      status: "Declined",
      declinedAt: declined.declinedAt,
      declineReason: declined.declineReason,
    });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : "Could not record that decline." },
      400
    );
  }
}
