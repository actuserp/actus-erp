// Integration secrets (audit Batch 1, Dec 15, 2026).
//
// Stripe secret/webhook keys, Groq and image API keys, and wire
// routing/account numbers used to live as plain cells in seeded
// settings databases. That put them in every state payload, backup,
// AI/MCP read, audit entry, and portable template scan that touched
// those rows. They now live only in integration_secrets, encrypted
// with the same AES-256-GCM key family as AI API keys
// (ACTUS_AI_KEY), keyed by business + provider + name. The settings
// rows keep only non-secret fields (mode, publishable key, bank and
// account names); a legacy plain cell is migrated into the store and
// blanked the first time any reader touches it.
//
// The store is deliberately absent from backups (see backup.ts), the
// state payload, MCP/AI reads (see mcp-tools.ts), and templates.
// Audit and log text passes through redactSecretText.

import type { ActusDb } from "./db";
import { decryptApiKey, encryptApiKey } from "./ai-crypto";
import { normalizeEntityTag } from "./company-access";

export type SecretRef = { entity: string; provider: string; name: string };

export const SECRET_SAVED_PLACEHOLDER = "__actus_secret_saved__";

/** Settings databases that must never reach AI or MCP reads. */
export const SECRET_DB_KEYS = new Set([
  "integrations:stripe-settings",
  "integrations:wire-settings",
  "meetings:transcription-settings",
  "website:mcp-tokens",
  "website:portal-access",
]);

type SecretCellSpec = {
  dbKey: string;
  rowId?: string;
  label?: string;
  provider: string;
  name: string;
  valueIndex: number;
  entityIndex?: number;
};

// Every seeded cell that historically held a secret value. The label
// form covers website:seo-settings, whose Groq/image rows are created
// on demand with generated ids.
export const SECRET_CELLS: SecretCellSpec[] = [
  { dbKey: "integrations:stripe-settings", rowId: "st3", provider: "stripe", name: "secret-key", valueIndex: 2, entityIndex: 4 },
  { dbKey: "integrations:stripe-settings", rowId: "st4", provider: "stripe", name: "webhook-secret", valueIndex: 2, entityIndex: 4 },
  { dbKey: "integrations:wire-settings", rowId: "w3", provider: "wire", name: "routing-number", valueIndex: 2, entityIndex: 4 },
  { dbKey: "integrations:wire-settings", rowId: "w4", provider: "wire", name: "account-number", valueIndex: 2, entityIndex: 4 },
  { dbKey: "meetings:transcription-settings", rowId: "ts5", provider: "groq", name: "api-key", valueIndex: 2 },
  { dbKey: "website:seo-settings", label: "Groq API key", provider: "groq", name: "api-key", valueIndex: 2, entityIndex: 4 },
  { dbKey: "website:seo-settings", label: "AI image API key", provider: "ai-image", name: "api-key", valueIndex: 2, entityIndex: 4 },
];

export function secretCellSpec(dbKey: string, rowId: string, cells?: unknown[]): SecretCellSpec | null {
  for (const spec of SECRET_CELLS) {
    if (spec.dbKey !== dbKey) continue;
    if (spec.rowId && spec.rowId === rowId) return spec;
    if (spec.label && cells && String(cells[1] ?? "") === spec.label) return spec;
  }
  return null;
}

/** True when writing seedIdx on this row would write a secret cell. */
export function isSecretSeedCell(dbKey: string, rowId: string, cells: unknown[], seedIdx: number): SecretCellSpec | null {
  const spec = secretCellSpec(dbKey, rowId, cells);
  return spec && seedIdx + 1 === spec.valueIndex ? spec : null;
}

const ensured = new WeakSet<object>();

export async function ensureIntegrationSecrets(db: ActusDb): Promise<void> {
  if (ensured.has(db as object)) return;
  await db.exec(
    "CREATE TABLE IF NOT EXISTS integration_secrets (" +
      "entity TEXT NOT NULL, provider TEXT NOT NULL, name TEXT NOT NULL, " +
      "encrypted_value TEXT NOT NULL, last4 TEXT NOT NULL DEFAULT '', " +
      "updated_by TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', " +
      "PRIMARY KEY (entity, provider, name))"
  );
  ensured.add(db as object);
}

export async function setIntegrationSecret(
  db: ActusDb,
  ref: SecretRef,
  value: string,
  updatedBy = ""
): Promise<void> {
  await ensureIntegrationSecrets(db);
  const entity = normalizeEntityTag(ref.entity);
  const clean = value.trim();
  if (!clean || clean === SECRET_SAVED_PLACEHOLDER) {
    await db
      .prepare("DELETE FROM integration_secrets WHERE entity = ? AND provider = ? AND name = ?")
      .run(entity, ref.provider, ref.name);
    return;
  }
  await db
    .prepare(
      "INSERT INTO integration_secrets (entity, provider, name, encrypted_value, last4, updated_by, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(entity, provider, name) DO UPDATE SET encrypted_value = excluded.encrypted_value, " +
        "last4 = excluded.last4, updated_by = excluded.updated_by, updated_at = excluded.updated_at"
    )
    .run(entity, ref.provider, ref.name, encryptApiKey(clean), clean.slice(-4), updatedBy, new Date().toISOString());
}

