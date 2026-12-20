// /api/accounting/reports (collect items 8, 9, 9b, Dec 16, 2026).
//
// GET returns the Accounting Reports card figures and the combined
// per-business and per-location columns for the businesses,
// locations, and dates picked. The scope is resolved on the server
// from the signed-in user's entity assignment and location grants
// (src/lib/accounting-reports.ts): a combined report only includes
// permitted businesses, and asking for a business or location
// outside the grants is a 403. Admin and Owner see everything.
//
// POST actions:
// - save-layout: my report card order and visibility for one
//   business. The user key comes from the session, never the body.
// - create-location: Admin or Owner adds a named location.
// - set-location-grants: Admin or Owner replaces one user's
//   location grants in one business. An empty list removes the
//   restriction for that business.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { CompanyAccessError, normalizeEntityTag } from "@/lib/company-access";
import { personalUserKey } from "@/lib/personal-layout";
import { collectEntrySources, repairBooks, repairHomeEntity, type RepairEntity } from "@/lib/journal-repair";
import type { CoaRow as AcctCoaRow, EntryRow as AcctEntryRow, LineRow as AcctLineRow } from "@/lib/accounting";
import {
  REPORT_CARDS,
  computeAccountingReports,
  createAccountingLocation,
  getReportLayout,
  isReportAdmin,
  listAccountingLocations,
  listLocationGrants,
  permittedLocations,
  resolveReportScope,
  saveReportLayout,
  setLocationGrants,
  type ReportBill,
  type ReportExpense,
  type ReportInvoice,
} from "@/lib/accounting-reports";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type SeedTable = { cols: [string, string?][]; rows: unknown[][] };

async function seedTable(db: ReturnType<typeof getDb>, key: string): Promise<SeedTable> {
  const meta = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(key)) as
    | { cols: string }
    | undefined;
  const rows = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(key)) as { cells: string }[];
  return {
    cols: meta ? (JSON.parse(meta.cols) as [string, string?][]) : [],
    rows: rows.map((r) => JSON.parse(r.cells) as unknown[]),
  };
}

function cell(table: SeedTable, row: unknown[], label: string): unknown {
  const idx = table.cols.findIndex((c) => c[0] === label);
  return idx >= 0 ? row[idx + 1] : undefined;
}
const text = (v: unknown): string => (v == null ? "" : String(v));
const money = (v: unknown): number => {
  const amount = typeof v === "string" ? Number(v.trim().replace(/[$,]/g, "")) : v;
  return typeof amount === "number" && Number.isFinite(amount) ? amount : 0;
};
const markerId = (v: unknown, dbKey: string): string =>
  text(v).replace("@sb:" + dbKey + ":", "");

function todayIso(): string {
  const n = new Date();
  const p = (x: number) => (x < 10 ? "0" : "") + x;
  return n.getFullYear() + "-" + p(n.getMonth() + 1) + "-" + p(n.getDate());
}

export async function GET(request: Request) {
  try {
    return await readReports(request);
  } catch (err) {
    console.error("Accounting reports failed", err);
    return authJson({error: "Could not load accounting reports. Check the database connection and migrations."}, 500);
  }
}

