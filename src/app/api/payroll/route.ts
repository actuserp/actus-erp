// Payroll direct-deposit file (module 36): a NACHA-format ACH file for
// one finalized pay run, built from the employee bank details stored on
// hr:employees. One batch, PPD (prearranged payment and deposit), credits
// only: one entry detail per stub whose employee has bank details on
// file. An employee with no bank details is left OUT of the file; the
// Payroll page flags that employee plainly before the download, and
// ?format=json lists exactly who was included and who was excluded.
//
// Originator routing: Actus stores no routing number for the employer's
// own bank (accounting:bank-accounts has names, not routings), so the
// file header and batch carry the standard NACHA test routing 021000021
// and the Payroll account's bank name. The receiving bank swaps in the
// real ODFI routing when the file is uploaded; the entry records (the
// part built from employee bank details) are real. Employee routings in
// the seed are fictional test values with valid check digits.
//
// Layout: every record is exactly 94 characters; the file is padded with
// 9-records to a multiple of 10. Amounts are integer cents.
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";

// Standard NACHA test routing: the originator's bank routing is not
// stored in Actus yet (see header comment). Its first 8 digits are the
// originating DFI id used in batch headers and trace numbers.
const TEST_ODFI_ROUTING = "021000021";
const ORIGIN_DFI = TEST_ODFI_ROUTING.slice(0, 8);

type Row = unknown[];

async function table(db: ReturnType<typeof getDb>, key: string): Promise<{ cols: [string, string?][]; rows: Row[] }> {
  const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(key)) as { cols: string } | undefined;
  const cols = (dbRow ? JSON.parse(dbRow.cols) : []) as [string, string?][];
  const rows = (
    (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(key)) as { cells: string }[]
  ).map((r) => JSON.parse(r.cells) as Row);
  return { cols, rows };
}

function colIdx(cols: [string, string?][], label: string): number {
  return cols.findIndex((c) => c[0] === label);
}

function cell(row: Row, idx: number): string {
  if (idx < 0) return "";
  const v = row[idx + 1];
  return v == null ? "" : String(v);
}

function num(row: Row, idx: number): number {
  return Number(row[idx + 1]) || 0;
}

// "Dec 21 to Jan 3" and "PR-2026-27" are display labels; the pay date
// column holds the ISO date the file's effective date comes from.
function parsePayDate(iso: string): { yymmdd: string; mmddyy: string } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) return null;
  return { yymmdd: m[1].slice(2) + m[2] + m[3], mmddyy: m[2] + m[3] + m[1].slice(2) };
}

function padRight(s: string, n: number): string {
  return (s + " ".repeat(n)).slice(0, n);
}

function padLeftZero(n: number, len: number): string {
  return String(Math.round(n)).padStart(len, "0").slice(-len);
}

// Routing check digit (NACHA: 3-7-1 weighting over the first 8 digits).
function routingCheckDigit(first8: string): number {
  const d = first8.split("").map((c) => Number(c) || 0);
  const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5]);
  return (10 - (sum % 10)) % 10;
}