/** Decrypted secret for server-side provider calls only. Never return from a route. */
export async function getIntegrationSecret(db: ActusDb, ref: SecretRef): Promise<string> {
  try {
    await ensureIntegrationSecrets(db);
    const row = (await db
      .prepare("SELECT encrypted_value FROM integration_secrets WHERE entity = ? AND provider = ? AND name = ?")
      .get(normalizeEntityTag(ref.entity), ref.provider, ref.name)) as { encrypted_value: string } | undefined;
    if (!row) return "";
    return decryptApiKey(row.encrypted_value);
  } catch {
    return "";
  }
}

export async function integrationSecretStatus(
  db: ActusDb,
  ref: SecretRef
): Promise<{ saved: boolean; last4: string }> {
  try {
    await ensureIntegrationSecrets(db);
    const row = (await db
      .prepare("SELECT last4 FROM integration_secrets WHERE entity = ? AND provider = ? AND name = ?")
      .get(normalizeEntityTag(ref.entity), ref.provider, ref.name)) as { last4: string } | undefined;
    return { saved: !!row, last4: row?.last4 ?? "" };
  } catch {
    return { saved: false, last4: "" };
  }
}

/**
 * Move any legacy plain secret cells into the encrypted store and
 * blank the cells. Idempotent; safe on a database without the
 * settings rows. Returns how many cells were migrated.
 */
export async function migrateLegacyIntegrationSecrets(db: ActusDb): Promise<number> {
  let moved = 0;
  try {
    await ensureIntegrationSecrets(db);
  } catch {
    return 0;
  }
  const dbKeys = [...new Set(SECRET_CELLS.map((s) => s.dbKey))];
  for (const dbKey of dbKeys) {
    let rows: { id: string; cells: string }[] = [];
    try {
      rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(dbKey)) as {
        id: string;
        cells: string;
      }[];
    } catch {
      continue;
    }
    for (const row of rows) {
      let cells: unknown[];
      try {
        cells = JSON.parse(row.cells) as unknown[];
      } catch {
        continue;
      }
      const spec = secretCellSpec(dbKey, row.id, cells);
      if (!spec) continue;
      const value = typeof cells[spec.valueIndex] === "string" ? (cells[spec.valueIndex] as string).trim() : "";
      if (!value) continue;
      const entity = normalizeEntityTag(spec.entityIndex ? cells[spec.entityIndex] : undefined);
      if (value !== SECRET_SAVED_PLACEHOLDER) {
        const existing = await integrationSecretStatus(db, { entity, provider: spec.provider, name: spec.name });
        if (!existing.saved) {
          await setIntegrationSecret(db, { entity, provider: spec.provider, name: spec.name }, value, "migration");
        }
        moved++;
      }
      cells[spec.valueIndex] = "";
      try {
        await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, row.id);
      } catch {
        // A read-only mock in tests: the in-memory scrub below still applies.
      }
    }
  }
  return moved;
}

/**
 * Blank secret values in a copy of seeded rows, for state, backups,
 * and any other wholesale export. Also blanks MCP token hashes and
 * portal tokens, which are credentials in hash form.
 */
export function scrubSecretSeedRows(dbKey: string, rows: unknown[][]): unknown[][] {
  return rows.map((cells) => {
    const spec = secretCellSpec(dbKey, String(cells[0] ?? ""), cells);
    const out = cells.slice();
    if (spec && out[spec.valueIndex]) out[spec.valueIndex] = "";
    if (dbKey === "website:mcp-tokens" && out[5]) out[5] = "";
    if (dbKey === "website:portal-access") {
      for (let i = 1; i < out.length; i++) {
        if (typeof out[i] === "string" && /^[a-f0-9]{32,}$/i.test(out[i] as string)) out[i] = "";
      }
    }
    // Any other row: known secret value shapes never travel wholesale.
    for (let i = 1; i < out.length; i++) {
      if (typeof out[i] === "string" && containsSecretValue(out[i] as string)) {
        out[i] = redactSecretText(out[i] as string);
      }
    }
    return out;
  });
}

const SECRET_VALUE_PATTERNS: RegExp[] = [
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g,
  /\bwhsec_[A-Za-z0-9]{8,}\b/g,
  /\bgsk_[A-Za-z0-9]{8,}\b/g,
  /\bactus_mcp_[A-Za-z0-9_-]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\bpostgres(?:ql)?:\/\/[^\s"']+/gi,
  /https?:\/\/[^/\s:@]+:[^/\s:@]+@[^\s"']+/gi,
];

export function containsSecretValue(text: string): boolean {
  return SECRET_VALUE_PATTERNS.some((re) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

/** Redact known secret value shapes from log, audit, and error text. */
export function redactSecretText(text: string): string {
  let out = String(text ?? "");
  for (const re of SECRET_VALUE_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, "[redacted]");
  }
  // KEY=value style assignments for credential-shaped names.
  out = out.replace(
    /\b([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|DATABASE_URL|DSN)[A-Za-z0-9_]*)\s*=\s*[^\s,;]+/gi,
    "$1=[redacted]"
  );
  return out;
}
