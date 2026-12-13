// Draft creation for e-signatures, from a document or from a quote.
//
// A document draft points at a PDF already uploaded through
// /api/uploads and at its row in sales:e-signatures-and-contracts.
// A quote draft points at the quote itself: the proposal document is
// what the signer accepts, so there is no PDF and no placed fields.
//
// One open envelope per document or quote. Saving a draft over an
// open draft updates the recipient. A declined envelope stays as
// history and a fresh draft starts beside it.

import { localToday } from "./crm-server";
import {
  ESIGN_DB_KEY,
  contentHash,
  defaultFields,
  effectiveStatus,
  validateFields,
  validateRecipient,
  type EsignFieldInput,
} from "./esign";
import {
  createEnvelope,
  expireEnvelopeIfNeeded,
  getEnvelopeByQuoteId,
  getEnvelopeBySeedRow,
  sendEnvelope,
  syncSeedRowSentDate,
  syncSeedRowStatus,
  updateDraftRecipient,
  type EsignEnvelope,
} from "./esign-store";
import { loadProposal, proposalAcceptanceHash } from "./proposals";
import { readUploadBytes } from "./uploads";
import type { ActusDb } from "./db";

export type DraftResult = {
  envelope: EsignEnvelope;
  seedRowId: string | null;
  alreadyDraft: boolean;
};