export async function GET(req: Request) {
  const db = getDb();
  const url = new URL(req.url);
  const runId = url.searchParams.get("run") || "";
  const format = url.searchParams.get("format") || "nacha";
  if (!runId) return jsonResponse({ error: "run required" }, 400);

  const runs = await table(db, "hr:payroll");
  const runIdx = {
    label: colIdx(runs.cols, "Pay run"),
    period: colIdx(runs.cols, "Period"),
    payDate: colIdx(runs.cols, "Pay date"),
    status: colIdx(runs.cols, "Status"),
  };
  const run = runs.rows.find((r) => String(r[0]) === runId);
  if (!run) return jsonResponse({ error: "unknown pay run " + runId }, 404);
  const runLabel = cell(run, runIdx.label) || runId;
  const payDate = parsePayDate(cell(run, runIdx.payDate));
  if (!payDate) {
    return jsonResponse({ error: "pay run " + runLabel + " has no pay date, so no effective entry date can be set" }, 400);
  }

  const stubs = await table(db, "hr:pay-stubs");
  const stubIdx = {
    run: colIdx(stubs.cols, "Pay run"),
    employee: colIdx(stubs.cols, "Employee"),
    net: colIdx(stubs.cols, "Net"),
  };
  const emps = await table(db, "hr:employees");
  const empIdx = {
    name: 0, // first column is the title (employee name)
    bankName: colIdx(emps.cols, "Bank name"),
    routing: colIdx(emps.cols, "Routing number"),
    account: colIdx(emps.cols, "Account number"),
    acctType: colIdx(emps.cols, "Account type"),
  };
  const empById = new Map(emps.rows.map((r) => [String(r[0]), r]));
  const empByName = new Map(emps.rows.map((r) => [cell(r, empIdx.name), r]));

  // A stub names its employee by relation marker (@sb:hr:employees:e3)
  // or by plain name; both resolve to the employee row.
  const resolveEmployee = (v: string): Row | null => {
    const m = /^@sb:hr:employees:(.+)$/.exec(v.trim());
    if (m) return empById.get(m[1]) || null;
    return empByName.get(v.trim()) || null;
  };

  const runStubs = stubs.rows.filter((s) => {
    const v = cell(s, stubIdx.run);
    const m = /^@sb:hr:payroll:(.+)$/.exec(v.trim());
    return (m ? m[1] : v.trim()) === runId || v.trim() === runLabel;
  });

  type Entry = { id: string; name: string; routing8: string; check: number; account: string; code: string; cents: number };
  const included: Entry[] = [];
  const excluded: { name: string; reason: string }[] = [];
  for (const s of runStubs) {
    const emp = resolveEmployee(cell(s, stubIdx.employee));
    const name = emp ? cell(emp, empIdx.name) : cell(s, stubIdx.employee);
    const cents = Math.round(num(s, stubIdx.net) * 100);
    if (!emp) {
      excluded.push({ name, reason: "no employee record found" });
      continue;
    }
    const routing = cell(emp, empIdx.routing).replace(/\D/g, "");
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
      id: String(emp[0]),
      name,
      routing8: routing.slice(0, 8),
      check: Number(routing[8]),
      account,
      code: cell(emp, empIdx.acctType).toLowerCase().startsWith("sav") ? "32" : "22",
      cents,
    });
  }

  // Company (originator) facts come from the Entity 1 record, not from
  // hardcoded strings: legal name and tax id.
  const entities = await table(db, "users:entities");
  const ent = entities.rows.find((r) => cell(r, 0) === "Entity 1") || entities.rows[0];
  const companyName = ent ? cell(ent, colIdx(entities.cols, "Legal name")) || "My Business LLC" : "My Business LLC";
  const taxDigits = (ent ? cell(ent, colIdx(entities.cols, "Tax ID")) : "").replace(/\D/g, "");
  const companyId = (" " + taxDigits).slice(-10).padStart(10, " ");
  // The payroll account's bank is the originating bank (name only; its
  // routing is not stored, so the test routing above stands in).
  const banks = await table(db, "accounting:bank-accounts");
  const bankRow = banks.rows.find((r) => cell(r, 0) === "Payroll account");
  const originBankName = bankRow ? cell(bankRow, colIdx(banks.cols, "Bank")) || "Gotham National Bank" : "Gotham National Bank";

  const now = new Date();
  const p2 = (n: number) => String(n).padStart(2, "0");
  const fileDate = String(now.getFullYear()).slice(2) + p2(now.getMonth() + 1) + p2(now.getDate());
  const fileTime = p2(now.getHours()) + p2(now.getMinutes());

  const entryHash = included.reduce((s, e) => s + Number(e.routing8), 0) % 10000000000;
  const totalCredit = included.reduce((s, e) => s + e.cents, 0);
  const batchNumber = "0000001";

  const lines: string[] = [];
  // File header (1).
  lines.push(
    "1" +
      "01" +
      " " +
      TEST_ODFI_ROUTING +
      padRight(companyId, 10) +
      fileDate +
      fileTime +
      "A" +
      "094" +
      "10" +
      "1" +
      padRight(originBankName, 23) +
      padRight(companyName, 23) +
      " ".repeat(8)
  );
  // Batch header (5): service class 220, credits only, SEC PPD.
  lines.push(
    "5" +
      "220" +
      padRight(companyName, 16) +
      " ".repeat(20) +
      padRight(companyId, 10) +
      "PPD" +
      padRight("Payroll", 10) +
      payDate.mmddyy +
      payDate.yymmdd +
      " ".repeat(3) +
      "1" +
      ORIGIN_DFI +
      batchNumber
  );
  // Entry details (6): one per included employee.
  included.forEach((e, i) => {
    const trace = ORIGIN_DFI + padLeftZero(i + 1, 7);
    lines.push(
      "6" +
        e.code +
        e.routing8 +
        String(e.check) +
        padRight(e.account, 17) +
        padLeftZero(e.cents, 10) +
        padRight(e.id, 15) +
        padRight(e.name, 22) +
        "  " +
        "0" +
        trace
    );
  });
  // Batch control (8).
  lines.push(
    "8" +
      "220" +
      padLeftZero(included.length, 6) +
      padLeftZero(entryHash, 10) +
      padLeftZero(0, 12) +
      padLeftZero(totalCredit, 12) +
      padRight(companyId, 10) +
      " ".repeat(19) +
      " ".repeat(6) +
      ORIGIN_DFI +
      batchNumber
  );
  // File control (9). Block count is filled in after padding.
  const recordCountBeforePad = lines.length + 1; // + file control
  const padCount = (10 - (recordCountBeforePad % 10)) % 10;
  const blockCount = (recordCountBeforePad + padCount) / 10;
  lines.push(
    "9" +
      padLeftZero(1, 6) +
      padLeftZero(blockCount, 6) +
      padLeftZero(included.length, 8) +
      padLeftZero(entryHash, 10) +
      padLeftZero(0, 12) +
      padLeftZero(totalCredit, 12) +
      " ".repeat(39)
  );
  for (let i = 0; i < padCount; i++) lines.push("9".repeat(94));

  // Every record must be exactly 94 characters; a short record means a
  // field was miscounted, so fail loudly instead of shipping a bad file.
  for (const l of lines) {
    if (l.length !== 94) return jsonResponse({ error: "internal NACHA error: record is " + l.length + " chars, expected 94" }, 500);
  }
  const file = lines.join("\n") + "\n";

  if (format === "json") {
    return jsonResponse({
      run: runId,
      runLabel,
      period: cell(run, runIdx.period),
      status: cell(run, runIdx.status),
      payDate: cell(run, runIdx.payDate),
      included: included.map((e) => ({ name: e.name, accountType: e.code === "32" ? "Savings" : "Checking", cents: e.cents })),
      excluded,
      totalCreditCents: totalCredit,
      entryHash,
      recordCount: lines.length,
      file,
    });
  }

  const safeLabel = runLabel.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || runId;
  return new Response(file, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": 'attachment; filename="nacha-' + safeLabel + '.txt"',
    },
  });
}
