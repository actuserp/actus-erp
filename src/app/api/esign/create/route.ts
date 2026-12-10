import { getDb } from "@/lib/db";
import { jsonResponse, localToday } from "@/lib/crm-server";
import { readUploadBytes } from "@/lib/uploads";
import { contentHash, defaultFields, newEnvelopeToken, validateFields, ESIGN_DB_KEY } from "@/lib/esign";
import { createEnvelope } from "@/lib/esign-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Create an envelope: upload the PDF first with /api/uploads, then send
// its file name here with the signer and the placed fields. Actus makes
// a token signing link, adds a row to sales:e-signatures-and-contracts
// with status Sent, and records the audit trail. Email is not sent:
// the sender copies the signing link for now.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    title?: unknown;
    companyId?: unknown;
    dealId?: unknown;
    signerName?: unknown;
    signerEmail?: unknown;
    fileName?: unknown;
    fields?: unknown;
  } | null;
  if (!body || typeof body.title !== "string" || !body.title.trim()) {
    return jsonResponse({ error: "Give the document a title first." }, 400);
  }
  if (typeof body.fileName !== "string" || !body.fileName.trim()) {
    return jsonResponse({ error: "Upload a PDF first, then create the envelope." }, 400);
  }
  const bytes = await readUploadBytes(body.fileName.trim());
  if (!bytes) return jsonResponse({ error: "That uploaded PDF could not be found. Upload it again." }, 400);
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return jsonResponse({ error: "That file is not a PDF." }, 400);
  }
  let fields;
  try {
    fields = validateFields(body.fields === undefined ? defaultFields() : body.fields);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : "Those fields are not valid." }, 400);
  }
  const db = getDb();
  const companyId = typeof body.companyId === "string" && body.companyId.trim() ? body.companyId.trim() : null;
  const dealId = typeof body.dealId === "string" && body.dealId.trim() ? body.dealId.trim() : null;
  const signerName = typeof body.signerName === "string" && body.signerName.trim() ? body.signerName.trim() : null;
  const signerEmail = typeof body.signerEmail === "string" && body.signerEmail.trim() ? body.signerEmail.trim() : null;
  // Next seed row id in sales:e-signatures-and-contracts (es1..es8 today).
  const existing = await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(ESIGN_DB_KEY) as { id: string }[];
  let max = 0;
  for (const r of existing) {
    const m = r.id.match(/^es(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  const seedRowId = "es" + (max + 1);
  const companyMarker = companyId ? "@co:" + companyId : "";
  const pos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(ESIGN_DB_KEY) as { m: number };
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    ESIGN_DB_KEY,
    seedRowId,
    JSON.stringify([seedRowId, body.title.trim(), companyMarker, "Sent", localToday()]),
    pos.m + 1
  );
  await db.prepare(
    "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(ESIGN_DB_KEY, seedRowId, localToday(), "Ron Burgundy", localToday(), "Ron Burgundy");
  const envelope = await createEnvelope(
    {
      title: body.title.trim(),
      companyId,
      dealId,
      fileName: body.fileName.trim(),
      token: newEnvelopeToken(),
      signerName,
      signerEmail,
      contentHash: contentHash(bytes),
      seedRowId,
      fields,
    },
    db
  );
  return jsonResponse({
    ok: true,
    envelopeId: envelope.id,
    seedRowId,
    token: envelope.token,
    signingUrl: "/sign/" + envelope.token,
    status: envelope.status,
  });
}
