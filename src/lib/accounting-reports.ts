// Accounting Reports (collect items 8, 9, 9b, Dec 16, 2026).
//
// One server-side computation behind the Accounting Reports page
// (customizable chart cards) and the Combined P&L and balance sheet
// page (multi-select businesses and locations). The browser only
// draws SVG from the figures this module returns, so the numbers a
// person sees are the numbers the API enforces.
//
// Permission rule (item 9b): the caller is assigned to some
// businesses in users:entity-access, the same assignment
// company-access.ts enforces everywhere else. A combined report only
// ever includes permitted businesses. Asking explicitly for a
// business or location outside the caller's grants is a 403, never a
// silent fallback, matching route-auth.ts. Admin and Owner callers
// see every business and location. Location grants
// (location_access_grants, migration 0035) narrow one business to
// named locations; a user with no grant rows for a business sees all
// of that business's locations, so existing users keep working
// until an admin restricts them.
//
// Locations (item 9): accounting_locations holds the named places a
// business operates from (Demo seeds Fort Mill and Remote, the tags
// the sample invoices, expenses, and bills already carry). A journal
// entry names its location in its Location cell; when that cell is
// blank the location is read from the source document that posted
// the entry (invoice, expense, vendor bill, or payment), and when
// neither names one the entry reads as No location. Opening
// balances belong to No location, so the location columns always
// add back up to the business total and the accounting anchors do
// not move.

import type { ActusDb } from "./db";
import { CompanyAccessError, normalizeEntityTag } from "./company-access";
import { AP_AGING_BUCKETS, CASH_ACCOUNT_CODES, PAYABLES_CODE, RECEIVABLES_CODE } from "./accounting";

export const NO_LOCATION = "__none__";
export const NO_LOCATION_LABEL = "No location";
export const DEMO_LOCATION_NAMES = ["Fort Mill", "Remote"] as const;

/* ---------------- report cards and layout ---------------- */

export type ReportCardId =
  | "income-expenses"
  | "profit-loss"
  | "balance-sheet"
  | "cash-flow"
  | "ap-aging"
  | "ar-invoices"
  | "expenses-by-category";

export const REPORT_CARDS: { id: ReportCardId; title: string; description: string }[] = [
  { id: "income-expenses", title: "Income and expenses", description: "Money earned and money spent, month by month." },
  { id: "profit-loss", title: "Profit and loss summary", description: "Income, expenses, and net income for the dates picked." },
  { id: "balance-sheet", title: "Balance sheet", description: "What the business owns and what it owes." },
  { id: "cash-flow", title: "Cash flow", description: "Cash in and cash out for the dates picked." },
  { id: "ap-aging", title: "Bills to pay (AP aging)", description: "Vendor bills still owed, grouped by how far past due they are." },
  { id: "ar-invoices", title: "Invoices owed to you (AR)", description: "Customer invoices still owed and how much is overdue." },
  { id: "expenses-by-category", title: "Expenses by category", description: "Where the money went, grouped by category." },
];

const CARD_IDS = new Set<string>(REPORT_CARDS.map((c) => c.id));

export type ReportLayoutCard = { id: ReportCardId; visible: boolean };
export type ReportLayout = { cards: ReportLayoutCard[] };

export function defaultReportLayout(): ReportLayout {
  return { cards: REPORT_CARDS.map((c) => ({ id: c.id, visible: true })) };
}

/** Coerce stored layout JSON into a safe layout. Unknown cards drop,
 *  missing cards come back at the end, visible, so a card added in a
 *  later version shows up instead of staying hidden forever. */
export function normalizeReportLayout(raw: unknown): ReportLayout {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const seen = new Set<string>();
  const cards: ReportLayoutCard[] = [];
  if (Array.isArray(r.cards)) {
    for (const item of r.cards) {
      const c = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const id = String(c.id ?? "");
      if (!CARD_IDS.has(id) || seen.has(id)) continue;
      seen.add(id);
      cards.push({ id: id as ReportCardId, visible: c.visible !== false });
    }
  }
  for (const c of REPORT_CARDS) {
    if (!seen.has(c.id)) cards.push({ id: c.id, visible: true });
  }
  return { cards };
}

/** Swap one card with its neighbour. Returns a new layout. */
export function moveReportCard(layout: ReportLayout, id: ReportCardId, dir: -1 | 1): ReportLayout {
  const cards = normalizeReportLayout(layout).cards.slice();
  const idx = cards.findIndex((c) => c.id === id);
  const next = idx + dir;
  if (idx < 0 || next < 0 || next >= cards.length) return { cards };
  const tmp = cards[idx];
  cards[idx] = cards[next];
  cards[next] = tmp;
  return { cards };
}

export function setReportCardVisible(layout: ReportLayout, id: ReportCardId, visible: boolean): ReportLayout {
  return {
    cards: normalizeReportLayout(layout).cards.map((c) => (c.id === id ? { ...c, visible } : c)),
  };
}

/* ---------------- inputs ---------------- */

