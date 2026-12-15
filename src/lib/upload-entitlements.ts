// Private upload entitlements (audit Batch 1, Dec 15, 2026).
//
// Uploaded files used to be public to anyone who knew the name, and
// a signed PDF's name was predictable (signed-<envelope-id>.pdf).
// Now: website media is public by design (it renders on the public
// site); every other upload is private. A private upload records an
// entitlement row (business + uploader), and downloading it needs a
// signed-in profile assigned to that business, or, for e-sign
// originals and signed PDFs, the signer's link token for that exact
// envelope. Unknown legacy names fail closed to signed-in profiles.

import type { ActusDb } from "./db";
import { normalizeEntityTag } from "./company-access";
import { hashToken } from "./esign";

export type UploadEntitlement = {
  name: string;
  entity: string;
  ownerEmail: string;
  kind: string;
};

const ensured = new WeakSet<object>();

export async function ensureUploadEntitlements(db: ActusDb): Promise<void> {
  if (ensured.has(db as object)) return;
  await db.exec(
    "CREATE TABLE IF NOT EXISTS upload_entitlements (" +
      "name TEXT PRIMARY KEY, entity TEXT NOT NULL DEFAULT 'Entity 1', " +
      "owner_email TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'private', " +
      "created_at TEXT NOT NULL DEFAULT '')"
  );
  ensured.add(db as object);
}

export async function recordUploadEntitlement(
  db: ActusDb,
  input: { name: string; entity: string; ownerEmail?: string; kind?: string }
): Promise<void> {
  try {
    await ensureUploadEntitlements(db);
    await db
      .prepare(
        "INSERT INTO upload_entitlements (name, entity, owner_email, kind, created_at) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(name) DO UPDATE SET entity = excluded.entity, owner_email = excluded.owner_email, kind = excluded.kind"
      )
      .run(
        input.name,
        normalizeEntityTag(input.entity),
        input.ownerEmail ?? "",
        input.kind ?? "private",
        new Date().toISOString()
      );
  } catch {
    // Entitlement recording is best effort at upload time; the
    // download gate still fails closed to signed-in profiles.
  }
}

export async function getUploadEntitlement(db: ActusDb, name: string): Promise<UploadEntitlement | null> {
  try {
    await ensureUploadEntitlements(db);
    const row = (await db
      .prepare("SELECT name, entity, owner_email, kind FROM upload_entitlements WHERE name = ?")
      .get(name)) as { name: string; entity: string; owner_email: string; kind: string } | undefined;
    return row
      ? { name: row.name, entity: normalizeEntityTag(row.entity), ownerEmail: row.owner_email, kind: row.kind }
      : null;
  } catch {
    return null;
  }
}

/** Website media renders on the public site, so it stays public. */
export async function isPublicWebsiteMedia(db: ActusDb, name: string): Promise<boolean> {
  try {
    const rows = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = 'website:media'")
      .all()) as { cells: string }[];
    return rows.some((r) => r.cells.includes("/api/uploads/" + name) || r.cells.includes('"' + name + '"'));
  } catch {
    return false;
  }
}

export type EsignFileOwner = { entity: string; envelopeId: string };

/** The envelope a file belongs to, as original or signed PDF. */
export async function esignFileOwner(db: ActusDb, name: string): Promise<EsignFileOwner | null> {
  try {
    const row = (await db
      .prepare(
        "SELECT id, entity FROM esign_envelopes WHERE signed_file_name = ? OR file_name = ? LIMIT 1"
      )
      .get(name, name)) as { id: string; entity: string } | undefined;
    return row ? { entity: normalizeEntityTag(row.entity), envelopeId: row.id } : null;
  } catch {
    return null;
  }
}

/** True when the signer token opens the envelope this file belongs to. */
export async function signerMayDownload(db: ActusDb, name: string, signerToken: string): Promise<boolean> {
  if (!signerToken) return false;
  try {
    const row = (await db
      .prepare(
        "SELECT id FROM esign_envelopes WHERE (signed_file_name = ? OR file_name = ?) AND token_hash = ? LIMIT 1"
      )
      .get(name, name, hashToken(signerToken))) as { id: string } | undefined;
    return !!row;
  } catch {
    return false;
  }
}
