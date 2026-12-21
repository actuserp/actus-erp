// CSV export and import for any database. GET ?dbKey=<key> downloads the
// whole database as CSV (display values, relation markers resolved to
// names). POST imports a CSV file into a seeded database: the client sends
// the file text plus a column mapping (CSV header -> column id); rows are
// appended with fresh ids, and the import is logged as a job row in
// databases:data-import-and-export. CRM databases are export-only: their
// records carry relations and owners that a flat CSV cannot round-trip.
//
// The three computed accounting reports (general-ledger, profit-and-loss,
// balance-sheet) have empty seed tables: their rows are computed from the
// chart of accounts plus journal lines, so a plain seed export would be a
// header-only file. They are served from the same canonical math as
// /api/accounting (src/lib/accounting.ts), with the same default period
// (2026-12); pass ?period=YYYY-MM to export another period, and
// ?entity=Entity%202 for the other entity's books (default Entity 1,
// matching the client). Cash flow and bank reconciliation already have
// stored seed rows, so they export through the generic path.
//
// The two profitability reports (job costing and client profitability) are
// computed the same way: their seed tables are empty, and the rows come
// from src/lib/profitability.ts (the server mirror of the client's live
// computation). Pass ?entity=Entity%202 for the other entity; an entity
// with no jobs exports a header-only file.

import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";
import { authJson, getSessionUser } from "@/lib/auth";
import { logCsvExported } from "@/lib/audit";
import { applyImportPreview, buildImportPreview, loadImportContext } from "@/lib/csv-import";
import { displayValue, runSavedSearch, parseCsv, toCsv } from "@/lib/saved-search";
import { balanceSheet, coaForEntity, entityOfEntry, profitAndLoss } from "@/lib/accounting";
import { hiddenColumnIds } from "@/lib/column-access";
import { filterSeedRowsByLocation, locationGrantsByEntity } from "@/lib/company-access";
import { listLocationGrants } from "@/lib/accounting-reports";
import type { CoaRow, EntryRow, LineRow } from "@/lib/accounting";
import { computeClientProfit, computeJobProfit, computeUnattributed } from "@/lib/profitability";

export const dynamic = "force-dynamic";

// Computed accounting reports, keyed by dbKey. Null means "not a computed
// report": fall through to the generic seed export.
const COMPUTED_REPORTS = new Set(["accounting:general-ledger", "accounting:profit-and-loss", "accounting:balance-sheet"]);

// Computed profitability reports (feature f22): empty seed tables, rows
// computed live from jobs, time, expenses, and invoices.
const PROFIT_REPORTS = new Set(["reporting:job-costing-and-profitability", "reporting:client-profitability"]);