async function nextSeedRowId(db: ActusDb): Promise<string> {
  const existing = (await db
    .prepare("SELECT id FROM seed_rows WHERE db_key = ?")
    .all(ESIGN_DB_KEY)) as { id: string }[];
  let max = 0;
  for (const r of existing) {
    const m = r.id.match(/^es(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return "es" + (max + 1);
}

async function insertDocumentRow(
  db: ActusDb,
  input: { title: string; companyId: string | null; entity: string; status: string; actor: string }
): Promise<string> {
  const seedRowId = await nextSeedRowId(db);
  const companyMarker = input.companyId ? "@co:" + input.companyId : "";
  const pos = (await db
    .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?")
    .get(ESIGN_DB_KEY)) as { m: number };
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
    .run(
      ESIGN_DB_KEY,
      seedRowId,
      JSON.stringify([
        seedRowId,
        input.title,
        companyMarker,
        input.status,
        input.status === "Sent" ? localToday() : "",
        input.entity,
      ]),
      pos.m + 1
    );
  await db
    .prepare(
      "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
    )
    .run(ESIGN_DB_KEY, seedRowId, localToday(), input.actor, localToday(), input.actor);
  return seedRowId;
}

/** The document list row a draft belongs to, with its business tag. */
export async function readDocumentRow(
  db: ActusDb,
  seedRowId: string
): Promise<{ title: string; companyId: string | null; entity: string; status: string } | null> {
  const row = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get(ESIGN_DB_KEY, seedRowId)) as { cells: string } | undefined;
  if (!row) return null;
  const cells = JSON.parse(row.cells) as unknown[];
  const company = String(cells[2] ?? "");
  return {
    title: String(cells[1] ?? "Document"),
    companyId: company.startsWith("@co:") ? company.slice(4) : null,
    status: String(cells[3] ?? ""),
    entity: String(cells[5] ?? "") || "Entity 1",
  };
}

function openEnvelopeError(envelope: EsignEnvelope): string {
  const status = effectiveStatus(envelope);
  if (status === "Signed") return "This document is already signed.";
  if (status === "Expired") {
    return "The signing link for this document expired. Create a reminder link to send a fresh one.";
  }
  return "This document is already sent. Create a reminder link to send it again.";
}

export async function createDocumentDraft(
  db: ActusDb,
  input: {
    entity: string;
    actor: string;
    title?: string;
    companyId?: string | null;
    dealId?: string | null;
    seedRowId?: string | null;
    fileName: string;
    signerName: unknown;
    signerEmail: unknown;
    fields?: unknown;
    sendNow?: boolean;
    expiryDays?: unknown;
  }
): Promise<DraftResult & { token: string | null; signingUrl: string | null; expiresAt: string | null }> {
  const recipient = validateRecipient(input.signerName, input.signerEmail);
  const bytes = await readUploadBytes(input.fileName);
  if (!bytes) throw new Error("That uploaded PDF could not be found. Upload it again.");
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new Error("That file is not a PDF.");
  }
  const fields: EsignFieldInput[] = validateFields(
    input.fields === undefined ? defaultFields() : input.fields
  );

  let seedRowId = input.seedRowId ?? null;
  let title = (input.title || "").trim();
  let companyId = input.companyId ?? null;
  if (seedRowId) {
    const row = await readDocumentRow(db, seedRowId);
    if (!row) throw new Error("That document could not be found.");
    if (row.entity !== input.entity) {
      throw new Error("That document belongs to another business.");
    }
    title = title || row.title;
    companyId = companyId ?? row.companyId;
    const existing = await getEnvelopeBySeedRow(seedRowId, db);
    if (existing) {
      const current = await expireEnvelopeIfNeeded(existing, db);
      if (current.status === "Draft") {
        const updated = await updateDraftRecipient(
          current.id,
          { ...recipient, actor: input.actor },
          db
        );
        if (!input.sendNow) {
          return { envelope: updated, seedRowId, alreadyDraft: true, token: null, signingUrl: null, expiresAt: null };
        }
        const sent = await sendEnvelope(
          updated.id,
          { actor: input.actor, expiryDays: input.expiryDays },
          db
        );
        return {
          envelope: sent.envelope,
          seedRowId,
          alreadyDraft: true,
          token: sent.token,
          signingUrl: sent.signingUrl,
          expiresAt: sent.expiresAt,
        };
      }
      if (current.status !== "Declined") throw new Error(openEnvelopeError(current));
    }
  }
  if (!title) throw new Error("Give the document a title first.");
  if (!seedRowId) {
    seedRowId = await insertDocumentRow(db, {
      title,
      companyId,
      entity: input.entity,
      status: input.sendNow ? "Sent" : "Draft",
      actor: input.actor,
    });
  }
  const created = await createEnvelope(
    {
      title,
      entity: input.entity,
      companyId,
      dealId: input.dealId ?? null,
      fileName: input.fileName,
      signerName: recipient.signerName,
      signerEmail: recipient.signerEmail,
      contentHash: contentHash(bytes),
      seedRowId,
      fields,
      status: input.sendNow ? "Sent" : "Draft",
      expiryDays: input.expiryDays,
      createdBy: input.actor,
    },
    db
  );
  // The document list row is the status the sender watches. A draft
  // or a sent envelope created for an existing row keeps that row in
  // step, the same way sendEnvelope and remindEnvelope do. A fresh
  // row already carries the status from insertDocumentRow.
  if (seedRowId) {
    await syncSeedRowStatus(seedRowId, created.envelope.status, db);
    if (input.sendNow) {
      await syncSeedRowSentDate(seedRowId, new Date().toISOString().slice(0, 10), db);
    }
  }
  return {
    envelope: created.envelope,
    seedRowId,
    alreadyDraft: false,
    token: created.token,
    signingUrl: created.signingUrl,
    expiresAt: created.envelope.expiresAt,
  };
}

export async function createQuoteDraft(
  db: ActusDb,
  input: {
    entity: string;
    actor: string;
    quoteId: string;
    signerName: unknown;
    signerEmail: unknown;
  }
): Promise<DraftResult> {
  const recipient = validateRecipient(input.signerName, input.signerEmail);
  const proposal = await loadProposal(db, input.quoteId);
  if (!proposal) throw new Error("That proposal could not be found.");
  const quote = proposal.quote;
  if ((quote.entity || "Entity 1") !== input.entity) {
    throw new Error("That proposal belongs to another business.");
  }
  if (quote.status === "Accepted") throw new Error("This proposal is already accepted.");
  const existing = await getEnvelopeByQuoteId(input.quoteId, db);
  if (existing) {
    const current = await expireEnvelopeIfNeeded(existing, db);
    if (current.status === "Draft") {
      const updated = await updateDraftRecipient(current.id, { ...recipient, actor: input.actor }, db);
      return { envelope: updated, seedRowId: null, alreadyDraft: true };
    }
    if (current.status !== "Declined") throw new Error(openEnvelopeError(current));
  }
  const companyId = quote.companyRef.startsWith("@co:") ? quote.companyRef.slice(4) : null;
  const created = await createEnvelope(
    {
      title: "Proposal: " + quote.title,
      entity: input.entity,
      companyId,
      dealId: null,
      fileName: null,
      signerName: recipient.signerName,
      signerEmail: recipient.signerEmail,
      contentHash: proposalAcceptanceHash(proposal),
      seedRowId: null,
      fields: [],
      quoteId: input.quoteId,
      status: "Draft",
      createdBy: input.actor,
    },
    db
  );
  return { envelope: created.envelope, seedRowId: null, alreadyDraft: false };
}
