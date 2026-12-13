// E-signature storage: envelopes, placed fields, and the audit trail.
// Envelopes live in their own tables. The matching row in
// sales:e-signatures-and-contracts is the list the user already sees,
// and its Status cell is kept in step with the envelope status.
//
// Rules that hold everywhere in this file:
//   - An envelope belongs to one business. Reads and writes for the
//     sender check the business tag, so signing records never cross
//     businesses.
//   - Drafts hold no signing link. Sending stores only the SHA-256
//     hash of the link token plus the expiry moment. The plain token
//     leaves this file in the send and reminder results and is stored
//     nowhere.
//   - A reminder replaces the token hash, so the earlier link stops
//     working as soon as the fresh link exists.
//   - Audit details pass through redactAuditDetail, so a token value
//     never lands in the trail.
//
// A database that predates migration 0017 gets the new columns from
// ensureEsignSchema on first use, the same runtime guard the bank
// feed uses. The doctor also applies the migration on launch.

import { getDb } from "./db";
import {
  ESIGN_DB_KEY,
  canRemind,
  canTransition,
  effectiveStatus,
  hashToken,
  isTokenExpired,
  newEnvelopeToken,
  redactAuditDetail,
  tokenExpiresAt,
  validateExpiryDays,
  type EsignFieldInput,
  type EsignStatus,
} from "./esign";
import type { ActusDb } from "./db";