async function profitReportCsv(db: ReturnType<typeof getDb>, dbKey: string, entity: string, locationGrants?: Map<string, Set<string>> | null): Promise<string | null> {
  if (!PROFIT_REPORTS.has(dbKey)) return null;
  const companies = (
    (await db.prepare("SELECT data FROM crm_records WHERE db = ? ORDER BY position ASC").all("companies")) as { data: string }[]
  ).map((r) => JSON.parse(r.data) as { id: string; name: string; entity?: string });
  const byId = new Map(companies.map((c) => [String(c.id), c]));
  const companyName = (id: string) => byId.get(id)?.name || id;
  const companyEntity = (id: string) => byId.get(id)?.entity || "Entity 1";
  // Expenses carry an Entity column (index 5); a blank tag is Entity 1.
  const visible = (row: unknown[], entityIndex: number) => {
    const tag = String((row as unknown[])[entityIndex] || "") || "Entity 1";
    return tag === entity;
  };
  const jobs = computeJobProfit({
    jobs: await seedTableRows(db, "projects:jobs", locationGrants),
    time: await seedTableRows(db, "projects:time-tracking"),
    expenses: await seedTableRows(db, "accounting:expenses-and-receipts", locationGrants),
    invoices: await seedTableRows(db, "accounting:invoices-and-payments", locationGrants),
    users: await seedTableRows(db, "users:users"),
    companyName,
    companyEntity,
    activeEntity: entity,
    visible,
  });
  if (dbKey === "reporting:job-costing-and-profitability") {
    const rows: string[][] = jobs.map((j) => [
      j.title,
      j.companyName,
      j.status,
      money(j.revenue),
      String(j.timeHours),
      money(j.timeCost),
      money(j.expenseCost),
      money(j.totalCost),
      money(j.profit),
      j.margin == null ? "" : (j.margin * 100).toFixed(1),
      j.costCoverage === "complete" ? "Complete" : "Incomplete: " + j.costCoverageNotes.join(" "),
    ]);
    const tot = jobs.reduce(
      (a, j) => ({ revenue: a.revenue + j.revenue, cost: a.cost + j.totalCost, profit: a.profit + j.profit }),
      { revenue: 0, cost: 0, profit: 0 },
    );
    rows.push([
      "Total",
      "",
      "",
      money(tot.revenue),
      "",
      "",
      "",
      money(tot.cost),
      money(tot.profit),
      tot.revenue > 0 ? ((tot.profit / tot.revenue) * 100).toFixed(1) : "",
      jobs.some((j) => j.costCoverage !== "complete") ? "Incomplete: see job rows" : "Complete",
    ]);
    const unattributed = computeUnattributed({
      invoices: await seedTableRows(db, "accounting:invoices-and-payments", locationGrants),
      expenses: await seedTableRows(db, "accounting:expenses-and-receipts", locationGrants),
      companyEntity,
      activeEntity: entity,
      visible,
    });
    rows.push([
      "Unattributed (no job link)",
      "",
      "",
      money(unattributed.invoices.amount),
      "",
      "",
      "",
      money(unattributed.expenses.amount),
      "",
      "",
      "",
    ]);
    return toCsv(["Job", "Company", "Status", "Revenue", "Time hours", "Time cost", "Expenses", "Total cost", "Profit", "Margin %", "Cost coverage"], rows);
  }
  const clients = computeClientProfit({
    jobs,
    invoices: await seedTableRows(db, "accounting:invoices-and-payments", locationGrants),
    companyName,
    companyEntity,
    activeEntity: entity,
    companyVisible: (id) => companyEntity(id) === entity,
  });
  const rows: string[][] = clients.map((c) => [
    c.name,
    String(c.jobs),
    money(c.revenue),
    money(c.cost),
    money(c.profit),
    c.margin == null ? "" : (c.margin * 100).toFixed(1),
  ]);
  const tot = clients.reduce(
    (a, c) => ({ revenue: a.revenue + c.revenue, cost: a.cost + c.cost, profit: a.profit + c.profit }),
    { revenue: 0, cost: 0, profit: 0 },
  );
  rows.push([
    "Total",
    "",
    money(tot.revenue),
    money(tot.cost),
    money(tot.profit),
    tot.revenue > 0 ? ((tot.profit / tot.revenue) * 100).toFixed(1) : "",
  ]);
  return toCsv(["Client", "Jobs", "Revenue", "Cost", "Profit", "Margin %", "Cost coverage"], rows);
}

async function seedTableRows(
  db: ReturnType<typeof getDb>,
  key: string,
  locationGrants?: Map<string, Set<string>> | null
): Promise<unknown[][]> {
  const rows = (
    (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(key)) as { cells: string }[]
  ).map((r) => JSON.parse(r.cells) as unknown[]);
  if (!locationGrants || !locationGrants.size) return rows;
  // Location restriction (Codex PR #56): computed report CSVs read
  // seed rows directly, so they narrow by the caller's grants the
  // same way list views and saved-search reports do. Journal lines
  // follow their entry's location.
  if (key === "accounting:journal-lines") {
    const entries = await seedTableRows(db, "accounting:journal-entries", locationGrants);
    const visible = new Set(entries.map((e) => String(e[0])));
    return rows.filter((r) => visible.has(String(r[2] ?? "").replace(/^@sb:accounting:journal-entries:/, "")));
  }
  const meta = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(key)) as { cols: string } | undefined;
  if (!meta) return rows;
  return filterSeedRowsByLocation(key, JSON.parse(meta.cols) as [string, string?][], rows, locationGrants);
}

function money(n: number): string {
  return (Number(n) || 0).toFixed(2);
}

