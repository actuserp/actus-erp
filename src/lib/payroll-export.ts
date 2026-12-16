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

export type ProviderExportRow = {
  name: string;
  netCents: number;
  accountType: string;
  employeeId?: string;
  entity?: string;
};

/** Pay run states that may be exported. In review, Scheduled, and
 *  Draft runs are refused: exporting one would pay people from a run
 *  nobody approved (audit F08). Finalizing writes Paid. */
export const PAYROLL_EXPORTABLE_STATUSES = ["Approved", "Finalized", "Paid"] as const;

export function payrollStatusExportable(status: string): boolean {
  return (PAYROLL_EXPORTABLE_STATUSES as readonly string[]).includes(status.trim());
}

/**
 * The row id inside an exact relation marker for one database, or
 * null. A plain label is not an identity: two businesses can hold a
 * pay run with the same label and two employees with the same name,
 * so label matching merges recipients across businesses (audit F08).
 */
export function relationMarkerId(value: string, dbKey: string): string | null {
  const prefix = "@sb:" + dbKey + ":";
  const v = value.trim();
  if (!v.startsWith(prefix)) return null;
  const id = v.slice(prefix.length).trim();
  return id || null;
}

export class PayrollExportError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "PayrollExportError";
    this.status = status;
  }
}

export type PayrollExportEntry = {
  id: string;
  name: string;
  routing8: string;
  check: number;
  account: string;
  code: string;
  cents: number;
};

type PayrollRow = unknown[];

async function payrollTable(
  db: ActusDb,
  key: string
): Promise<{ cols: [string, string?][]; rows: PayrollRow[] }> {
  const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(key)) as { cols: string } | undefined;
  const cols = (dbRow ? JSON.parse(dbRow.cols) : []) as [string, string?][];
  const rows = (
    (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(key)) as { cells: string }[]
  ).map((r) => JSON.parse(r.cells) as PayrollRow);
  return { cols, rows };
}

function payrollColIdx(cols: [string, string?][], label: string): number {
  return cols.findIndex((c) => c[0] === label);
}

function payrollCell(row: PayrollRow, idx: number): string {
  if (idx < 0) return "";
  const v = row[idx + 1];
  return v == null ? "" : String(v);
}

function payrollNum(row: PayrollRow, idx: number): number {
  return Number(row[idx + 1]) || 0;
}

export function parsePayrollPayDate(iso: string): { yymmdd: string; mmddyy: string } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
    return null;
  }
  return { yymmdd: m[1].slice(2) + m[2] + m[3], mmddyy: m[2] + m[3] + m[1].slice(2) };
}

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
  employeeId?: string;
  entity?: string;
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
    .map((s) => ({ name: s.name, netCents: s.netCents, accountType: s.accountType, employeeId: s.employeeId, entity: s.entity }));
}