export type EsignEnvelope = {
  id: string;
  seedRowId: string | null;
  title: string;
  /** Business tag the envelope belongs to, for example Entity 1.
   *  Screens show the business name for this tag. */
  entity: string;
  companyId: string | null;
  dealId: string | null;
  /** Quote this envelope signs, for proposal envelopes (feature f19).
   *  Null for PDF contract envelopes. */
  quoteId: string | null;
  fileName: string | null;
  status: string;
  /** True while a live signing link hash is stored. The plain token
   *  itself is never read back from the database. */
  hasToken: boolean;
  signerName: string | null;
  signerEmail: string | null;
  createdAt: string;
  createdBy: string | null;
  sentAt: string | null;
  viewedAt: string | null;
  signedAt: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  expiresAt: string | null;
  lastRemindedAt: string | null;
  reminderCount: number;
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

function textOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function rowToEnvelope(r: Record<string, unknown>): EsignEnvelope {
  return {
    id: String(r.id),
    seedRowId: textOrNull(r.seed_row_id),
    title: String(r.title),
    entity: String(r.entity || "Entity 1"),
    companyId: textOrNull(r.company_id),
    dealId: textOrNull(r.deal_id),
    quoteId: textOrNull(r.quote_id),
    fileName: textOrNull(r.file_name),
    status: String(r.status),
    hasToken: Boolean(r.token_hash || r.token),
    signerName: textOrNull(r.signer_name),
    signerEmail: textOrNull(r.signer_email),
    createdAt: String(r.created_at),
    createdBy: textOrNull(r.created_by),
    sentAt: textOrNull(r.sent_at),
    viewedAt: textOrNull(r.viewed_at),
    signedAt: textOrNull(r.signed_at),
    declinedAt: textOrNull(r.declined_at),
    declineReason: textOrNull(r.decline_reason),
    expiresAt: textOrNull(r.expires_at),
    lastRemindedAt: textOrNull(r.last_reminded_at),
    reminderCount: Number(r.reminder_count ?? 0) || 0,
    signerIp: textOrNull(r.signer_ip),
    contentHash: textOrNull(r.content_hash),
    signedFileName: textOrNull(r.signed_file_name),
  };
}

const ensuredDbs = new WeakSet<object>();

/** Add the migration 0017 columns when they are missing. Idempotent.
 *  Runs once per database handle in this process. */
export async function ensureEsignSchema(db: ActusDb = getDb()): Promise<void> {
  if (ensuredDbs.has(db as object)) return;
  await db.exec(
    "ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS entity TEXT NOT NULL DEFAULT 'Entity 1';" +
      "ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS token_hash TEXT;" +
      "ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS expires_at TEXT;" +
      "ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS declined_at TEXT;" +
      "ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS decline_reason TEXT;" +
      "ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS last_reminded_at TEXT;" +
      "ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS reminder_count INTEGER NOT NULL DEFAULT 0;" +
      "ALTER TABLE esign_envelopes ADD COLUMN IF NOT EXISTS created_by TEXT;" +
      "ALTER TABLE esign_envelopes ALTER COLUMN token DROP NOT NULL;"
  );
  ensuredDbs.add(db as object);
}

export async function nextEnvelopeId(db: ActusDb): Promise<string> {
  const rows = (await db.prepare("SELECT id FROM esign_envelopes").all()) as { id: string }[];
  let max = 0;
  for (const r of rows) {
    const m = r.id.match(/^ev(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return "ev" + (max + 1);
}

export type CreateEnvelopeInput = {
  title: string;
  entity: string;
  companyId: string | null;
  dealId: string | null;
  /** Null for proposal envelopes (feature f19): the proposal document
   *  itself is what gets accepted, there is no PDF to sign. */
  fileName: string | null;
  signerName: string | null;
  signerEmail: string | null;
  contentHash: string;
  seedRowId: string | null;
  /** No placed fields for a proposal envelope: there is no PDF page
   *  to place them on. Defaults to none. */
  fields?: EsignFieldInput[];
  /** Quote this envelope signs, for proposal envelopes. */
  quoteId?: string | null;
  /** Draft by default. Send in the same step by passing Sent with a
   *  plain token; only its hash is stored. */
  status?: EsignStatus;
  plainToken?: string | null;
  expiryDays?: unknown;
  createdBy?: string | null;
  now?: Date;
};

export type CreateEnvelopeResult = {
  envelope: EsignEnvelope;
  /** The plain signing token, present only when the envelope was
   *  created already sent. Shown once to the sender. */
  token: string | null;
  signingUrl: string | null;
};

export async function createEnvelope(
  input: CreateEnvelopeInput,
  db: ActusDb = getDb()
): Promise<CreateEnvelopeResult> {
  await ensureEsignSchema(db);
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const status: EsignStatus = input.status ?? "Draft";
  const sending = status === "Sent";
  const token = sending ? input.plainToken || newEnvelopeToken() : null;
  const expiresAt = sending ? tokenExpiresAt(now, validateExpiryDays(input.expiryDays)) : null;
  const id = await nextEnvelopeId(db);
  const fields = input.fields ?? [];
  await db.exec("BEGIN");
  try {
    await db
      .prepare(
        "INSERT INTO esign_envelopes (id, seed_row_id, title, entity, company_id, deal_id, quote_id, file_name, status, token, token_hash, expires_at, signer_name, signer_email, created_at, created_by, sent_at, viewed_at, signed_at, signer_ip, content_hash, signed_file_name) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL)"
      )
      .run(
        id,
        input.seedRowId,
        input.title,
        input.entity || "Entity 1",
        input.companyId,
        input.dealId,
        input.quoteId ?? null,
        input.fileName,
        status,
        token ? hashToken(token) : null,
        expiresAt,
        input.signerName,
        input.signerEmail,
        nowIso,
        input.createdBy ?? null,
        sending ? nowIso : null,
        input.contentHash
      );
    const insertField = db.prepare(
      "INSERT INTO esign_fields (id, envelope_id, type, page, x, y, width, height, value) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)"
    );
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      await insertField.run(id + "-f" + (i + 1), id, f.type, f.page, f.x, f.y, f.width, f.height);
    }
    const who = input.signerName || input.signerEmail || "the recipient";
    await addAudit(
      db,
      id,
      sending ? "sent" : "draft_created",
      input.createdBy || "Sender",
      sending
        ? "Signing link sent to " + who + ". The link expires " + String(expiresAt).slice(0, 10) + "."
        : "Draft saved for " + who + ".",
      null
    );
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const saved = await getEnvelopeById(id, db);
  if (!saved) throw new Error("Could not save the envelope.");
  return { envelope: saved, token, signingUrl: token ? "/sign/" + token : null };
}

export async function getEnvelopeById(id: string, db: ActusDb = getDb()): Promise<EsignEnvelope | null> {
  await ensureEsignSchema(db);
  const row = (await db.prepare("SELECT * FROM esign_envelopes WHERE id = ?").get(id)) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToEnvelope(row) : null;
}

/** Sender read with the business check. An envelope from another
 *  business reads as missing. */
export async function getEnvelopeForBusiness(
  id: string,
  entity: string,
  db: ActusDb = getDb()
): Promise<EsignEnvelope | null> {
  const envelope = await getEnvelopeById(id, db);
  if (!envelope || envelope.entity !== entity) return null;
  return envelope;
}

/** Signer read by link token. Matches the stored hash. A plain token
 *  stored by the first signing flow still matches once and is then
 *  replaced by its hash, so old links keep working and no working
 *  link stays in the database. */
export async function getEnvelopeByToken(token: string, db: ActusDb = getDb()): Promise<EsignEnvelope | null> {
  await ensureEsignSchema(db);
  const wanted = token.trim();
  if (!wanted) return null;
  const row = (await db
    .prepare("SELECT * FROM esign_envelopes WHERE token_hash = ? OR token = ?")
    .get(hashToken(wanted), wanted)) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (row.token && String(row.token) === wanted) {
    await db
      .prepare("UPDATE esign_envelopes SET token_hash = ?, token = NULL WHERE id = ?")
      .run(hashToken(wanted), String(row.id));
    row.token_hash = hashToken(wanted);
    row.token = null;
  }
  return rowToEnvelope(row);
}

/** The newest envelope for one document list row. A declined document
 *  can start again, so older envelopes stay as history. */
export async function getEnvelopeBySeedRow(
  seedRowId: string,
  db: ActusDb = getDb()
): Promise<EsignEnvelope | null> {
  await ensureEsignSchema(db);
  const row = (await db
    .prepare("SELECT * FROM esign_envelopes WHERE seed_row_id = ? ORDER BY created_at DESC, id DESC LIMIT 1")
    .get(seedRowId)) as Record<string, unknown> | undefined;
  return row ? rowToEnvelope(row) : null;
}

/** The newest signing envelope for one quote, if the quote was sent
 *  for signature. */
export async function getEnvelopeByQuoteId(
  quoteId: string,
  db: ActusDb = getDb()
): Promise<EsignEnvelope | null> {
  await ensureEsignSchema(db);
  const row = (await db
    .prepare("SELECT * FROM esign_envelopes WHERE quote_id = ? ORDER BY created_at DESC, id DESC LIMIT 1")
    .get(quoteId)) as Record<string, unknown> | undefined;
  return row ? rowToEnvelope(row) : null;
}

/** Every envelope for one business, newest first. */
export async function listEnvelopes(entity: string, db: ActusDb = getDb()): Promise<EsignEnvelope[]> {
  await ensureEsignSchema(db);
  const rows = (await db
    .prepare("SELECT * FROM esign_envelopes WHERE entity = ? ORDER BY created_at DESC, id DESC")
    .all(entity)) as Record<string, unknown>[];
  return rows.map(rowToEnvelope);
}

export type EsignReminder = {
  envelope: EsignEnvelope;
  status: string;
  daysWaiting: number;
};

/** The reminders list for one business: envelopes still waiting on
 *  the signer plus expired ones that need a fresh link. Oldest sent
 *  first, so the longest wait sits at the top. */
export async function listReminders(
  entity: string,
  db: ActusDb = getDb(),
  now: Date = new Date()
): Promise<EsignReminder[]> {
  const envelopes = await listEnvelopes(entity, db);
  return envelopes
    .map((envelope) => ({ envelope, status: effectiveStatus(envelope, now) }))
    .filter((r) => canRemind(r.status))
    .map((r) => {
      const since = r.envelope.sentAt ? Date.parse(r.envelope.sentAt) : NaN;
      const daysWaiting = Number.isFinite(since)
        ? Math.max(0, Math.floor((now.getTime() - since) / (24 * 60 * 60 * 1000)))
        : 0;
      return { envelope: r.envelope, status: r.status, daysWaiting };
    })
    .sort((a, b) => String(a.envelope.sentAt || "").localeCompare(String(b.envelope.sentAt || "")));
}

export async function getEnvelopeFields(
  envelopeId: string,
  db: ActusDb = getDb()
): Promise<EsignFieldRow[]> {
  const rows = (await db
    .prepare("SELECT * FROM esign_fields WHERE envelope_id = ? ORDER BY id ASC")
    .all(envelopeId)) as Record<string, unknown>[];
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
  const rows = (await db
    .prepare("SELECT * FROM esign_audit WHERE envelope_id = ? ORDER BY created_at ASC, id ASC")
    .all(envelopeId)) as Record<string, unknown>[];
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
  const n = (await db
    .prepare("SELECT COUNT(*) AS c FROM esign_audit WHERE envelope_id = ?")
    .get(envelopeId)) as { c: number };
  await db
    .prepare(
      "INSERT INTO esign_audit (id, envelope_id, event, actor, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      envelopeId + "-a" + (n.c + 1),
      envelopeId,
      event,
      actor,
      redactAuditDetail(detail),
      ip,
      new Date().toISOString()
    );
}

export type EnvelopePatch = {
  viewedAt?: string;
  signedAt?: string;
  signerIp?: string | null;
  contentHash?: string;
  signedFileName?: string;
  declinedAt?: string;
  declineReason?: string;
  clearToken?: boolean;
};

export async function setEnvelopeStatus(
  envelopeId: string,
  status: EsignStatus,
  patch: EnvelopePatch = {},
  db: ActusDb = getDb()
): Promise<void> {
  await ensureEsignSchema(db);
  const sets: string[] = ["status = ?"];
  const args: (string | number | null)[] = [status];
  if (patch.viewedAt) {
    sets.push("viewed_at = ?");
    args.push(patch.viewedAt);
  }
  if (patch.signedAt) {
    sets.push("signed_at = ?");
    args.push(patch.signedAt);
  }
  if (patch.signerIp) {
    sets.push("signer_ip = ?");
    args.push(patch.signerIp);
  }
  if (patch.contentHash) {
    sets.push("content_hash = ?");
    args.push(patch.contentHash);
  }
  if (patch.signedFileName) {
    sets.push("signed_file_name = ?");
    args.push(patch.signedFileName);
  }
  if (patch.declinedAt) {
    sets.push("declined_at = ?");
    args.push(patch.declinedAt);
  }
  if (patch.declineReason !== undefined) {
    sets.push("decline_reason = ?");
    args.push(patch.declineReason);
  }
  if (patch.clearToken) {
    sets.push("token_hash = NULL", "token = NULL");
  }
  args.push(envelopeId);
  await db.prepare("UPDATE esign_envelopes SET " + sets.join(", ") + " WHERE id = ?").run(...args);
}

/** Write an open envelope past its expiry back as Expired, with the
 *  audit event and the list row kept in step. Returns the envelope
 *  as the reader should see it. */
export async function expireEnvelopeIfNeeded(
  envelope: EsignEnvelope,
  db: ActusDb = getDb(),
  now: Date = new Date()
): Promise<EsignEnvelope> {
  if (!isTokenExpired(envelope, now)) return envelope;
  await setEnvelopeStatus(envelope.id, "Expired", {}, db);
  await addAudit(
    db,
    envelope.id,
    "expired",
    "Actus",
    "The signing link expired on " + String(envelope.expiresAt).slice(0, 10) + ".",
    null
  );
  if (envelope.seedRowId) await syncSeedRowStatus(envelope.seedRowId, "Expired", db);
  return { ...envelope, status: "Expired" };
}

export type SendResult = {
  envelope: EsignEnvelope;
  token: string;
  signingUrl: string;
  expiresAt: string;
};

/**
 * Send a draft, or send an expired envelope again. Makes a fresh
 * token, stores only its hash with the expiry, and returns the plain
 * link once for the sender to copy.
 */
export async function sendEnvelope(
  envelopeId: string,
  input: { actor: string; expiryDays?: unknown; now?: Date },
  db: ActusDb = getDb()
): Promise<SendResult> {
  await ensureEsignSchema(db);
  const now = input.now ?? new Date();
  let envelope = await getEnvelopeById(envelopeId, db);
  if (!envelope) throw new Error("That signing record could not be found.");
  envelope = await expireEnvelopeIfNeeded(envelope, db, now);
  if (!canTransition(envelope.status, "Sent")) {
    throw new Error(
      envelope.status === "Signed"
        ? "This document is already signed."
        : envelope.status === "Declined"
          ? "This document was declined. Start a new draft to send it again."
          : "This document is already sent. Create a reminder link to send it again."
    );
  }
  const token = newEnvelopeToken();
  const expiresAt = tokenExpiresAt(now, validateExpiryDays(input.expiryDays));
  await db
    .prepare(
      "UPDATE esign_envelopes SET status = 'Sent', token = NULL, token_hash = ?, expires_at = ?, sent_at = ?, viewed_at = NULL WHERE id = ?"
    )
    .run(hashToken(token), expiresAt, now.toISOString(), envelopeId);
  const who = envelope.signerName || envelope.signerEmail || "the recipient";
  await addAudit(
    db,
    envelopeId,
    "sent",
    input.actor,
    "Signing link sent to " + who + ". The link expires " + expiresAt.slice(0, 10) + ".",
    null
  );
  if (envelope.seedRowId) {
    await syncSeedRowStatus(envelope.seedRowId, "Sent", db);
    await syncSeedRowSentDate(envelope.seedRowId, now.toISOString().slice(0, 10), db);
  }
  const saved = await getEnvelopeById(envelopeId, db);
  if (!saved) throw new Error("Could not save the envelope.");
  return { envelope: saved, token, signingUrl: "/sign/" + token, expiresAt };
}

/**
 * Manual reminder: make a fresh signing link for an envelope still
 * waiting, record when the reminder was made, and hand the sender
 * the link to copy. The earlier link stops working right away
 * because only the new hash is stored. An expired envelope goes
 * back to Sent with the fresh link.
 */
export async function remindEnvelope(
  envelopeId: string,
  input: { actor: string; expiryDays?: unknown; now?: Date },
  db: ActusDb = getDb()
): Promise<SendResult> {
  await ensureEsignSchema(db);
  const now = input.now ?? new Date();
  let envelope = await getEnvelopeById(envelopeId, db);
  if (!envelope) throw new Error("That signing record could not be found.");
  envelope = await expireEnvelopeIfNeeded(envelope, db, now);
  if (!canRemind(envelope.status)) {
    throw new Error(
      envelope.status === "Draft"
        ? "Send this draft first, then reminders can follow."
        : envelope.status === "Signed"
          ? "This document is already signed."
          : "This document was declined. Start a new draft to send it again."
    );
  }
  const token = newEnvelopeToken();
  const expiresAt = tokenExpiresAt(now, validateExpiryDays(input.expiryDays));
  const nextStatus = envelope.status === "Expired" ? "Sent" : envelope.status;
  await db
    .prepare(
      "UPDATE esign_envelopes SET status = ?, token = NULL, token_hash = ?, expires_at = ?, last_reminded_at = ?, reminder_count = reminder_count + 1 WHERE id = ?"
    )
    .run(nextStatus, hashToken(token), expiresAt, now.toISOString(), envelopeId);
  const who = envelope.signerName || envelope.signerEmail || "the recipient";
  await addAudit(
    db,
    envelopeId,
    "reminder",
    input.actor,
    "Reminder link created for " + who + ". The earlier link no longer works. The new link expires " +
      expiresAt.slice(0, 10) +
      ".",
    null
  );
  if (envelope.seedRowId && nextStatus === "Sent" && envelope.status === "Expired") {
    await syncSeedRowStatus(envelope.seedRowId, "Sent", db);
    await syncSeedRowSentDate(envelope.seedRowId, now.toISOString().slice(0, 10), db);
  }
  const saved = await getEnvelopeById(envelopeId, db);
  if (!saved) throw new Error("Could not save the envelope.");
  return { envelope: saved, token, signingUrl: "/sign/" + token, expiresAt };
}

/** Decline an open envelope with the recipient reason. The link hash
 *  is cleared, so the signing link stops working at once. */
export async function declineEnvelope(
  envelopeId: string,
  input: { signerName: string; reason: string; ip: string | null; now?: Date },
  db: ActusDb = getDb()
): Promise<EsignEnvelope> {
  await ensureEsignSchema(db);
  const now = input.now ?? new Date();
  let envelope = await getEnvelopeById(envelopeId, db);
  if (!envelope) throw new Error("That signing record could not be found.");
  envelope = await expireEnvelopeIfNeeded(envelope, db, now);
  if (!canTransition(envelope.status, "Declined")) {
    throw new Error(
      envelope.status === "Signed"
        ? "This document is already signed."
        : envelope.status === "Declined"
          ? "This document was already declined."
          : envelope.status === "Expired"
            ? "This signing link has expired. Ask the sender for a fresh link."
            : "This document has not been sent yet."
    );
  }
  await setEnvelopeStatus(
    envelopeId,
    "Declined",
    {
      declinedAt: now.toISOString(),
      declineReason: input.reason,
      signerIp: input.ip,
      clearToken: true,
    },
    db
  );
  await addAudit(
    db,
    envelopeId,
    "declined",
    input.signerName,
    "Declined by " + input.signerName + ". Reason: " + input.reason,
    input.ip
  );
  if (envelope.seedRowId) await syncSeedRowStatus(envelope.seedRowId, "Declined", db);
  const saved = await getEnvelopeById(envelopeId, db);
  if (!saved) throw new Error("Could not save the envelope.");
  return saved;
}

/** Change the recipient on a draft. Sent envelopes keep the recipient
 *  they were sent to. */
export async function updateDraftRecipient(
  envelopeId: string,
  input: { signerName: string; signerEmail: string; actor: string },
  db: ActusDb = getDb()
): Promise<EsignEnvelope> {
  await ensureEsignSchema(db);
  const envelope = await getEnvelopeById(envelopeId, db);
  if (!envelope) throw new Error("That signing record could not be found.");
  if (envelope.status !== "Draft") {
    throw new Error("Only a draft can change recipient. This one is " + envelope.status + ".");
  }
  await db
    .prepare("UPDATE esign_envelopes SET signer_name = ?, signer_email = ? WHERE id = ?")
    .run(input.signerName, input.signerEmail, envelopeId);
  await addAudit(
    db,
    envelopeId,
    "draft_updated",
    input.actor,
    "Draft recipient set to " + input.signerName + " (" + input.signerEmail + ").",
    null
  );
  const saved = await getEnvelopeById(envelopeId, db);
  if (!saved) throw new Error("Could not save the envelope.");
  return saved;
}

/** The business name a screen shows for a business tag, from the
 *  entities list. Falls back to the tag with its number removed, so
 *  screens show a name in place of an entity number. */
export async function businessNameForEntity(entity: string, db: ActusDb = getDb()): Promise<string> {
  try {
    const rows = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = ?")
      .all("users:entities")) as { cells: string }[];
    for (const row of rows) {
      const cells = JSON.parse(row.cells) as unknown[];
      if (String(cells[1] ?? "") === entity && String(cells[2] ?? "").trim()) {
        return String(cells[2]).trim();
      }
    }
  } catch {
    // Fall through to the tag based name below.
  }
  return entity.replace(/^Entity \d+\s*·?\s*/, "") || "Another business";
}

/** Keep the list row in sales:e-signatures-and-contracts in step with
 *  the envelope: its Status cell is the one the user already watches.
 *  Cells are [id, Document, Company, Status, Sent, Entity]. */
export async function syncSeedRowStatus(
  seedRowId: string,
  status: string,
  db: ActusDb = getDb()
): Promise<void> {
  const row = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get(ESIGN_DB_KEY, seedRowId)) as { cells: string } | undefined;
  if (!row) return;
  const cells = JSON.parse(row.cells) as unknown[];
  cells[3] = status;
  await db
    .prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
    .run(JSON.stringify(cells), ESIGN_DB_KEY, seedRowId);
}

/** Keep the Sent date cell in step when a draft goes out. */
export async function syncSeedRowSentDate(
  seedRowId: string,
  sentDate: string,
  db: ActusDb = getDb()
): Promise<void> {
  const row = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get(ESIGN_DB_KEY, seedRowId)) as { cells: string } | undefined;
  if (!row) return;
  const cells = JSON.parse(row.cells) as unknown[];
  cells[4] = sentDate;
  await db
    .prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
    .run(JSON.stringify(cells), ESIGN_DB_KEY, seedRowId);
}

/** The public summary a sender screen reads. Carries no token and no
 *  token hash. */
export function envelopeSummary(envelope: EsignEnvelope, businessName: string, now: Date = new Date()) {
  return {
    id: envelope.id,
    seedRowId: envelope.seedRowId,
    quoteId: envelope.quoteId,
    title: envelope.title,
    entity: envelope.entity,
    businessName,
    status: effectiveStatus(envelope, now),
    signerName: envelope.signerName,
    signerEmail: envelope.signerEmail,
    fileName: envelope.fileName,
    createdAt: envelope.createdAt,
    createdBy: envelope.createdBy,
    sentAt: envelope.sentAt,
    viewedAt: envelope.viewedAt,
    signedAt: envelope.signedAt,
    declinedAt: envelope.declinedAt,
    declineReason: envelope.declineReason,
    expiresAt: envelope.expiresAt,
    lastRemindedAt: envelope.lastRemindedAt,
    reminderCount: envelope.reminderCount,
    contentHash: envelope.contentHash,
    signedFileName: envelope.signedFileName,
    signedStorage: envelope.signedFileName
      ? "Supabase Storage bucket actus-uploads, object " + envelope.signedFileName
      : null,
  };
}

/** Refresh the stored content hash. Used when a proposal draft is
 *  sent, so the snapshot the signer accepts is the proposal as it
 *  stands at send time. */
export async function updateEnvelopeContentHash(
  envelopeId: string,
  contentHash: string,
  db: ActusDb = getDb()
): Promise<void> {
  await ensureEsignSchema(db);
  await db
    .prepare("UPDATE esign_envelopes SET content_hash = ? WHERE id = ?")
    .run(contentHash, envelopeId);
}
