// Manual wire settings (wire round, module 13): the business bank
// details a customer wires to. Stored in the seeded settings database
// `integrations:wire-settings`, one row per field, the same pattern as
// the Stripe keys. Values are empty until the user fills them in on his
// own computer; they are never seeded, never hardcoded, and never in the
// repo. The user has no BPIC business bank account yet, so these start
// empty by design.

import type { ActusDb } from "./db";
import { getDb } from "./db";
import { getIntegrationSecret, migrateLegacyIntegrationSecrets } from "./integration-secrets";

export const WIRE_SETTINGS_DB_KEY = "integrations:wire-settings";

export type WireSettings = {
  bankName: string;
  accountName: string;
  routingNumber: string;
  accountNumber: string;
};

const ROW_BANK_NAME = "w1";
const ROW_ACCOUNT_NAME = "w2";
const ROW_ROUTING_NUMBER = "w3";
const ROW_ACCOUNT_NUMBER = "w4";

export async function readWireSettings(db: ActusDb = getDb()): Promise<WireSettings> {
  try {
    await migrateLegacyIntegrationSecrets(db);
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(WIRE_SETTINGS_DB_KEY)) as {
      id: string;
      cells: string;
    }[];
    const byId = new Map<string, string>();
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      byId.set(r.id, typeof cells[2] === "string" ? cells[2] : "");
    }
    const entityRow = rows.find((r) => r.id === ROW_ROUTING_NUMBER);
    const entityCells = entityRow ? (JSON.parse(entityRow.cells) as unknown[]) : [];
    const entity = String(entityCells[4] ?? "Entity 1") || "Entity 1";
    return {
      bankName: (byId.get(ROW_BANK_NAME) || "").trim(),
      accountName: (byId.get(ROW_ACCOUNT_NAME) || "").trim(),
      routingNumber: await getIntegrationSecret(db, { entity, provider: "wire", name: "routing-number" }),
      accountNumber: await getIntegrationSecret(db, { entity, provider: "wire", name: "account-number" }),
    };
  } catch {
    return { bankName: "", accountName: "", routingNumber: "", accountNumber: "" };
  }
}

/** True when every field is filled in, so wire instructions can be shown. */
export function wireSettingsComplete(s: WireSettings): boolean {
  return !!s.bankName && !!s.accountName && !!s.routingNumber && !!s.accountNumber;
}

/** Account number masked for display: only the last 4 digits show. */
export function maskAccountNumber(accountNumber: string): string {
  const digits = (accountNumber || "").replace(/\D/g, "");
  if (digits.length <= 4) return digits ? "••••" : "";
  return "••••" + digits.slice(-4);
}