/** Reviewed provider export: names and net pay only, no bank numbers. */
export function buildProviderCsv(input: {
  runLabel: string;
  payDate: string;
  providerName: string;
  employerLegalName?: string;
  entity?: string;
  rows: ProviderExportRow[];
}): string {
  const esc = (v: string) => '"' + v.replace(/"/g, '""') + '"';
  const lines = [
    ["Employer", "Entity", "Pay run", "Pay date", "Provider", "Employee", "Employee ID", "Net pay", "Account type"]
      .map(esc)
      .join(","),
    ...input.rows.map((r) =>
      [
        input.employerLegalName || "",
        r.entity || input.entity || "",
        input.runLabel,
        input.payDate,
        input.providerName,
        r.name,
        r.employeeId || "",
        (r.netCents / 100).toFixed(2),
        r.accountType,
      ]
        .map(esc)
        .join(",")
    ),
  ];
  return lines.join("\n") + "\n";
}
/**
 * Resolve one pay run for export, qualified by the run's own
 * business at every step (audit F08). Throws PayrollExportError with
 * the HTTP status the route should return. The caller checks the
 * export role; this checks business access, eligible run state,
 * employer configuration, exact stub and employee identities in the
 * same business, and stub total against run net total.
 */
export async function resolvePayrollExport(
  db: ActusDb,
  runId: string,
  format: PayrollFormat,
  session: { entities: string[] }
) {
  const table = payrollTable;
  const colIdx = payrollColIdx;
  const cell = payrollCell;
  const num = payrollNum;
  const parsePayDate = parsePayrollPayDate;
  type Row = PayrollRow;
  type PayrollEntry = PayrollExportEntry;


  const runs = await table(db, "hr:payroll");
  const runIdx = {
    label: colIdx(runs.cols, "Pay run"),
    period: colIdx(runs.cols, "Period"),
    payDate: colIdx(runs.cols, "Pay date"),
    status: colIdx(runs.cols, "Status"),
    net: colIdx(runs.cols, "Net"),
    entity: colIdx(runs.cols, "Entity"),
  };
  const runMatches = runs.rows.filter((r) => String(r[0]) === runId);
  if (!runMatches.length) throw new PayrollExportError("unknown pay run " + runId, 404);
  if (runMatches.length > 1) {
    throw new PayrollExportError("That pay run id is ambiguous: more than one run carries it. Fix the duplicate before exporting.");
  }
  const run = runMatches[0];
  const runLabel = cell(run, runIdx.label) || runId;
  const entity = cell(run, runIdx.entity).trim();
  if (!entity) {
    throw new PayrollExportError("That pay run has no business on it, so the employer cannot be identified. Set the run's Entity before exporting.");
  }
  if (!session.entities.includes(entity)) {
    throw new PayrollExportError("You do not have access to that business.", 403);
  }
  const runStatus = cell(run, runIdx.status).trim();
  if (!payrollStatusExportable(runStatus)) {
    throw new PayrollExportError(
      "That pay run is " + (runStatus || "not approved") + ", so it cannot be exported. Approve or finalize the run first."
    );
  }
  const runNetCents = Math.round(num(run, runIdx.net) * 100);
  const originator = await getPayrollOriginator(db, entity);
  const blocker = liveExportBlocker(originator);
  if (format === "nacha" && blocker) {
    throw new PayrollExportError(blocker);
  }
  const payDate = parsePayDate(cell(run, runIdx.payDate));
  if (!payDate) {
    throw new PayrollExportError("pay run " + runLabel + " has no pay date, so no effective entry date can be set", 400);
  }

  const stubs = await table(db, "hr:pay-stubs");
  const stubIdx = {
    run: colIdx(stubs.cols, "Pay run"),
    employee: colIdx(stubs.cols, "Employee"),
    gross: colIdx(stubs.cols, "Gross"),
    deductions: colIdx(stubs.cols, "Deductions"),
    net: colIdx(stubs.cols, "Net"),
    entity: colIdx(stubs.cols, "Entity"),
  };
  const emps = await table(db, "hr:employees");
  const empIdx = {
    name: 0, // first column is the title (employee name)
    bankName: colIdx(emps.cols, "Bank name"),
    routing: colIdx(emps.cols, "Routing number"),
    account: colIdx(emps.cols, "Account number"),
    acctType: colIdx(emps.cols, "Account type"),
    entity: colIdx(emps.cols, "Entity"),
  };
  function refuse(message: string): never { throw new PayrollExportError(message); }

  // Employer: the run's own business, exactly one entity record with
  // a legal name. Missing or ambiguous configuration refuses the
  // export instead of falling back to another business (audit F08).
  const entities = await table(db, "users:entities");
  const entIdx = { entity: colIdx(entities.cols, "Entity"), legalName: colIdx(entities.cols, "Legal name") };
  const employerMatches = entities.rows.filter((r) => cell(r, entIdx.entity).trim() === entity);
  if (employerMatches.length !== 1) {
    refuse(
      employerMatches.length === 0
        ? "No employer record exists for this business, so the payroll employer cannot be identified. Add the business under Entities before exporting."
        : "More than one employer record exists for this business, so the payroll employer is ambiguous. Remove the duplicate before exporting."
    );
  }
  const companyName = cell(employerMatches[0], entIdx.legalName).trim();
  if (!companyName) {
    refuse("The employer legal name is not saved for this business. Add it under Entities before exporting payroll.");
  }

  // Stubs: exact relation marker to this run id, in this business.
  // A stub in this business that names the run by label only is
  // ambiguous (another run can carry the same label) and refuses the
  // export. A same-label stub in another business is not this run's
  // stub and is never merged in.
  const runStubs: Row[] = [];
  for (const stub of stubs.rows) {
    const stubEntity = cell(stub, stubIdx.entity).trim();
    const markerRunId = relationMarkerId(cell(stub, stubIdx.run), "hr:payroll");
    if (markerRunId === runId) {
      if (stubEntity !== entity) {
        refuse(
          "A pay stub for this run belongs to " + (stubEntity || "no business") + ", not this business. Fix the stub's Entity before exporting."
        );
      }
      runStubs.push(stub);
    } else if (!markerRunId && stubEntity === entity && cell(stub, stubIdx.run).trim() === runLabel) {
      refuse(
        "A pay stub in this business names this run by label instead of by run record, so it cannot be told apart from a same-label run. Link the stub to the run record before exporting."
      );
    }
  }
  if (!runStubs.length) {
    refuse("That pay run has no pay stubs in this business, so there is nobody to pay. Add the stubs before exporting.");
  }

  const included: PayrollEntry[] = [];
  const excluded: { name: string; reason: string }[] = [];
  const providerStubs: ProviderStub[] = [];
  let stubTotalCents = 0;
  for (const stub of runStubs) {
    const employeeId = relationMarkerId(cell(stub, stubIdx.employee), "hr:employees");
    if (!employeeId) {
      refuse(
        "A pay stub on this run names its employee by name instead of by employee record, so the recipient is ambiguous. Link the stub to the employee record before exporting."
      );
    }
    const empMatches = emps.rows.filter((r) => String(r[0]) === employeeId);
    if (empMatches.length !== 1) {
      refuse(
        empMatches.length === 0
          ? "A pay stub on this run points at an employee record that does not exist. Fix the stub before exporting."
          : "A pay stub on this run points at an employee id carried by more than one employee record. Remove the duplicate before exporting."
      );
    }
    const emp = empMatches[0];
    const empEntity = cell(emp, empIdx.entity).trim();
    if (empEntity !== entity) {
      refuse(
        "A pay stub on this run pays an employee of " + (empEntity || "no business") + ", not this business. Fix the employee's Entity before exporting."
      );
    }
    const name = cell(emp, empIdx.name).trim();
    if (!name) refuse("An employee on this run has no name on their record. Add it before exporting payroll.");
    const cents = Math.round(num(stub, stubIdx.net) * 100);
    if (!Number.isFinite(cents) || cents < 0) {
      refuse("A pay stub on this run has a negative or unreadable net amount. Fix the stub before exporting.");
    }
    const grossCents = Math.round(num(stub, stubIdx.gross) * 100);
    const deductionCents = Math.round(num(stub, stubIdx.deductions) * 100);
    if (grossCents - deductionCents !== cents) {
      refuse("A pay stub on this run does not add up: gross minus deductions is not the net amount. Fix the stub before exporting.");
    }
    stubTotalCents += cents;
    const routingDigits = cell(emp, empIdx.routing).replace(/\D/g, "");
    providerStubs.push({
      name,
      netCents: cents,
      employeeId,
      entity,
      accountType: cell(emp, empIdx.acctType).toLowerCase().startsWith("sav")
        ? "Savings"
        : cell(emp, empIdx.acctType).trim()
          ? "Checking"
          : "",
      resolved: true,
      hasBankDetails: Boolean(routingDigits.length === 9 && cell(emp, empIdx.account).trim()),
    });
    const routing = routingDigits;
    const account = cell(emp, empIdx.account).trim();
    if (!routing || routing.length !== 9 || !account) {
      excluded.push({
        name,
        reason: "no bank details on file (routing number and account number are blank on the employee record)",
      });
      continue;
    }
    if (cents <= 0) {
      excluded.push({ name, reason: "net pay is $0.00, so there is nothing to deposit" });
      continue;
    }
    included.push({
      id: employeeId,
      name,
      routing8: routing.slice(0, 8),
      check: Number(routing[8]),
      account,
      code: cell(emp, empIdx.acctType).toLowerCase().startsWith("sav") ? "32" : "22",
      cents,
    });
  }
  if (stubTotalCents !== runNetCents) {
    refuse(
      "The pay stubs total " + (stubTotalCents / 100).toFixed(2) + " but the pay run net total is " +
        (runNetCents / 100).toFixed(2) + ". Fix the run or the stubs before exporting."
    );
  }
  // The live file must pay the whole run. A recipient left out for
  // missing bank details makes the file total differ from the run
  // total, so the live export refuses instead of paying a subset.
  // The provider export carries no bank numbers and pays everyone.
  if (format === "nacha" && excluded.some((e) => e.reason.startsWith("no bank details"))) {
    refuse(
      "Live direct-deposit export would leave out " +
        excluded.filter((e) => e.reason.startsWith("no bank details")).map((e) => e.name).join(", ") +
        " for missing bank details, so the file total would not match the pay run. Add bank details or use the payroll-provider export."
    );
  }

  const companyId = (" " + (originator?.companyId || "").replace(/[^A-Za-z0-9]/g, "")).slice(-10).padStart(10, " ");
  const originBankName = originator?.bankName || "";
  const originRouting = originator?.routingNumber || "";
  const ORIGIN_DFI = originRouting.slice(0, 8);
  return {
    run, runIdx, runLabel, entity, runStatus, runNetCents, originator, blocker, payDate,
    runPeriod: cell(run, runIdx.period), payDateIso: cell(run, runIdx.payDate),
    companyName, included, excluded, providerStubs, stubTotalCents,
    companyId, originBankName, originRouting, ORIGIN_DFI,
  };
}
