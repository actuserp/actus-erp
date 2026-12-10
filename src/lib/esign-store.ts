// E-signature storage: envelopes, placed fields, and the audit trail.
// Envelopes live in their own tables (see src/lib/seed.ts); the matching
// row in sales:e-signatures-and-contracts is the list the user already
// sees, and its Status cell is kept in step with the envelope status.

import { getDb } from "./db";
import { ESIGN_DB_KEY, type EsignFieldInput, type EsignStatus } from "./esign";
import type { ActusDb } from "./db";


export type EsignEnvelope = {
  id: string;
  seedRowId: string | null;
  title: string;
  companyId: string | null;
  dealId: string | null;
  /** Quote this envelope signs, for proposal envelopes (feature f19).
   *  Null for PDF contract envelopes. */
  quoteId: string | null;
  fileName: string | null;
  status: string;
  token: string;
  signerName: string | null;
  signerEmail: string | null;
  createdAt: string;
  sentAt: string | null;
  viewedAt: string | null;
  signedAt: string | null;
  signerIp: string | null;
  contentHash: string | null;
  signedFileName: string | null;
};

export type EsignFieldRow = {
  id: string;
  envelopeId: string;
  type: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  value: string | null;
};

export type EsignAuditRow = {
  id: string;
  envelopeId: string;
  event: string;
  actor: string;
  detail: string;
  ip: string | null;
  createdAt: string;
};

function rowToEnvelope(r: Record<string, unknown>): EsignEnvelope {
  return {
    id: String(r.id),
    seedRowId: r.seed_row_id ? String(r.seed_row_id) : null,
    title: String(r.title),
    companyId: r.company_id ? String(r.company_id) : null,
    dealId: r.deal_id ? String(r.deal_id) : null,
    quoteId: r.quote_id ? String(r.quote_id) : null,
    fileName: r.file_name ? String(r.file_name) : null,
    status: String(r.status),
    token: String(r.token),
    signerName: r.signer_name ? String(r.signer_name) : null,
    signerEmail: r.signer_email ? String(r.signer_email) : null,
    createdAt: String(r.created_at),
    sentAt: r.sent_at ? String(r.sent_at) : null,
    viewedAt: r.viewed_at ? String(r.viewed_at) : null,
    signedAt: r.signed_at ? String(r.signed_at) : null,
    signerIp: r.signer_ip ? String(r.signer_ip) : null,
    contentHash: r.content_hash ? String(r.content_hash) : null,
    signedFileName: r.signed_file_name ? String(r.signed_file_name) : null,
  };
}