export type ReportCoaRow = { id: string; name: string; code: string; type: string; balance: number; entity: string };
export type ReportEntry = { id: string; date: string; entity: string; location?: string };
export type ReportLine = { id: string; entry: string; account: string; debit: number; credit: number };
export type ReportInvoice = {
  id: string; amount: number; owed: number; dueDate: string; status: string;
  location: string; entity: string; journalEntry?: string;
};
export type ReportBill = {
  id: string; vendor: string; date: string; dueDate: string; amount: number; owed: number;
  location: string; entity: string; journalEntry?: string;
};
export type ReportBillPayment = { billId: string; amount: number; entity: string; journalEntry?: string };
export type ReportExpense = {
  id: string; category: string; amount: number; date: string;
  location: string; entity: string; journalEntry?: string;
};
export type ReportPayment = { invoiceId: string; amount: number; entity: string; journalEntry?: string };
export type ReportLocation = { id: string; entity: string; name: string; status: string };
export type ReportEntity = { tag: string; legalName: string };
export type LocationGrant = { entity: string; locationName: string };

export type ReportScope = {
  /** Businesses included, in the order requested or assigned. */
  entities: string[];
  /** Location keys ("Entity 1::Fort Mill") included, or null for
   *  every location including No location. */
  locationKeys: string[] | null;
  isAdmin: boolean;
};

export function locationKey(entity: string, name: string): string {
  return normalizeEntityTag(entity) + "::" + (name || NO_LOCATION);
}

export function parseLocationKey(key: string): { entity: string; name: string } {
  const idx = key.indexOf("::");
  if (idx < 0) return { entity: normalizeEntityTag(key), name: NO_LOCATION };
  return { entity: normalizeEntityTag(key.slice(0, idx)), name: key.slice(idx + 2) || NO_LOCATION };
}

export function isReportAdmin(role: string): boolean {
  return role === "Admin" || role === "Owner";
}

/**
 * Resolve what a caller may see. `allEntities` is every business in
 * the install, `callerEntities` the caller's assignment, `grants`
 * the caller's location grants, and `knownLocations` every location
 * row in the install. Explicit requests outside the grants throw
 * CompanyAccessError (403).
 *
 * Default scope (Dec 19, 2026 audit, High 3): when `activeEntity`
 * is named and the caller made no explicit pick, the report covers
 * the active business only. Other businesses are opt-in through
 * `requestedEntities`, so opening Accounting Reports in one
 * business never totals every business by default. The combined
 * report follows the same default. Callers that need the full
 * permitted list (the filter checkboxes) omit `activeEntity`.
 */
export function resolveReportScope(input: {
  role: string;
  callerEntities: string[];
  allEntities: string[];
  grants: LocationGrant[];
  knownLocations: ReportLocation[];
  requestedEntities?: string[];
  requestedLocationKeys?: string[];
  activeEntity?: string;
}): ReportScope {
  const admin = isReportAdmin(input.role);
  const permitted = admin
    ? input.allEntities.slice()
    : input.callerEntities.filter((t) => input.allEntities.includes(t));
  const requested = (input.requestedEntities ?? []).map((t) => normalizeEntityTag(t)).filter(Boolean);
  for (const tag of requested) {
    if (!permitted.includes(tag)) throw new CompanyAccessError();
  }
  const active = input.activeEntity ? normalizeEntityTag(input.activeEntity) : "";
  const entities = requested.length
    ? [...new Set(requested)]
    : active && permitted.includes(active)
      ? [active]
      : permitted;

  // Location restriction per business: grant rows narrow that
  // business to the named locations. No rows means no narrowing.
  const grantsByEntity = new Map<string, Set<string>>();
  if (!admin) {
    for (const g of input.grants) {
      const tag = normalizeEntityTag(g.entity);
      if (!grantsByEntity.has(tag)) grantsByEntity.set(tag, new Set());
      grantsByEntity.get(tag)!.add(g.locationName);
    }
  }
  const locationPermitted = (entity: string, name: string): boolean => {
    if (admin) return true;
    if (!permitted.includes(entity)) return false;
    const granted = grantsByEntity.get(entity);
    if (!granted) return true;
    // No location stays visible to a restricted user only when the
    // grant names it, so unassigned activity cannot leak past a
    // location restriction.
    return granted.has(name);
  };

  const requestedKeys = (input.requestedLocationKeys ?? []).filter(Boolean);
  let locationKeys: string[] | null = null;
  if (requestedKeys.length) {
    locationKeys = [];
    for (const key of requestedKeys) {
      const { entity, name } = parseLocationKey(key);
      if (!entities.includes(entity) || !locationPermitted(entity, name)) {
        throw new CompanyAccessError("You do not have access to that location.");
      }
      const normalized = locationKey(entity, name);
      if (!locationKeys.includes(normalized)) locationKeys.push(normalized);
    }
  } else if (!admin && grantsByEntity.size) {
    // No explicit pick, but grants narrow the view: scope to the
    // granted locations in the selected businesses, plus every
    // location of businesses with no grant rows.
    locationKeys = [];
    for (const tag of entities) {
      const granted = grantsByEntity.get(tag);
      if (!granted) {
        for (const loc of input.knownLocations) {
          if (normalizeEntityTag(loc.entity) === tag) locationKeys.push(locationKey(tag, loc.name));
        }
        locationKeys.push(locationKey(tag, NO_LOCATION));
      } else {
        for (const name of granted) locationKeys.push(locationKey(tag, name));
      }
    }
    locationKeys = [...new Set(locationKeys)];
  }
  return { entities, locationKeys, isAdmin: admin };
}