async function computedReportCsv(db: ReturnType<typeof getDb>, dbKey: string, period: string, entity: string, locationGrants?: Map<string, Set<string>> | null): Promise<string | null> {
  if (!COMPUTED_REPORTS.has(dbKey)) return null;
  const coa = await seedTableRows(db, "accounting:chart-of-accounts") as unknown as CoaRow[];
  const entries = await seedTableRows(db, "accounting:journal-entries", locationGrants) as unknown as EntryRow[];
  const lines = await seedTableRows(db, "accounting:journal-lines", locationGrants) as unknown as LineRow[];
  const entriesById = new Map(entries.map((e) => [e[0], e]));
  if (dbKey === "accounting:balance-sheet") {
    const bs = balanceSheet(coa, lines, entriesById, period, entity);
    // The mirror already returns only this entity's accounts (and drops
    // $0 rows, like the on-screen sheet), so no dedup is needed here.
    const rows: string[][] = [];
    for (const a of bs.assets) rows.push([a.label, "Asset", money(a.amount)]);
    rows.push(["Total assets", "Asset", money(bs.assetTotal)]);
    for (const l of bs.liabilities) rows.push([l.label, "Liability", money(l.amount)]);
    rows.push(["Total liabilities", "Liability", money(bs.liabilityTotal)]);
    for (const e of bs.equity) rows.push([e.label, "Equity", money(e.amount)]);
    rows.push(["Total equity", "Equity", money(bs.equityTotal)]);
    return toCsv(["Account", "Type", "Balance"], rows);
  }
  if (dbKey === "accounting:profit-and-loss") {
    const pl = profitAndLoss(coa, lines, entriesById, period, entity);
    const rows: string[][] = [];
    for (const i of pl.income) rows.push([i.label, "Income", money(i.amount)]);
    rows.push(["Total income", "Income", money(pl.incomeTotal)]);
    for (const e of pl.expenses) rows.push([e.label, "Expense", money(e.amount)]);
    rows.push(["Total expenses", "Expense", money(pl.expenseTotal)]);
    rows.push(["Net", "Total", money(pl.net)]);
    return toCsv(["Account", "Type", "Amount"], rows);
  }
  // General ledger: every journal line of this entity, grouped by account
  // in chart order, lines by entry date within an account, with the
  // running balance after each line (same math as the on-screen ledger:
  // opening plus movement signed by the account's normal balance).
  const rows: string[][] = [];
  const byAccount = new Map<string, LineRow[]>();
  for (const l of lines) {
    const e = entriesById.get(l[2]);
    if (!e || entityOfEntry(e) !== entity) continue;
    const arr = byAccount.get(l[3]) || [];
    arr.push(l);
    byAccount.set(l[3], arr);
  }
  for (const c of coaForEntity(coa, entity)) {
    const acctLines = (byAccount.get(c[0]) || []).slice().sort((a, b) => {
      const da = entriesById.get(a[2])?.[2] ?? "";
      const dbDate = entriesById.get(b[2])?.[2] ?? "";
      return da < dbDate ? -1 : da > dbDate ? 1 : 0;
    });
    let run = Number(c[4]) || 0;
    const debitNormal = c[3] === "Asset" || c[3] === "Expense";
    for (const l of acctLines) {
      const e = entriesById.get(l[2]);
      run += debitNormal ? (Number(l[4]) || 0) - (Number(l[5]) || 0) : (Number(l[5]) || 0) - (Number(l[4]) || 0);
      rows.push([c[1], e?.[2] ?? "", e?.[1] ?? l[2], money(Number(l[4]) || 0), money(Number(l[5]) || 0), money(run)]);
    }
  }
  return toCsv(["Account", "Date", "Entry", "Debit", "Credit", "Balance"], rows);
}

