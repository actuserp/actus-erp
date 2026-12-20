// Free DocuSign-style e-signatures (feature f67), built fresh in Actus.
// No Documenso code is used: Documenso is AGPL-3.0 and copying it would
// force Actus to AGPL. The PDF work here uses pdf-lib (MIT).
//
// How it works: the sender saves a draft from a document or a quote,
// names the recipient, then sends it. Sending makes a signing link
// with an expiry date. Only the SHA-256 hash of the link token is
// stored, so the plain link exists in the send response and nowhere
// else in Actus. A reminder makes a fresh link and stops the earlier
// link from working. The recipient opens the link in the browser with
// no account, types or draws a signature, and Actus draws the
// signature onto the PDF, seals the record with a SHA-256 hash of the
// signed file, and writes a full audit trail. The recipient can also
// decline and give a reason. Email sending is deferred: the sender
// copies the link for now.
//
// What this is not: a PAdES certificate seal. That needs a signing
// certificate and a timestamp authority, and it stays for a later round.
// The audit trail plus the content hash is the tamper evidence for now.

import crypto from "node:crypto";

export const ESIGN_DB_KEY = "sales:e-signatures-and-contracts";
export const ESIGN_STATUSES = ["Draft", "Sent", "Viewed", "Signed", "Declined", "Expired"] as const;
export type EsignStatus = (typeof ESIGN_STATUSES)[number];
export type EsignFieldType = "signature" | "initials" | "date" | "text";

export type EsignFieldInput = {
  type: EsignFieldType;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export const ESIGN_FIELD_TYPES: EsignFieldType[] = ["signature", "initials", "date", "text"];

/** How long a signing link stays live when the sender picks nothing. */
export const DEFAULT_EXPIRY_DAYS = 14;
export const MAX_EXPIRY_DAYS = 90;

/** A signing link token: 32 random bytes, hex. Unguessable, and the only
 *  credential a signer needs. The plain token is shown once, in the
 *  send or reminder response. Actus stores only its hash. */
export function newEnvelopeToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

/** SHA-256 hex of a signing link token. This hash is what the database
 *  holds, so a database copy never contains a working signing link. */
export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

/** SHA-256 hex of file bytes: the tamper-evidence seal for a signed PDF. */
export function contentHash(bytes: Buffer | Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/** Clean a sender picked expiry. Whole days, 1 to 90, default 14. */
export function validateExpiryDays(value: unknown): number {
  if (value === undefined || value === null || value === "") return DEFAULT_EXPIRY_DAYS;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
    throw new Error("Link expiry must be a whole number of days from 1 to " + MAX_EXPIRY_DAYS + ".");
  }
  return days;
}

/** The moment a link sent at `from` stops working. */
export function tokenExpiresAt(from: Date, expiryDays: number): string {
  return new Date(from.getTime() + expiryDays * 24 * 60 * 60 * 1000).toISOString();
}

/** True when an open envelope has passed its link expiry. Signed and
 *  declined envelopes keep their outcome past the expiry date. */
export function isTokenExpired(
  envelope: { status: string; expiresAt: string | null },
  now: Date = new Date()
): boolean {
  if (envelope.status !== "Sent" && envelope.status !== "Viewed") return false;
  if (!envelope.expiresAt) return false;
  const expiry = Date.parse(envelope.expiresAt);
  return Number.isFinite(expiry) && expiry <= now.getTime();
}

/** The status a reader should see. An open envelope past its expiry
 *  reads Expired even before a route writes that status back. */
export function effectiveStatus(
  envelope: { status: string; expiresAt: string | null },
  now: Date = new Date()
): string {
  return isTokenExpired(envelope, now) ? "Expired" : envelope.status;
}

/** Recipient check for a draft: a name and a usable email address.
 *  Returns the cleaned pair. Throws with a plain message otherwise. */
export function validateRecipient(name: unknown, email: unknown): { signerName: string; signerEmail: string } {
  const signerName = typeof name === "string" ? name.trim() : "";
  const signerEmail = typeof email === "string" ? email.trim() : "";
  if (!signerName) throw new Error("Add the recipient name first.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(signerEmail)) {
    throw new Error("Add a valid recipient email address.");
  }
  return { signerName, signerEmail };
}

/** Decline reason check: required, kept short enough to read in a list. */
export function validateDeclineReason(value: unknown): string {
  const reason = typeof value === "string" ? value.trim() : "";
  if (!reason) throw new Error("Give a reason for declining.");
  if (reason.length > 500) throw new Error("Keep the decline reason under 500 characters.");
  return reason;
}

/** Roles that read signing records without changing them. This matches
 *  the team channels rule: Viewer and Contractor read, other roles work. */
export const ESIGN_READ_ONLY_ROLES = ["Viewer", "Contractor"] as const;

export function canManageEsign(role: string | null | undefined): boolean {
  if (!role) return false;
  return !(ESIGN_READ_ONLY_ROLES as readonly string[]).includes(role);
}

/** Audit details never carry a token value. Any long hex string in a
 *  detail is replaced before the row is written. */
export function redactAuditDetail(detail: string): string {
  return detail.replace(/\b[0-9a-fA-F]{64}\b/g, "[redacted]");
}

/** Validate placed fields: known type, page 1 or later, fractions inside
 *  the page (0 to 1), and a positive size. Returns the cleaned fields. */
export function validateFields(fields: unknown): EsignFieldInput[] {
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new Error("Place at least one field on the document first.");
  }
  if (fields.length > 50) throw new Error("At most 50 fields per document.");
  return fields.map((f, i) => {
    const row = f as Record<string, unknown>;
    const type = String(row.type || "");
    if (!ESIGN_FIELD_TYPES.includes(type as EsignFieldType)) {
      throw new Error("Field " + (i + 1) + " has an unknown type.");
    }
    const page = Number(row.page ?? 1);
    const x = Number(row.x);
    const y = Number(row.y);
    const width = Number(row.width);
    const height = Number(row.height);
    if (!Number.isFinite(page) || page < 1) throw new Error("Field " + (i + 1) + " has a bad page.");
    for (const [name, v] of [
      ["x", x],
      ["y", y],
      ["width", width],
      ["height", height],
    ] as const) {
      if (!Number.isFinite(v) || v < 0 || v > 1) throw new Error("Field " + (i + 1) + " has a bad " + name + ": use a fraction of the page, 0 to 1.");
    }
    if (width <= 0 || height <= 0) throw new Error("Field " + (i + 1) + " has no size.");
    return { type: type as EsignFieldType, page: Math.floor(page), x, y, width, height };
  });
}