/** Locations the caller may pick from, for the filter list. Only
 *  permitted businesses and granted locations are named. */
export function permittedLocations(input: {
  scope: ReportScope;
  knownLocations: ReportLocation[];
  seenNames: { entity: string; name: string }[];
}): { entity: string; name: string; key: string; label: string }[] {
  const out: { entity: string; name: string; key: string; label: string }[] = [];
  const seen = new Set<string>();
  const push = (entity: string, name: string) => {
    const tag = normalizeEntityTag(entity);
    if (!input.scope.entities.includes(tag)) return;
    const key = locationKey(tag, name);
    if (seen.has(key)) return;
    if (input.scope.locationKeys && !input.scope.locationKeys.includes(key)) return;
    seen.add(key);
    out.push({ entity: tag, name, key, label: name === NO_LOCATION ? NO_LOCATION_LABEL : name });
  };
  for (const loc of input.knownLocations) {
    if (loc.status && loc.status !== "Active") continue;
    push(loc.entity, loc.name);
  }
  for (const s of input.seenNames) {
    if (s.name) push(s.entity, s.name);
  }
  for (const tag of input.scope.entities) push(tag, NO_LOCATION);
  return out.sort((a, b) => a.entity.localeCompare(b.entity) || a.label.localeCompare(b.label));
}

/* ---------------- computation ---------------- */

export type ColumnFigures = {
  key: string;
  label: string;
  kind: "entity" | "location" | "total";
  entity: string;
  locationName: string;
  income: number;
  expenses: number;
  net: number;
  assets: number;
  liabilities: number;
  equity: number;
  netIncomeYtd: number;
  totalLiabEquity: number;
  difference: number;
  balanced: boolean;
};

export type AccountingReports = {
  from: string;
  to: string;
  scope: ReportScope;
  columns: ColumnFigures[];
  trend: { month: string; label: string; income: number; expenses: number; net: number }[];
  profitLoss: {
    income: { label: string; amount: number }[];
    expenses: { label: string; amount: number }[];
    incomeTotal: number;
    expenseTotal: number;
    net: number;
    openingIncome: number;
    openingExpenses: number;
  };
  balanceSheet: {
    assets: number;
    liabilities: number;
    equity: number;
    netIncomeYtd: number;
    totalLiabEquity: number;
    difference: number;
    balanced: boolean;
    topAssets: { label: string; amount: number }[];
  };
  cashFlow: {
    operatingIn: number; operatingOut: number;
    financingIn: number; financingOut: number;
    otherIn: number; otherOut: number;
    net: number;
  };
  apAging: { buckets: string[]; totals: number[]; grand: number; billCount: number };
  arInvoices: { owed: number; overdue: number; dueSoon: number; count: number; overdueCount: number };
  expensesByCategory: { label: string; amount: number }[];
  notes: string[];
};

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function monthLabel(ym: string): string {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const m = Number(ym.slice(5, 7));
  return (names[m - 1] || ym) + " " + ym.slice(0, 4);
}