async function readReports(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const url = new URL(request.url);
  const to = url.searchParams.get("to") || todayIso();
  const from = url.searchParams.get("from") || to.slice(0, 4) + "-01-01";
  const requestedEntities = (url.searchParams.get("entities") || "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const requestedLocationKeys = (url.searchParams.get("locations") || "")
    .split("|").map((s) => s.trim()).filter(Boolean);
  const layoutEntity = normalizeEntityTag(url.searchParams.get("entity") || session.defaultEntity);

  const [coaDb, entriesDb, linesDb, entitiesDb, invoicesDb, billsDb, billPaymentsDb, expensesDb, paymentsDb, bankDb, payrollDb] =
    await Promise.all([
      seedTable(db, "accounting:chart-of-accounts"),
      seedTable(db, "accounting:journal-entries"),
      seedTable(db, "accounting:journal-lines"),
      seedTable(db, "users:entities"),
      seedTable(db, "accounting:invoices-and-payments"),
      seedTable(db, "accounting:vendor-bills"),
      seedTable(db, "accounting:bill-payments"),
      seedTable(db, "accounting:expenses-and-receipts"),
      seedTable(db, "accounting:payments"),
      seedTable(db, "accounting:bank-transactions"),
      seedTable(db, "hr:payroll"),
    ]);

  const entities = entitiesDb.rows.map((r) => ({
    tag: normalizeEntityTag(cell(entitiesDb, r, "Entity")),
    legalName: text(cell(entitiesDb, r, "Legal name")) || normalizeEntityTag(cell(entitiesDb, r, "Entity")),
  }));
  const allEntities = entities.map((e) => e.tag);
  const locations = await listAccountingLocations(db);
  const grants = await listLocationGrants(db, [session.name, session.email]);

  let scope;
  let baseScope;
  try {
    // The filter lists name everything the caller may pick, so they
    // resolve without the picked businesses and locations. The
    // figures resolve with the picks, and an unpermitted pick is a
    // 403 before any number is computed.
    baseScope = resolveReportScope({
      role: session.role,
      callerEntities: session.entities,
      allEntities,
      grants,
      knownLocations: locations,
    });
    if (!baseScope.entities.includes(layoutEntity)) throw new CompanyAccessError();
    scope = resolveReportScope({
      role: session.role,
      callerEntities: session.entities,
      allEntities,
      grants,
      knownLocations: locations,
      requestedEntities,
      requestedLocationKeys,
      // Default to the active business only (High 3): other
      // businesses join the report only when explicitly picked.
      // baseScope above stays unscoped so the filter lists can
      // still name every permitted business and location.
      activeEntity: layoutEntity,
    });
  } catch (err) {
    if (err instanceof CompanyAccessError) return authJson({ error: err.message }, 403);
    throw err;
  }

  // Read the repaired books, the same rows the native reports and
  // the combined boot payload read, so the anchors cannot move.
  const repairEntities: RepairEntity[] = entitiesDb.rows.map((r) => ({
    id: text(r[0]),
    tag: text(cell(entitiesDb, r, "Entity")),
    status: text(cell(entitiesDb, r, "Status")),
    legalName: text(cell(entitiesDb, r, "Legal name")),
  }));
  const sources = collectEntrySources({
    invoices: invoicesDb.rows,
    payments: paymentsDb.rows,
    expenses: expensesDb.rows,
    billPayments: billPaymentsDb.rows,
    bankTransactions: bankDb.rows,
    payRuns: payrollDb.rows,
  });
  // Never assign an ambiguous deleted business to whichever user
  // opened a report. With no Demo, infer a home only for a sole business.
  const activeEntity = allEntities.length === 1 && allEntities.includes(layoutEntity) ? layoutEntity : "Entity 1";
  const documentEntity = (value: unknown) => repairHomeEntity(normalizeEntityTag(value), repairEntities, activeEntity);
  const repaired = repairBooks(
    entriesDb.rows as unknown as AcctEntryRow[],
    linesDb.rows as unknown as AcctLineRow[],
    sources,
    coaDb.rows as unknown as AcctCoaRow[],
    { entities: repairEntities, activeEntity }
  );
  const entryLocationById = new Map<string, string>();
  for (const r of entriesDb.rows) {
    entryLocationById.set(text(r[0]), text(cell(entriesDb, r, "Location")));
  }

  const invoices: ReportInvoice[] = invoicesDb.rows.map((r) => ({
    id: text(r[0]),
    amount: money(cell(invoicesDb, r, "Amount")),
    owed: money(cell(invoicesDb, r, "Amount owed")),
    dueDate: text(cell(invoicesDb, r, "Due date")),
    status: text(cell(invoicesDb, r, "Status")),
    location: text(cell(invoicesDb, r, "Location")),
    entity: documentEntity(cell(invoicesDb, r, "Entity")),
    journalEntry: text(cell(invoicesDb, r, "Journal entry")),
  }));
  const bills: ReportBill[] = billsDb.rows.map((r) => ({
    id: text(r[0]),
    vendor: text(cell(billsDb, r, "Vendor")),
    date: text(cell(billsDb, r, "Date")),
    dueDate: text(cell(billsDb, r, "Due date")),
    amount: money(cell(billsDb, r, "Amount")),
    owed: money(cell(billsDb, r, "Amount owed")),
    location: text(cell(billsDb, r, "Location")),
    entity: documentEntity(cell(billsDb, r, "Entity")),
    journalEntry: text(cell(billsDb, r, "Journal entry")),
  }));
  const expenses: ReportExpense[] = expensesDb.rows.map((r) => ({
    id: text(r[0]),
    category: text(cell(expensesDb, r, "Category")),
    amount: money(cell(expensesDb, r, "Amount")),
    date: text(cell(expensesDb, r, "Date")),
    location: text(cell(expensesDb, r, "Location")),
    entity: documentEntity(cell(expensesDb, r, "Entity")),
    journalEntry: text(cell(expensesDb, r, "Journal entry")),
  }));

  const reports = computeAccountingReports({
    coa: (repaired.coa as unknown[][]).map((r) => ({
      id: text(r[0]),
      name: text(cell(coaDb, r, "Account")),
      code: text(cell(coaDb, r, "Code")),
      type: text(cell(coaDb, r, "Type")),
      balance: money(cell(coaDb, r, "Balance")),
      entity: normalizeEntityTag(cell(coaDb, r, "Entity")),
    })),
    entries: (repaired.entries as unknown[][]).map((r) => ({
      id: text(r[0]),
      date: text(r[2]),
      entity: normalizeEntityTag(r[4]),
      location: entryLocationById.get(text(r[0])) || text(r[5]),
    })),
    lines: (repaired.lines as unknown[][]).map((r) => ({
      id: text(r[0]),
      entry: text(cell(linesDb, r, "Entry")),
      account: text(cell(linesDb, r, "Account")),
      debit: money(cell(linesDb, r, "Debit")),
      credit: money(cell(linesDb, r, "Credit")),
    })),
    invoices,
    bills,
    billPayments: billPaymentsDb.rows.map((r) => ({
      billId: markerId(cell(billPaymentsDb, r, "Bill"), "accounting:vendor-bills"),
      amount: money(cell(billPaymentsDb, r, "Amount")),
      entity: documentEntity(cell(billPaymentsDb, r, "Entity")),
      journalEntry: text(cell(billPaymentsDb, r, "Journal entry")),
    })),
    expenses,
    payments: paymentsDb.rows.map((r) => ({
      invoiceId: markerId(cell(paymentsDb, r, "Invoice"), "accounting:invoices-and-payments"),
      amount: money(cell(paymentsDb, r, "Amount")),
      entity: documentEntity(cell(paymentsDb, r, "Entity")),
      journalEntry: text(cell(paymentsDb, r, "Journal entry")),
    })),
    entities,
    locations,
    scope,
    from,
    to,
  });

  const seenNames = [
    ...invoices.map((i) => ({ entity: i.entity, name: i.location })),
    ...bills.map((b) => ({ entity: b.entity, name: b.location })),
    ...expenses.map((e) => ({ entity: e.entity, name: e.location })),
  ];
  const layout = await getReportLayout(db, {
    entity: layoutEntity,
    userKey: personalUserKey(session),
  });

  return authJson({
    ok: true,
    from: reports.from,
    to: reports.to,
    isAdmin: scope.isAdmin,
    permittedEntities: entities.filter((e) => baseScope.entities.includes(e.tag)),
    availableLocations: permittedLocations({ scope: baseScope, knownLocations: locations, seenNames }),
    scope,
    cards: REPORT_CARDS,
    layout,
    layoutEntity,
    reports,
  });
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const db = getDb();
  const action = text(body.action);
  const entity = normalizeEntityTag(body.entity || session.defaultEntity);
  try {
    if (action === "save-layout") {
      if (!isReportAdmin(session.role) && !session.entities.includes(entity)) {
        return authJson({ error: "You do not have access to that business." }, 403);
      }
      const layout = await saveReportLayout(db, {
        entity,
        userKey: personalUserKey(session),
        layout: body.layout,
      });
      return authJson({ ok: true, entity, layout });
    }
    if (action === "create-location" || action === "set-location-grants") {
      if (!isReportAdmin(session.role)) {
        return authJson({ error: "Admin or Owner only" }, 403);
      }
      if (action === "create-location") {
        const location = await createAccountingLocation(db, { entity, name: text(body.name) });
        return authJson({ ok: true, location });
      }
      const grants = await setLocationGrants(db, {
        entity,
        userKey: text(body.user),
        locationNames: Array.isArray(body.locationNames)
          ? body.locationNames.map((n) => text(n))
          : [],
      });
      return authJson({ ok: true, entity, grants });
    }
    return authJson({ error: "That action is not recognized." }, 400);
  } catch (err) {
    if (err instanceof CompanyAccessError) return authJson({ error: err.message }, 403);
    return authJson(
      { error: err instanceof Error ? err.message : "Could not save that change." },
      400
    );
  }
}