export async function GET(request: Request) {
  // Session gate (Dec 10, 2026, auth gaps): a whole-database CSV
  // download needs a signed-in Active user. Before this, the handler
  // served the file to anyone the middleware let through, and the
  // middleware only verifies a Supabase user exists, so a deactivated
  // user (or a Supabase user with no profile row) could still export.
  // The 401 the smoke test saw came from the middleware, not this
  // handler; the handler now enforces it itself too. Any Active role
  // may export; the import dialog is a regular-user flow in the UI.
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const url = new URL(request.url);
  const dbKey = url.searchParams.get("dbKey") ?? "";
  const period = url.searchParams.get("period") || "2026-12";
  const entity = (url.searchParams.get("entity") || session.defaultEntity).trim();
  if (!session.entities.includes(entity)) return authJson({error:"Business access required"}, 403);
  const hidden = await hiddenColumnIds(db, dbKey, session);
  const locationGrants = session.role === "Admin" || session.role === "Owner"
    ? null
    : locationGrantsByEntity(session.role, await listLocationGrants(db, [session.name, session.email || "", session.userId || ""]));
  const computed =
    (await computedReportCsv(db, dbKey, period, entity, locationGrants)) ?? (await profitReportCsv(db, dbKey, entity, locationGrants));
  const name = dbKey.replace(/[^a-z0-9]+/gi, "-");
  if (computed !== null) {
    if (hidden.length) return authJson({error:"Restricted report columns"}, 403);
    await logCsvExported(db, session.name, dbKey);
    return new Response(computed, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="actus-' + name + '.csv"',
      },
    });
  }
  const data = await runSavedSearch(db, { dbKey, filters: [] }, undefined, hidden, entity, locationGrants);
  if (data?.accessDenied) return authJson({error:"Export access denied"}, 403);
  if (!data) return jsonResponse({ error: "unknown database" }, 404);
  const headers = data.cols.map((c) => c.label);
  const rows: string[][] = [];
  for (const r of data.rows) {
    const row: string[] = [];
    for (const c of data.cols) row.push(await displayValue(db, r.values[c.id], entity));
    rows.push(row);
  }
  await logCsvExported(db, session.name, dbKey);
  return new Response(toCsv(headers, rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="actus-' + name + '.csv"',
    },
  });
}

export async function POST(request: Request) {
  // Same session gate as GET above: importing a CSV rewrites a whole
  // database, so it needs a signed-in Active user at the handler too.
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const body = (await request.json()) as {
    dbKey?: string;
    csv?: string;
    mapping?: Record<string, string>;
  };
  const db = getDb();
  if (typeof body.dbKey !== "string" || typeof body.csv !== "string" || !body.mapping) {
    return jsonResponse({ error: "dbKey, csv and mapping required" }, 400);
  }
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  if (parsed.kind === "crm") {
    return jsonResponse({ error: "CRM databases are export-only; import into a seeded database" }, 400);
  }
  const grid = parseCsv(body.csv);
  if (grid.length < 2) return jsonResponse({ error: "CSV needs a header row and at least one data row" }, 400);
  // A mapping that names a column id the database does not have is
  // rejected outright instead of silently dropping the values, so a
  // stale or mistyped mapping cannot lose data.
  const ctx = await loadImportContext(db, body.dbKey);
  if (!ctx) return jsonResponse({ error: "unknown database" }, 404);
  const byId = new Set(ctx.columns.map((c) => c.id));
  for (const h of grid[0]) {
    const colId = body.mapping[h];
    if (colId === undefined || colId === null || colId === "") continue;
    if (!byId.has(colId)) {
      return jsonResponse({ error: `CSV column "${h}" is mapped to unknown column "${colId}"` }, 400);
    }
  }
  if (!grid[0].some((h) => body.mapping![h])) {
    return jsonResponse({ error: "map at least one CSV column to a database column" }, 400);
  }
  // Preview first: only the create rows are applied. Duplicates and
  // invalid rows are skipped and reported, never written. The database
  // is snapshotted before the write (inside applyImportPreview) and
  // the import is recorded in the import history, so it can be rolled
  // back exactly.
  const preview = buildImportPreview(body.csv, body.dbKey, ctx.columns, ctx.existingFirstCells, body.mapping);
  if (!preview.valid) {
    return jsonResponse(
      {
        error: "Nothing new to import",
        createCount: preview.createCount,
        duplicateCount: preview.duplicateCount,
        invalidCount: preview.invalidCount,
        errors: preview.rows.flatMap((r) => r.errors).slice(0, 20),
      },
      400
    );
  }
  const actor = session.name;
  const { imported, historyId } = await applyImportPreview(db, body.dbKey, preview, actor);
  return jsonResponse({
    ok: true,
    imported,
    duplicates: preview.duplicateCount,
    invalid: preview.invalidCount,
    skipped: preview.skippedBlank,
    historyId,
  });
}