export function computeAccountingReports(input: {
  coa: ReportCoaRow[];
  entries: ReportEntry[];
  lines: ReportLine[];
  invoices: ReportInvoice[];
  bills: ReportBill[];
  billPayments: ReportBillPayment[];
  expenses: ReportExpense[];
  payments: ReportPayment[];
  entities: ReportEntity[];
  locations: ReportLocation[];
  scope: ReportScope;
  from: string;
  to: string;
}): AccountingReports {
  let from = DATE_RE.test(input.from) ? input.from : input.to.slice(0, 4) + "-01-01";
  let to = DATE_RE.test(input.to) ? input.to : from;
  if (from > to) { const tmp = from; from = to; to = tmp; }
  const scope = input.scope;
  const inEntities = new Set(scope.entities);
  const inLocations = scope.locationKeys ? new Set(scope.locationKeys) : null;
  const locationInScope = (entity: string, name: string): boolean =>
    inEntities.has(normalizeEntityTag(entity)) &&
    (!inLocations || inLocations.has(locationKey(entity, name || NO_LOCATION)));

  // Entry location: the entry's own Location cell wins, then the
  // source document that posted it, then No location. A06: the
  // source document must belong to the same business as the entry.
  // Record ids repeat across businesses, so a same-id invoice in
  // another business must never lend its location to this entry
  // and move it into (or out of) a location filter.
  const entryById = new Map(input.entries.map((e) => [e.id, e]));
  const derivedLocation = new Map<string, string>();
  const derive = (entryId: string | undefined, entity: string, name: string) => {
    if (!entryId || !name || derivedLocation.has(entryId)) return;
    const entry = entryById.get(entryId);
    if (!entry) return;
    if (normalizeEntityTag(entry.entity) !== normalizeEntityTag(entity)) return;
    derivedLocation.set(entryId, name);
  };
  for (const inv of input.invoices) derive(inv.journalEntry, inv.entity, inv.location);
  for (const exp of input.expenses) derive(exp.journalEntry, exp.entity, exp.location);
  for (const bill of input.bills) derive(bill.journalEntry, bill.entity, bill.location);
  const invoiceByEntityId = new Map(
    input.invoices.map((i) => [normalizeEntityTag(i.entity) + "::" + i.id, i.location]));
  for (const pay of input.payments) {
    derive(pay.journalEntry, pay.entity,
      invoiceByEntityId.get(normalizeEntityTag(pay.entity) + "::" + pay.invoiceId) || "");
  }
  const billByEntityId = new Map(
    input.bills.map((b) => [normalizeEntityTag(b.entity) + "::" + b.id, b.location]));
  for (const bp of input.billPayments) {
    derive(bp.journalEntry, bp.entity,
      billByEntityId.get(normalizeEntityTag(bp.entity) + "::" + bp.billId) || "");
  }

  const entryLocationName = (e: ReportEntry): string =>
    (e.location || "").trim() || derivedLocation.get(e.id) || NO_LOCATION;
  const accountById = new Map(input.coa.map((a) => [a.id, a]));

  // Opening year-to-date Income and Expense activity counts in the
  // profit and loss only when the picked range starts at or before
  // January 1 of the end year. A December-only range therefore
  // reads December activity alone, and a year-to-date range ties to
  // the native full-year profit and loss.
  const includeOpeningPl = from <= to.slice(0, 4) + "-01-01";

  type Acc = {
    income: number; expenses: number;
    assets: number; liabilities: number; equity: number;
    netIncomeYtd: number;
  };
  const blank = (): Acc => ({ income: 0, expenses: 0, assets: 0, liabilities: 0, equity: 0, netIncomeYtd: 0 });
  const entityAcc = new Map<string, Acc>();
  const locationAcc = new Map<string, Acc>();
  for (const tag of scope.entities) entityAcc.set(tag, blank());
  const accFor = (entity: string, name: string): Acc[] => {
    const out: Acc[] = [];
    const e = entityAcc.get(normalizeEntityTag(entity));
    if (e) out.push(e);
    const key = locationKey(entity, name);
    if (!locationAcc.has(key)) locationAcc.set(key, blank());
    out.push(locationAcc.get(key)!);
    return out;
  };

  // Opening balances sit in No location.
  for (const a of input.coa) {
    const entity = normalizeEntityTag(a.entity);
    if (!locationInScope(entity, NO_LOCATION)) continue;
    for (const acc of accFor(entity, NO_LOCATION)) {
      if (a.type === "Asset") acc.assets += num(a.balance);
      else if (a.type === "Liability") acc.liabilities += num(a.balance);
      else if (a.type === "Equity") acc.equity += num(a.balance);
      else if (a.type === "Income") {
        acc.netIncomeYtd += num(a.balance);
        if (includeOpeningPl) acc.income += num(a.balance);
      } else if (a.type === "Expense") {
        acc.netIncomeYtd -= num(a.balance);
        if (includeOpeningPl) acc.expenses += num(a.balance);
      }
    }
  }

  const trendByMonth = new Map<string, { income: number; expenses: number }>();
  const plIncomeByAccount = new Map<string, number>();
  const plExpenseByAccount = new Map<string, number>();
  const assetByAccount = new Map<string, number>();
  let openingIncome = 0;
  let openingExpenses = 0;
  if (includeOpeningPl) {
    for (const a of input.coa) {
      if (!locationInScope(a.entity, NO_LOCATION)) continue;
      if (a.type === "Income") {
        openingIncome += num(a.balance);
        if (num(a.balance)) plIncomeByAccount.set(a.name, (plIncomeByAccount.get(a.name) || 0) + num(a.balance));
      } else if (a.type === "Expense") {
        openingExpenses += num(a.balance);
        if (num(a.balance)) plExpenseByAccount.set(a.name, (plExpenseByAccount.get(a.name) || 0) + num(a.balance));
      }
    }
  }

  // Cash flow buckets, same counterpart rule as accounting.cashFlow.
  const cashIds = new Set(
    input.coa.filter((a) => CASH_ACCOUNT_CODES.has(a.code)).map((a) => a.id)
  );
  const receivablesIds = new Set(input.coa.filter((a) => a.code === RECEIVABLES_CODE).map((a) => a.id));
  const payablesIds = new Set(input.coa.filter((a) => a.code === PAYABLES_CODE).map((a) => a.id));
  const linesByEntry = new Map<string, ReportLine[]>();
  for (const l of input.lines) {
    const arr = linesByEntry.get(l.entry) || [];
    arr.push(l);
    linesByEntry.set(l.entry, arr);
  }
  const cash = { operatingIn: 0, operatingOut: 0, financingIn: 0, financingOut: 0, otherIn: 0, otherOut: 0, net: 0 };

  let mismatchedLines = 0;
  for (const l of input.lines) {
    const entry = entryById.get(l.entry);
    const account = accountById.get(l.account);
    if (!entry || !account) continue;
    // A line whose account belongs to another business is a broken
    // link, not this business's activity. Counting it here would
    // leak the other business into this report and unbalance both.
    if (normalizeEntityTag(entry.entity) !== normalizeEntityTag(account.entity)) {
      mismatchedLines += 1;
      continue;
    }
    const entity = normalizeEntityTag(entry.entity);
    const name = entryLocationName(entry);
    if (!locationInScope(entity, name)) continue;
    const date = DATE_RE.test(entry.date) ? entry.date : "";
    const d = num(l.debit);
    const c = num(l.credit);
    const inRange = !!date && date >= from && date <= to;
    const upTo = !!date && date <= to;
    const inYtd = upTo && date.slice(0, 4) === to.slice(0, 4);
    for (const acc of accFor(entity, name)) {
      if (account.type === "Income") {
        if (inRange) acc.income += c - d;
        if (inYtd) acc.netIncomeYtd += c - d;
      } else if (account.type === "Expense") {
        if (inRange) acc.expenses += d - c;
        if (inYtd) acc.netIncomeYtd -= d - c;
      } else if (upTo) {
        if (account.type === "Asset") acc.assets += d - c;
        else if (account.type === "Liability") acc.liabilities += c - d;
        else if (account.type === "Equity") acc.equity += c - d;
      }
    }
    if (inRange && account.type === "Income") {
      const ym = date.slice(0, 7);
      const t = trendByMonth.get(ym) || { income: 0, expenses: 0 };
      t.income += c - d;
      trendByMonth.set(ym, t);
      plIncomeByAccount.set(account.name, (plIncomeByAccount.get(account.name) || 0) + (c - d));
    }
    if (inRange && account.type === "Expense") {
      const ym = date.slice(0, 7);
      const t = trendByMonth.get(ym) || { income: 0, expenses: 0 };
      t.expenses += d - c;
      trendByMonth.set(ym, t);
      plExpenseByAccount.set(account.name, (plExpenseByAccount.get(account.name) || 0) + (d - c));
    }
    if (upTo && account.type === "Asset") {
      assetByAccount.set(account.name, (assetByAccount.get(account.name) || 0) + (d - c));
    }
    if (inRange && cashIds.has(l.account) && (d || c)) {
      const others = (linesByEntry.get(l.entry) || []).filter((x) => x.account !== l.account);
      const counterpart = others[0] ? accountById.get(others[0].account) : undefined;
      let bucket: "operating" | "financing" | "other" = "operating";
      if (counterpart?.type === "Equity") bucket = "financing";
      else if (counterpart?.type === "Asset" && !receivablesIds.has(counterpart.id)) bucket = "other";
      else if (counterpart?.type === "Liability" && !payablesIds.has(counterpart.id)) bucket = "other";
      if (d > 0) cash[(bucket + "In") as "operatingIn"] += d;
      if (c > 0) cash[(bucket + "Out") as "operatingOut"] += c;
    }
  }
  cash.net = cash.operatingIn + cash.financingIn + cash.otherIn - cash.operatingOut - cash.financingOut - cash.otherOut;

  // Asset composition includes opening balances.
  for (const a of input.coa) {
    if (a.type !== "Asset" || !locationInScope(a.entity, NO_LOCATION)) continue;
    assetByAccount.set(a.name, (assetByAccount.get(a.name) || 0) + num(a.balance));
  }

  const legalName = new Map(input.entities.map((e) => [normalizeEntityTag(e.tag), e.legalName]));
  const toColumn = (
    key: string, label: string, kind: ColumnFigures["kind"], entity: string, locationName: string, acc: Acc
  ): ColumnFigures => {
    const totalLiabEquity = acc.liabilities + acc.equity + acc.netIncomeYtd;
    const difference = acc.assets - totalLiabEquity;
    return {
      key, label, kind, entity, locationName,
      income: acc.income, expenses: acc.expenses, net: acc.income - acc.expenses,
      assets: acc.assets, liabilities: acc.liabilities, equity: acc.equity,
      netIncomeYtd: acc.netIncomeYtd, totalLiabEquity, difference,
      balanced: Math.abs(difference) < 0.005,
    };
  };

  const columns: ColumnFigures[] = [];
  for (const tag of scope.entities) {
    columns.push(toColumn("entity:" + tag, legalName.get(tag) || tag, "entity", tag, "", entityAcc.get(tag) || blank()));
  }
  // Location columns: the picked locations, or every location with
  // activity plus the named locations of the picked businesses.
  const locationKeysToShow = new Set<string>();
  if (scope.locationKeys) {
    for (const key of scope.locationKeys) locationKeysToShow.add(key);
  } else {
    for (const key of locationAcc.keys()) locationKeysToShow.add(key);
    for (const loc of input.locations) {
      if (inEntities.has(normalizeEntityTag(loc.entity))) locationKeysToShow.add(locationKey(loc.entity, loc.name));
    }
    for (const tag of scope.entities) locationKeysToShow.add(locationKey(tag, NO_LOCATION));
  }
  const locationColumns = [...locationKeysToShow]
    .sort((a, b) => a.localeCompare(b))
    .map((key) => {
      const { entity, name } = parseLocationKey(key);
      const label = (name === NO_LOCATION ? NO_LOCATION_LABEL : name) +
        (scope.entities.length > 1 ? " (" + (legalName.get(entity) || entity) + ")" : "");
      return toColumn("location:" + key, label, "location", entity, name, locationAcc.get(key) || blank());
    });
  columns.push(...locationColumns);
  const totalAcc = blank();
  for (const tag of scope.entities) {
    const acc = entityAcc.get(tag) || blank();
    totalAcc.income += acc.income;
    totalAcc.expenses += acc.expenses;
    totalAcc.assets += acc.assets;
    totalAcc.liabilities += acc.liabilities;
    totalAcc.equity += acc.equity;
    totalAcc.netIncomeYtd += acc.netIncomeYtd;
  }
  columns.push(toColumn("total", "Total", "total", "", "", totalAcc));

  // Trend months across the picked range, capped at 36 months.
  const trend: AccountingReports["trend"] = [];
  {
    let y = Number(from.slice(0, 4));
    let m = Number(from.slice(5, 7));
    const y1 = Number(to.slice(0, 4));
    const m1 = Number(to.slice(5, 7));
    let guard = 0;
    while ((y < y1 || (y === y1 && m <= m1)) && guard < 36) {
      const ym = y + "-" + (m < 10 ? "0" : "") + m;
      const t = trendByMonth.get(ym) || { income: 0, expenses: 0 };
      trend.push({ month: ym, label: monthLabel(ym), income: t.income, expenses: t.expenses, net: t.income - t.expenses });
      m += 1;
      if (m > 12) { m = 1; y += 1; }
      guard += 1;
    }
  }

  const sortAmounts = (map: Map<string, number>) =>
    [...map.entries()]
      .filter(([, v]) => Math.abs(v) >= 0.005)
      .map(([label, amount]) => ({ label, amount }))
      .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  const incomeLines = sortAmounts(plIncomeByAccount);
  const expenseLines = sortAmounts(plExpenseByAccount);
  const incomeTotal = incomeLines.reduce((s, x) => s + x.amount, 0);
  const expenseTotal = expenseLines.reduce((s, x) => s + x.amount, 0);

  // AP aging as of the end date. Bill payments are authoritative
  // when any exist, the same rule as accounting.apAging.
  // Bill payments count only against a bill in the same business,
  // and they are authoritative per business: payments recorded in
  // another business do not switch this business's AP aging from
  // the bill's own owed amount to a recomputed one.
  const paidByBill = new Map<string, number>();
  const billPaymentEntities = new Set<string>();
  for (const p of input.billPayments) {
    const key = normalizeEntityTag(p.entity) + "::" + p.billId;
    paidByBill.set(key, (paidByBill.get(key) || 0) + num(p.amount));
    billPaymentEntities.add(normalizeEntityTag(p.entity));
  }
  const apTotals = [0, 0, 0, 0, 0];
  let apGrand = 0;
  let apCount = 0;
  const parseMs = (d: string): number => {
    if (!DATE_RE.test(d)) return NaN;
    return Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  };
  const toMs = parseMs(to);
  for (const bill of input.bills) {
    if (!locationInScope(bill.entity, bill.location || NO_LOCATION)) continue;
    if (DATE_RE.test(bill.date) && bill.date > to) continue;
    const owed = billPaymentEntities.has(normalizeEntityTag(bill.entity))
      ? Math.max(0, num(bill.amount) - (paidByBill.get(normalizeEntityTag(bill.entity) + "::" + bill.id) || 0))
      : Math.max(0, num(bill.owed));
    if (!(owed > 0)) continue;
    const dueMs = parseMs(bill.dueDate);
    const days = Number.isNaN(dueMs) || Number.isNaN(toMs) ? 0 : Math.floor((toMs - dueMs) / 86400000);
    const bucket = days >= 91 ? 4 : days >= 61 ? 3 : days >= 31 ? 2 : days >= 1 ? 1 : 0;
    apTotals[bucket] += owed;
    apGrand += owed;
    apCount += 1;
  }

  let arOwed = 0;
  let arOverdue = 0;
  let arDueSoon = 0;
  let arCount = 0;
  let arOverdueCount = 0;
  for (const inv of input.invoices) {
    if (!locationInScope(inv.entity, inv.location || NO_LOCATION)) continue;
    const owed = Math.max(0, num(inv.owed));
    if (!(owed > 0)) continue;
    arOwed += owed;
    arCount += 1;
    const dueMs = parseMs(inv.dueDate);
    if (!Number.isNaN(dueMs) && !Number.isNaN(toMs)) {
      if (dueMs < toMs) { arOverdue += owed; arOverdueCount += 1; }
      else if (dueMs - toMs <= 30 * 86400000) arDueSoon += owed;
    }
  }

  const categoryTotals = new Map<string, number>();
  for (const exp of input.expenses) {
    if (!locationInScope(exp.entity, exp.location || NO_LOCATION)) continue;
    if (!DATE_RE.test(exp.date) || exp.date < from || exp.date > to) continue;
    const label = exp.category || "Uncategorized";
    categoryTotals.set(label, (categoryTotals.get(label) || 0) + num(exp.amount));
  }
  const expensesByCategory = categoryTotals.size
    ? sortAmounts(categoryTotals)
    : expenseLines.slice(0, 8);

  const notes = [
    "Intercompany balances are not eliminated. A sale from one business to another counts in both businesses, so the total double-counts internal trade.",
    "Opening balances sit in the No location column, so the location columns add back up to the business total.",
  ];
  if (includeOpeningPl && (openingIncome || openingExpenses)) {
    notes.push("Profit and loss includes opening year-to-date activity because the start date is on or before January 1. The month trend shows journal activity only.");
  }
  if (scope.locationKeys) {
    notes.push("Only the picked locations are included. Activity with no location is left out unless No location is picked.");
  }
  if (mismatchedLines > 0) {
    notes.push(`${mismatchedLines} journal line${mismatchedLines === 1 ? "" : "s"} point at an account in a different business and were left out. Review those entries before relying on this report.`);
  }

  return {
    from,
    to,
    scope,
    columns,
    trend,
    profitLoss: {
      income: incomeLines,
      expenses: expenseLines,
      incomeTotal,
      expenseTotal,
      net: incomeTotal - expenseTotal,
      openingIncome,
      openingExpenses,
    },
    balanceSheet: {
      assets: totalAcc.assets,
      liabilities: totalAcc.liabilities,
      equity: totalAcc.equity,
      netIncomeYtd: totalAcc.netIncomeYtd,
      totalLiabEquity: totalAcc.liabilities + totalAcc.equity + totalAcc.netIncomeYtd,
      difference: totalAcc.assets - (totalAcc.liabilities + totalAcc.equity + totalAcc.netIncomeYtd),
      balanced: Math.abs(totalAcc.assets - (totalAcc.liabilities + totalAcc.equity + totalAcc.netIncomeYtd)) < 0.005,
      topAssets: sortAmounts(assetByAccount).slice(0, 6),
    },
    cashFlow: cash,
    apAging: { buckets: AP_AGING_BUCKETS.slice(), totals: apTotals, grand: apGrand, billCount: apCount },
    arInvoices: { owed: arOwed, overdue: arOverdue, dueSoon: arDueSoon, count: arCount, overdueCount: arOverdueCount },
    expensesByCategory,
    notes,
  };
}