/**
 * Status machine.
 * Draft sends. Sent and Viewed can sign, decline, or expire.
 * Expired can send again with a fresh link. Signed and Declined are
 * final for that envelope. A declined document starts again from a
 * new draft, which keeps each outcome on its own record.
 */
export function canTransition(from: string, to: EsignStatus): boolean {
  const allowed: Record<string, EsignStatus[]> = {
    Draft: ["Sent"],
    Sent: ["Viewed", "Signed", "Declined", "Expired"],
    Viewed: ["Signed", "Declined", "Expired"],
    Expired: ["Sent"],
    Signed: [],
    Declined: [],
  };
  return (allowed[from] ?? []).includes(to);
}

/** A reminder fits an envelope still waiting on the signer, plus an
 *  expired one that needs a fresh link. */
export function canRemind(status: string): boolean {
  return status === "Sent" || status === "Viewed" || status === "Expired";
}

export function isTerminalStatus(status: string): boolean {
  return status === "Signed" || status === "Declined";
}

/** Default field set for a one-signer contract: a signature box and a
 *  date box near the bottom of page 1. The sender moves them in the UI. */
export function defaultFields(): EsignFieldInput[] {
  return [
    { type: "signature", page: 1, x: 0.1, y: 0.82, width: 0.35, height: 0.06 },
    { type: "date", page: 1, x: 0.55, y: 0.82, width: 0.2, height: 0.06 },
  ];
}

// A-plan 29 guards (Dec 20, 2026): invitation scope, revocation on
// replacement, tamper-evident completion, and portal visibility.

/** A signing link is scoped to one business, one recipient, and one
 * document version. Replacement, revocation, or the exact expiry
 * moment each deny, and a signed envelope cannot sign again. */
export function signingAccessDecision(input: {
  envelope: {
    entity: string; recipientEmail: string; documentVersion: number;
    status: string; expiresAt: string; revokedAt?: string; replacedByVersion?: number;
  };
  entity: string;
  recipientEmail: string;
  documentVersion: number;
  now: string;
}) {
  const e = input.envelope;
  const deny = (reason: string) => ({ allowed: false, reason });
  if (e.revokedAt) return deny("This signing link was revoked.");
  if (e.replacedByVersion !== undefined && e.replacedByVersion !== e.documentVersion) {
    return deny("A newer version replaced this document. Use the latest link.");
  }
  if (e.entity !== input.entity) return deny("This link belongs to a different business.");
  if (e.recipientEmail.trim().toLowerCase() !== input.recipientEmail.trim().toLowerCase()) {
    return deny("This link was sent to a different recipient.");
  }
  if (e.documentVersion !== input.documentVersion) return deny("This link is for a different document version.");
  if (isTerminalStatus(e.status)) return deny(`This document is already ${e.status.toLowerCase()}.`);
  const now = Date.parse(input.now);
  const expiry = Date.parse(e.expiresAt);
  if (!Number.isFinite(now) || !Number.isFinite(expiry) || now >= expiry) return deny("This signing link expired.");
  return { allowed: true, reason: "scoped link active" };
}

/** Completion receipt binds signer, consent time, document version,
 * and final artifact digest. Any later change breaks verification. */
export function esignCompletionReceipt(input: {
  envelopeId: string; signerEmail: string; consentAt: string;
  documentVersion: number; artifactBytes: Uint8Array;
}) {
  const artifactDigest = contentHash(input.artifactBytes);
  const receiptDigest = crypto.createHash("sha256")
    .update([input.envelopeId, input.signerEmail.trim().toLowerCase(), input.consentAt, input.documentVersion, artifactDigest].join("|"))
    .digest("hex");
  return { envelopeId: input.envelopeId, artifactDigest, receiptDigest, documentVersion: input.documentVersion };
}
export function verifyEsignCompletionReceipt(
  receipt: { envelopeId: string; artifactDigest: string; receiptDigest: string; documentVersion: number },
  input: { signerEmail: string; consentAt: string; artifactBytes: Uint8Array }
) {
  const rebuilt = esignCompletionReceipt({
    envelopeId: receipt.envelopeId,
    signerEmail: input.signerEmail,
    consentAt: input.consentAt,
    documentVersion: receipt.documentVersion,
    artifactBytes: input.artifactBytes,
  });
  return { ok: rebuilt.artifactDigest === receipt.artifactDigest && rebuilt.receiptDigest === receipt.receiptDigest };
}

/** Client portal visibility: approved records for that client only.
 * Private notes and unrelated documents never appear. */
export function portalRecordVisible(input: {
  record: { entity: string; clientId: string; approvedForPortal: boolean; privateNote?: boolean };
  entity: string;
  clientId: string;
}) {
  return input.record.approvedForPortal === true &&
    !input.record.privateNote &&
    input.record.entity === input.entity &&
    input.record.clientId === input.clientId;
}