export async function nextEnvelopeId(db: ActusDb): Promise<string> {
  const rows = await db.prepare("SELECT id FROM esign_envelopes").all() as { id: string }[];
  let max = 0;
  for (const r of rows) {
    const m = r.id.match(/^ev(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return "ev" + (max + 1);
}

export async function createEnvelope(
  input: {
    title: string;
    companyId: string | null;
    dealId: string | null;
    /** Null for proposal envelopes (feature f19): the proposal document
     *  itself is what gets accepted, there is no PDF to sign. */
    fileName: string | null;
    token: string;
    signerName: string | null;
    signerEmail: string | null;
    contentHash: string;
    seedRowId: string | null;
    /** No placed fields for a proposal envelope: there is no PDF page
     *  to place them on. Defaults to none. */
    fields?: EsignFieldInput[];
    /** Quote this envelope signs, for proposal envelopes. */
    quoteId?: string | null;
  },
  db: ActusDb = getDb()
): Promise<EsignEnvelope> {
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const id = await nextEnvelopeId(db);
  const fields = input.fields ?? [];
  await db.exec("BEGIN");
  try {
    await db.prepare(
      "INSERT INTO esign_envelopes (id, seed_row_id, title, company_id, deal_id, quote_id, file_name, status, token, signer_name, signer_email, created_at, sent_at, viewed_at, signed_at, signer_ip, content_hash, signed_file_name) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 'Sent', ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL)"
    ).run(id, input.seedRowId, input.title, input.companyId, input.dealId, input.quoteId ?? null, input.fileName, input.token, input.signerName, input.signerEmail, now, today, input.contentHash);
    const insertField = db.prepare(
      "INSERT INTO esign_fields (id, envelope_id, type, page, x, y, width, height, value) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)"
    );
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      await insertField.run(id + "-f" + (i + 1), id, f.type, f.page, f.x, f.y, f.width, f.height);
    }
    await addAudit(db, id, "created", "Sender", "Signing link created for " + (input.signerName || input.signerEmail || "signer") + ".", null);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const saved = await getEnvelopeById(id, db);
  if (!saved) throw new Error("Could not save the envelope.");
  return saved;
}

export async function getEnvelopeById(id: string, db: ActusDb = getDb()): Promise<EsignEnvelope | null> {
  const row = await db.prepare("SELECT * FROM esign_envelopes WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  return row ? rowToEnvelope(row) : null;
}

export async function getEnvelopeByToken(token: string, db: ActusDb = getDb()): Promise<EsignEnvelope | null> {
  const row = await db.prepare("SELECT * FROM esign_envelopes WHERE token = ?").get(token) as Record<string, unknown> | undefined;
  return row ? rowToEnvelope(row) : null;
}

export async function getEnvelopeBySeedRow(seedRowId: string, db: ActusDb = getDb()): Promise<EsignEnvelope | null> {
  const row = await db.prepare("SELECT * FROM esign_envelopes WHERE seed_row_id = ?").get(seedRowId) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToEnvelope(row) : null;
}

/** The signing envelope for one quote, if the quote was sent for
 *  signature. Needs migration 0008 (the quote_id column). */
export async function getEnvelopeByQuoteId(quoteId: string, db: ActusDb = getDb()): Promise<EsignEnvelope | null> {
  const row = await db.prepare("SELECT * FROM esign_envelopes WHERE quote_id = ?").get(quoteId) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToEnvelope(row) : null;
}

export async function getEnvelopeFields(envelopeId: string, db: ActusDb = getDb()): Promise<EsignFieldRow[]> {
  const rows = await db.prepare("SELECT * FROM esign_fields WHERE envelope_id = ? ORDER BY id ASC").all(envelopeId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    envelopeId: String(r.envelope_id),
    type: String(r.type),
    page: Number(r.page),
    x: Number(r.x),
    y: Number(r.y),
    width: Number(r.width),
    height: Number(r.height),
    value: r.value ? String(r.value) : null,
  }));
}

export async function listAudit(envelopeId: string, db: ActusDb = getDb()): Promise<EsignAuditRow[]> {
  const rows = await db.prepare("SELECT * FROM esign_audit WHERE envelope_id = ? ORDER BY created_at ASC, id ASC").all(envelopeId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    envelopeId: String(r.envelope_id),
    event: String(r.event),
    actor: String(r.actor),
    detail: String(r.detail || ""),
    ip: r.ip ? String(r.ip) : null,
    createdAt: String(r.created_at),
  }));
}

export async function addAudit(
  db: ActusDb,
  envelopeId: string,
  event: string,
  actor: string,
  detail: string,
  ip: string | null
): Promise<void> {
  const n = await db.prepare("SELECT COUNT(*) AS c FROM esign_audit WHERE envelope_id = ?").get(envelopeId) as { c: number };
  await db.prepare("INSERT INTO esign_audit (id, envelope_id, event, actor, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    envelopeId + "-a" + (n.c + 1),
    envelopeId,
    event,
    actor,
    detail,
    ip,
    new Date().toISOString()
  );
}

export async function setEnvelopeStatus(
  envelopeId: string,
  status: EsignStatus,
  patch: { viewedAt?: string; signedAt?: string; signerIp?: string | null; contentHash?: string; signedFileName?: string } = {},
  db: ActusDb = getDb()
): Promise<void> {
  const sets: string[] = ["status = ?"];
  const args: (string | number | null)[] = [status];
  if (patch.viewedAt) { sets.push("viewed_at = ?"); args.push(patch.viewedAt); }
  if (patch.signedAt) { sets.push("signed_at = ?"); args.push(patch.signedAt); }
  if (patch.signerIp) { sets.push("signer_ip = ?"); args.push(patch.signerIp); }
  if (patch.contentHash) { sets.push("content_hash = ?"); args.push(patch.contentHash); }
  if (patch.signedFileName) { sets.push("signed_file_name = ?"); args.push(patch.signedFileName); }
  args.push(envelopeId);
  await db.prepare("UPDATE esign_envelopes SET " + sets.join(", ") + " WHERE id = ?").run(...args);
}

/** Keep the list row in sales:e-signatures-and-contracts in step with the
 *  envelope: its Status cell is the one the user already watches. */
export async function syncSeedRowStatus(seedRowId: string, status: string, db: ActusDb = getDb()): Promise<void> {
  const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(ESIGN_DB_KEY, seedRowId) as
    | { cells: string }
    | undefined;
  if (!row) return;
  const cells = JSON.parse(row.cells) as unknown[];
  cells[3] = status;
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), ESIGN_DB_KEY, seedRowId);
}