/* ---------------- storage (migration 0035) ---------------- */

async function tableExists(db: ActusDb, table: string): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM " + table + " LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

export async function listAccountingLocations(db: ActusDb): Promise<ReportLocation[]> {
  if (!(await tableExists(db, "accounting_locations"))) return [];
  const rows = (await db
    .prepare("SELECT id, entity, name, status FROM accounting_locations ORDER BY entity ASC, name ASC")
    .all()) as { id: string; entity: string; name: string; status: string }[];
  return rows.map((r) => ({ id: String(r.id), entity: String(r.entity), name: String(r.name), status: String(r.status || "Active") }));
}

export function locationIdFor(entity: string, name: string): string {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return "loc-" + slug(normalizeEntityTag(entity)) + "-" + slug(name);
}

/** Add one location to a business. Idempotent by business and name. */
export async function createAccountingLocation(
  db: ActusDb,
  input: { entity: string; name: string }
): Promise<ReportLocation> {
  const entity = normalizeEntityTag(input.entity);
  const name = String(input.name || "").trim().slice(0, 80);
  if (!name) throw new Error("Name the location first.");
  if (name.includes("|") || name.includes("::")) {
    throw new Error("Location names cannot contain | or ::.");
  }
  if (!(await tableExists(db, "accounting_locations"))) {
    throw new Error("Locations are not migrated yet. Run the doctor, then try again.");
  }
  const id = locationIdFor(entity, name);
  await db
    .prepare(
      "INSERT INTO accounting_locations (id, entity, name, status, notes, created_at, updated_at) " +
        "VALUES (?, ?, ?, 'Active', '', ?, ?) ON CONFLICT (entity, name) DO NOTHING"
    )
    .run(id, entity, name, new Date().toISOString(), new Date().toISOString());
  const rows = await listAccountingLocations(db);
  return rows.find((r) => r.entity === entity && r.name === name) || { id, entity, name, status: "Active" };
}

