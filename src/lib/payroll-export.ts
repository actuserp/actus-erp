// Payroll export gate (Batch A P0, Dec 14, 2026).
//
// The live NACHA direct-deposit file stays disabled until the
// business has real originator settings (routing number with a valid
// check digit, company id, bank name) and a bank test file has been
// verified with the bank. No test routing value is ever written into
// a live file. Until then the reviewed path is a payroll-provider
// export: a plain CSV of who gets paid how much, with no bank
// account numbers, that a provider such as the business's payroll
// service imports after a human reviews it.

import type { ActusDb } from "./db";

export type PayrollOriginator = {
  entity: string;
  routingNumber: string;
  companyId: string;
  bankName: string;
  bankTestVerifiedAt: string;
  bankTestVerifiedBy: string;
  providerName: string;
  providerReviewedAt: string;
  providerReviewedBy: string;
};

export function routingCheckDigitValid(routing: string): boolean {
  const d = routing.replace(/\D/g, "");
  if (d.length !== 9) return false;
  const n = d.split("").map(Number);
  const sum = 3 * (n[0] + n[3] + n[6]) + 7 * (n[1] + n[4] + n[7]) + (n[2] + n[5]);
  return (10 - (sum % 10)) % 10 === n[8];
}

function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return e?.code === "42P01" || /relation .* does not exist|no such table/i.test(e?.message ?? "");
}

export async function getPayrollOriginator(db: ActusDb, entity: string): Promise<PayrollOriginator | null> {
  try {
    const row = (await db
      .prepare("SELECT * FROM payroll_originator_settings WHERE entity = ?")
      .get(entity)) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      entity: String(row.entity ?? entity),
      routingNumber: String(row.routing_number ?? ""),
      companyId: String(row.company_id ?? ""),
      bankName: String(row.bank_name ?? ""),
      bankTestVerifiedAt: String(row.bank_test_verified_at ?? ""),
      bankTestVerifiedBy: String(row.bank_test_verified_by ?? ""),
      providerName: String(row.provider_name ?? ""),
      providerReviewedAt: String(row.provider_reviewed_at ?? ""),
      providerReviewedBy: String(row.provider_reviewed_by ?? ""),
    };
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

export async function savePayrollOriginator(
  db: ActusDb,
  input: PayrollOriginator
): Promise<PayrollOriginator> {
  if (input.routingNumber && !routingCheckDigitValid(input.routingNumber)) {
    throw new Error("That routing number does not pass the routing check digit. Check it with your bank.");
  }
  await db
    .prepare(
      `INSERT INTO payroll_originator_settings
       (entity, routing_number, company_id, bank_name, bank_test_verified_at, bank_test_verified_by,
        provider_name, provider_reviewed_at, provider_reviewed_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (entity) DO UPDATE SET
         routing_number = excluded.routing_number, company_id = excluded.company_id,
         bank_name = excluded.bank_name, bank_test_verified_at = excluded.bank_test_verified_at,
         bank_test_verified_by = excluded.bank_test_verified_by, provider_name = excluded.provider_name,
         provider_reviewed_at = excluded.provider_reviewed_at,
         provider_reviewed_by = excluded.provider_reviewed_by, updated_at = excluded.updated_at`
    )
    .run(
      input.entity,
      input.routingNumber.replace(/\D/g, ""),
      input.companyId,
      input.bankName,
      input.bankTestVerifiedAt,
      input.bankTestVerifiedBy,
      input.providerName,
      input.providerReviewedAt,
      input.providerReviewedBy,
      new Date().toISOString()
    );
  return (await getPayrollOriginator(db, input.entity)) as PayrollOriginator;
}

/** Why live export is blocked, or null when it may run. */
export function liveExportBlocker(originator: PayrollOriginator | null): string | null {
  if (!originator) {
    return "Live direct-deposit export is off: no originator settings are saved for this business yet. Save the bank routing number, company id, and bank name, then verify a bank test file. Until then, use the payroll-provider export.";
  }
  if (!routingCheckDigitValid(originator.routingNumber)) {
    return "Live direct-deposit export is off: the saved originator routing number is missing or invalid. Until it is fixed and a bank test file is verified, use the payroll-provider export.";
  }
  if (!originator.companyId.trim() || !originator.bankName.trim()) {
    return "Live direct-deposit export is off: the originator company id and bank name are not saved yet. Until they are saved and a bank test file is verified, use the payroll-provider export.";
  }
  if (!originator.bankTestVerifiedAt) {
    return "Live direct-deposit export is off: a bank test file has not been verified with the bank yet. Until it is, use the payroll-provider export.";
  }
  return null;
}

export type ProviderExportRow = { name: string; netCents: number; accountType: string };

/** The only payroll download formats. Anything else is refused, never treated as the live NACHA file. */
export const PAYROLL_FORMATS = ["nacha", "provider", "json"] as const;
export type PayrollFormat = (typeof PAYROLL_FORMATS)[number];

export function parsePayrollFormat(value: string | null | undefined): PayrollFormat | null {
  const v = (value || "nacha").trim().toLowerCase();
  return (PAYROLL_FORMATS as readonly string[]).includes(v) ? (v as PayrollFormat) : null;
}

export type ProviderStub = {
  name: string;
  netCents: number;
  accountType: string;
  /** The stub resolved to an employee record. */
  resolved: boolean;
  /** Bank details on file. Irrelevant to the provider file, which carries no bank numbers. */
  hasBankDetails: boolean;
};

/**
 * Who the provider export pays: every resolved stub with net pay,
 * including employees with no bank details on file in Actus. The
 * provider holds their bank details (that is why this file carries
 * none), so filtering on Actus bank details silently dropped them
 * from the pay run. Only unresolved stubs and zero-net stubs stay
 * out; the json format lists those with reasons.
 */
export function selectProviderRows(stubs: ProviderStub[]): ProviderExportRow[] {
  return stubs
    .filter((s) => s.resolved && s.netCents > 0)
    .map((s) => ({ name: s.name, netCents: s.netCents, accountType: s.accountType }));
}

/** Reviewed provider export: names and net pay only, no bank numbers. */
export function buildProviderCsv(input: {
  runLabel: string;
  payDate: string;
  providerName: string;
  rows: ProviderExportRow[];
}): string {
  const esc = (v: string) => '"' + v.replace(/"/g, '""') + '"';
  const lines = [
    ["Pay run", "Pay date", "Provider", "Employee", "Net pay", "Account type"].map(esc).join(","),
    ...input.rows.map((r) =>
      [input.runLabel, input.payDate, input.providerName, r.name, (r.netCents / 100).toFixed(2), r.accountType]
        .map(esc)
        .join(",")
    ),
  ];
  return lines.join("\n") + "\n";
}
