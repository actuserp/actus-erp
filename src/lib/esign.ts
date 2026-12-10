// Free DocuSign-style e-signatures (feature f67), built fresh in Actus.
// No Documenso code is used: Documenso is AGPL-3.0 and copying it would
// force Actus to AGPL. The PDF work here uses pdf-lib (MIT).
//
// How it works: the sender uploads a PDF, places signature, initials,
// date, and text fields on it (as fractions of the page, so the layout
// survives any page size), and Actus makes a token signing link. The
// recipient opens the link in the browser with no account, types or draws
// a signature, and Actus draws the signature onto the PDF, seals the
// record with a SHA-256 hash of the signed file, and writes a full audit
// trail. Email sending is deferred: the sender copies the link for now.
//
// What this is not: a PAdES certificate seal. That needs a signing
// certificate and a timestamp authority, and it stays for a later round.
// The audit trail plus the content hash is the tamper evidence for now.

import crypto from "node:crypto";

export const ESIGN_DB_KEY = "sales:e-signatures-and-contracts";
export const ESIGN_STATUSES = ["Draft", "Sent", "Viewed", "Signed"] as const;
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

/** A signing link token: 32 random bytes, hex. Unguessable, and the only
 *  credential a signer needs. */
export function newEnvelopeToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

/** SHA-256 hex of file bytes: the tamper-evidence seal for a signed PDF. */
export function contentHash(bytes: Buffer | Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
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

/** Status machine: Draft to Sent to Viewed to Signed. Signed is terminal,
 *  and nothing moves backwards. */
export function canTransition(from: string, to: EsignStatus): boolean {
  const order: Record<string, number> = { Draft: 0, Sent: 1, Viewed: 2, Signed: 3 };
  const f = order[from];
  const t = order[to];
  if (f === undefined || t === undefined) return false;
  if (to === "Signed") return f === 1 || f === 2;
  return t === f + 1;
}

/** Default field set for a one-signer contract: a signature box and a
 *  date box near the bottom of page 1. The sender moves them in the UI. */
export function defaultFields(): EsignFieldInput[] {
  return [
    { type: "signature", page: 1, x: 0.1, y: 0.82, width: 0.35, height: 0.06 },
    { type: "date", page: 1, x: 0.55, y: 0.82, width: 0.2, height: 0.06 },
  ];
}