/** Seed the Demo locations for one business. Returns the names
 *  added, so the Doctor preview can name them. Second run adds
 *  nothing. A missing table adds nothing and names nothing: the
 *  migration has to land first. */
export async function ensureDemoLocations(db: ActusDb, entity: string): Promise<string[]> {
  if (!(await tableExists(db, "accounting_locations"))) return [];
  const existing = new Set(
    (await listAccountingLocations(db))
      .filter((r) => normalizeEntityTag(r.entity) === normalizeEntityTag(entity))
      .map((r) => r.name)
  );
  const added: string[] = [];
  for (const name of DEMO_LOCATION_NAMES) {
    if (existing.has(name)) continue;
    await createAccountingLocation(db, { entity, name });
    added.push(name);
  }
  return added;
}

/** Location names the Doctor would add for the Demo business,
 *  without writing. Empty when the table is missing or seeded. */
export async function missingDemoLocations(db: ActusDb, entity: string): Promise<string[]> {
  if (!(await tableExists(db, "accounting_locations"))) return [];
  const existing = new Set(
    (await listAccountingLocations(db))
      .filter((r) => normalizeEntityTag(r.entity) === normalizeEntityTag(entity))
      .map((r) => r.name)
  );
  return DEMO_LOCATION_NAMES.filter((n) => !existing.has(n));
}

