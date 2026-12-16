// Payroll direct-deposit file (module 36): a NACHA-format ACH file for
// one finalized pay run, built from the employee bank details stored on
// hr:employees. One batch, PPD (prearranged payment and deposit), credits
// only: one entry detail per stub whose employee has bank details on
// file. An employee with no bank details is left OUT of the NACHA
// file; the Payroll page flags that employee plainly before the
// download, and ?format=json lists exactly who was included and who
// was excluded. The provider export includes that employee: it
// carries no bank numbers, so missing Actus bank details are no
// reason to drop them from the pay run. An unknown format is a 400,
// never the live file.
//
// Audit F08: the employer, the stubs, and the employees are all
// qualified by the pay run's own business. The employer legal name
// comes from that business's entity record, never from Entity 1.
// Stubs and employees resolve by exact relation marker id only: a
// label or a plain name can repeat in another business, and matching
// on it merges recipients across businesses. A stub or employee from
// another business, a missing or ambiguous reference, a run that is
// not Approved, Finalized, or Paid, missing employer configuration,
// or a stub total that does not equal the run net total refuses the
// export with 409 and writes no file.
//
// Batch A P0: live export is disabled until originator settings and
// a verified bank test file exist for the business (see
// src/lib/payroll-export.ts). No test routing value is ever written
// into a live file. The reviewed payroll-provider export
// (?format=provider) carries names and net pay only.
//
// Layout: every record is exactly 94 characters; the file is padded with
// 9-records to a multiple of 10. Amounts are integer cents.
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { jsonResponse } from "@/lib/crm-server";
import {
  buildProviderCsv,
  parsePayrollFormat,
  PayrollExportError,
  resolvePayrollExport,
  selectProviderRows,
} from "@/lib/payroll-export";


function padRight(s: string, n: number): string {
  return (s + " ".repeat(n)).slice(0, n);
}

function padLeftZero(n: number, len: number): string {
  return String(Math.round(n)).padStart(len, "0").slice(-len);
}

export async function GET(req: Request) {
  const session = await getSessionUser(req);
  if (!session) return jsonResponse({ error: "Not signed in" }, 401);
  if (session.role !== "Admin" && session.role !== "Finance") {
    return jsonResponse({ error: "Payroll export is Admin or Finance only." }, 403);
  }
  const db = getDb();
  const url = new URL(req.url);
  const runId = url.searchParams.get("run") || "";
  const format = parsePayrollFormat(url.searchParams.get("format"));
  if (!format) {
    return jsonResponse(
      { error: "Unknown payroll format. Use format=nacha, format=provider, or format=json." },
      400
    );
  }
  if (!runId) return jsonResponse({ error: "run required" }, 400);

  let resolved;
  try {
    resolved = await resolvePayrollExport(db, runId, format, session);
  } catch (err) {
    if (err instanceof PayrollExportError) {
      return jsonResponse(
        { error: err.message, ...(format === "nacha" && err.status === 409 ? { liveExportBlocked: err.message } : {}) },
        err.status
      );
    }
    throw err;
  }
  const {
    runLabel, entity, originator, blocker, payDate, companyName, runPeriod, runStatus, payDateIso,
    included, excluded, providerStubs, stubTotalCents, runNetCents,
    companyId, originBankName, originRouting, ORIGIN_DFI,
  } = resolved;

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
      originRouting +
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

  if (format === "provider") {
    const csv = buildProviderCsv({
      runLabel,
      payDate: payDateIso,
      providerName: originator?.providerName || "",
      employerLegalName: companyName,
      entity,
      // Every payable stub, bank details or not: the provider file
      // carries no bank numbers, so Actus bank details must not
      // decide who gets paid through the provider.
      rows: selectProviderRows(providerStubs),
    });
    const safe = runLabel.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || runId;
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="payroll-provider-' + safe + '.csv"',
      },
    });
  }
  if (format === "json") {
    return jsonResponse({
      run: runId,
      runLabel,
      period: runPeriod,
      status: runStatus,
      payDate: payDateIso,
      entity,
      employerLegalName: companyName,
      included: included.map((e) => ({ employeeId: e.id, entity, name: e.name, accountType: e.code === "32" ? "Savings" : "Checking", cents: e.cents })),
      excluded,
      stubTotalCents,
      runNetCents,
      totalCreditCents: totalCredit,
      entryHash,
      recordCount: blocker ? 0 : lines.length,
      liveExportBlocked: blocker,
      file: blocker ? null : file,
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