export function grantUserKey(value: string): string {
  return String(value || "").trim().toLowerCase();
}

/** Grants for one user, matched by name or email key. */
export async function listLocationGrants(db: ActusDb, userKeys: string[]): Promise<LocationGrant[]> {
  if (!(await tableExists(db, "location_access_grants"))) return [];
  const keys = [...new Set(userKeys.map(grantUserKey).filter(Boolean))];
  if (!keys.length) return [];
  const rows = (await db
    .prepare("SELECT entity, user_key, location_name FROM location_access_grants ORDER BY entity ASC, location_name ASC")
    .all()) as { entity: string; user_key: string; location_name: string }[];
  return rows
    .filter((r) => keys.includes(grantUserKey(String(r.user_key))))
    .map((r) => ({ entity: String(r.entity), locationName: String(r.location_name) }));
}

/** Replace one user's location grants in one business. An empty
 *  list removes the restriction for that business. */
export async function setLocationGrants(
  db: ActusDb,
  input: { entity: string; userKey: string; locationNames: string[] }
): Promise<LocationGrant[]> {
  const entity = normalizeEntityTag(input.entity);
  const userKey = grantUserKey(input.userKey);
  if (!userKey) throw new Error("Pick a user first.");
  if (!(await tableExists(db, "location_access_grants"))) {
    throw new Error("Location access is not migrated yet. Run the doctor, then try again.");
  }
  await db
    .prepare("DELETE FROM location_access_grants WHERE entity = ? AND user_key = ?")
    .run(entity, userKey);
  const names = [...new Set(input.locationNames.map((n) => String(n || "").trim()).filter(Boolean))].slice(0, 100);
  for (const name of names) {
    await db
      .prepare(
        "INSERT INTO location_access_grants (entity, user_key, location_name, created_at) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT (entity, user_key, location_name) DO NOTHING"
      )
      .run(entity, userKey, name, new Date().toISOString());
  }
  return listLocationGrants(db, [userKey]);
}

/** My saved card layout for one business, or the default layout. */
export async function getReportLayout(
  db: ActusDb,
  input: { entity: string; userKey: string }
): Promise<ReportLayout> {
  if (!input.userKey || !(await tableExists(db, "accounting_report_layouts"))) {
    return defaultReportLayout();
  }
  const row = (await db
    .prepare("SELECT layout_json FROM accounting_report_layouts WHERE entity = ? AND user_key = ?")
    .get(normalizeEntityTag(input.entity), input.userKey)) as { layout_json: string } | undefined;
  if (!row) return defaultReportLayout();
  try {
    return normalizeReportLayout(JSON.parse(row.layout_json || "{}"));
  } catch {
    return defaultReportLayout();
  }
}

/** Save my card layout for one business. The user key comes from
 *  the session in the route, never from the request body. */
export async function saveReportLayout(
  db: ActusDb,
  input: { entity: string; userKey: string; layout: unknown }
): Promise<ReportLayout> {
  if (!input.userKey) throw new Error("Sign in to save your report layout.");
  if (!(await tableExists(db, "accounting_report_layouts"))) {
    throw new Error("Report layouts are not migrated yet. Run the doctor, then try again.");
  }
  const layout = normalizeReportLayout(input.layout);
  await db
    .prepare(
      "INSERT INTO accounting_report_layouts (entity, user_key, layout_json, updated_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT (entity, user_key) DO UPDATE SET layout_json = EXCLUDED.layout_json, updated_at = EXCLUDED.updated_at"
    )
    .run(normalizeEntityTag(input.entity), input.userKey, JSON.stringify(layout), new Date().toISOString());
  return layout;
}
