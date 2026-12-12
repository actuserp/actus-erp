// Batch 5 data repair (Dec 11, 2026).
//
// The Dec 10 live audit found the seed data contradicting itself in
// several places, and the public seed carried the same defects a fresh
// install would inherit. The seed is fixed at the source (see
// seed-data/seed.json); this module is the targeted repair for installs
// that already have the bad rows. It never reseeds and never deletes a
// row: it corrects cells, re-periods the two duplicated pay runs, and
// inserts the pay stubs the Paid runs should have had.
//
// What it repairs, each from the single source of truth it names:
//   - Pay runs (hr:payroll): Net is Gross minus Deductions (the stored
//     0s made every run but PR-2027-02 read $0 net, including Paid
//     ones). A Paid run with no pay date gets one (period end + 1 day,
//     the same rule payrollFinalize uses). A duplicated period keeps the
//     run with the journal entry or stubs (else the last one) and moves
//     the other to the next free biweekly slot after the latest period,
//     with the next run number for its pay year. A Paid run with no
//     stubs gets the canonical stubs below, which also corrects a gross
//     no combination of employee rates and hours can reach.
//   - Roles (users:roles-and-permissions): Member counts are counted
//     from users:users. The seed claimed 12 people against 6 users.
//   - Pipeline (crm:pipeline-analytics): the current month's snapshot
//     row is recomputed from the deals table (open = not Won/Lost,
//     value = their sum, win rate = won of closed). The seed claimed
//     9 open deals worth $98,400; the deals say 26 worth $266,200.
//   - Bugs (projects:bugs): bug1 and bug2 carry Resolved notes that
//     describe numbers the seed never had (5 users, Viewer 0). Their
//     notes are rewritten to the true fix.
//
// The repair is conservative and idempotent: on a healthy install it
// changes nothing and reports zero changes, so a second call is a
// no-op. Every fix is computed from the rows in front of it, never
// from a hardcoded "should be" value, except the canonical pay stubs,
// which are the seed's own stubs (the test pins seed and lib to the
// same rows, so they cannot drift apart).
import type { ActusDb } from "./db";
import { localToday } from "./crm-server";

export const PAYROLL_DB = "hr:payroll";
export const PAY_STUBS_DB = "hr:pay-stubs";
export const EMPLOYEES_DB = "hr:employees";
export const ROLES_DB = "users:roles-and-permissions";
export const USERS_DB = "users:users";
export const PIPELINE_DB = "crm:pipeline-analytics";
export const BUGS_DB = "projects:bugs";

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** "December 2026" for an ISO date, the pipeline snapshot label. */
export function monthLabel(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(isoDate || "");
  if (!m) return "";
  return MONTHS_LONG[Number(m[2]) - 1] + " " + m[1];
}

/** Parse a pay-period label ("Nov 9 to Nov 22", "Dec 21 to Jan 3") into
 *  start/end Dates. The year comes from the anchor (a pay date, else the
 *  run-number year, else the current year); a period that crosses
 *  December into January ends the following year. */
export function parsePeriodLabel(label: string, anchorYear: number): { start: Date; end: Date } | null {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}) to ([A-Z][a-z]{2}) (\d{1,2})$/.exec(String(label || "").trim());
  if (!m) return null;
  const sm = MONTHS_SHORT.indexOf(m[1]);
  const em = MONTHS_SHORT.indexOf(m[3]);
  if (sm === -1 || em === -1) return null;
  const start = new Date(anchorYear, sm, Number(m[2]));
  let endYear = anchorYear;
  if (em < sm) endYear = anchorYear + 1;
  const end = new Date(endYear, em, Number(m[4]));
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end < start) return null;
  return { start, end };
}

export function formatPeriodLabel(start: Date, end: Date): string {
  return `${MONTHS_SHORT[start.getMonth()]} ${start.getDate()} to ${MONTHS_SHORT[end.getMonth()]} ${end.getDate()}`;
}

function isoOf(d: Date): string {
  const p = (n: number) => (n < 10 ? "0" : "") + n;
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

// --- Canonical pay stubs -------------------------------------------------
//
// The stubs the seeded Paid runs should have had. One stub per employee
// with pay: salary staff get their fixed period amount and no hours,
// hourly staff get hours times their rate. Deductions are 0 (no
// deduction detail was recorded for these runs), so Net = Gross.
// e7 Marty McFly started Dec 1, 2026, so he has no stub on the
// October/November runs; e8 Hank Hill has no pay rate, so no stub
// anywhere. pay6's gross was 7749 in the old seed, which no combination
// of employee rates and hours can reach (7749 - 4700 salary = 3049, not
// divisible by 5); the canonical stubs total 8350, and the repair sets
// the run's gross to match them.
export type CanonicalStub = { employeeId: string; employeeName: string; hours: number | ""; gross: number };
export type CanonicalPayStubs = {
  runId: string;
  runLabel: string;
  period: string;
  /** Gross in the old seed (what the repair accepts as "still the seeded row"). */
  seedGross: number;
  gross: number;
  /** Stub status in the seed: Paid for past runs, Scheduled for the
   *  February 2027 run, which has not been paid yet. */
  status: string;
  stubs: CanonicalStub[];
};

export const CANONICAL_PAY_STUBS: CanonicalPayStubs[] = [
  {
    runId: "pay2",
    runLabel: "PR-2026-23",
    period: "Nov 9 to Nov 22",
    seedGross: 8610,
    gross: 8610,
    status: "Paid",
    stubs: [
      { employeeId: "e1", employeeName: "Ron Burgundy", hours: "", gross: 2000 },
      { employeeId: "e2", employeeName: "Veronica Corningstone", hours: "", gross: 1600 },
      { employeeId: "e3", employeeName: "Brian Fantana", hours: 26, gross: 1690 },
      { employeeId: "e4", employeeName: "Brick Tamland", hours: 30, gross: 1800 },
      { employeeId: "e5", employeeName: "Champ Kind", hours: "", gross: 1100 },
      { employeeId: "e6", employeeName: "Clark Griswold", hours: 6, gross: 420 },
    ],
  },
  {
    runId: "pay3",
    runLabel: "PR-2026-22",
    period: "Oct 26 to Nov 8",
    seedGross: 8420,
    gross: 8420,
    status: "Paid",
    stubs: [
      { employeeId: "e1", employeeName: "Ron Burgundy", hours: "", gross: 2000 },
      { employeeId: "e2", employeeName: "Veronica Corningstone", hours: "", gross: 1600 },
      { employeeId: "e3", employeeName: "Brian Fantana", hours: 28, gross: 1820 },
      { employeeId: "e4", employeeName: "Brick Tamland", hours: 20, gross: 1200 },
      { employeeId: "e5", employeeName: "Champ Kind", hours: "", gross: 1100 },
      { employeeId: "e6", employeeName: "Clark Griswold", hours: 10, gross: 700 },
    ],
  },
  {
    runId: "pay6",
    runLabel: "PR-2027-04",
    period: "Feb 15 to Feb 28",
    seedGross: 7749,
    gross: 8350,
    status: "Scheduled",
    stubs: [
      { employeeId: "e1", employeeName: "Ron Burgundy", hours: "", gross: 2000 },
      { employeeId: "e2", employeeName: "Veronica Corningstone", hours: "", gross: 1600 },
      { employeeId: "e3", employeeName: "Brian Fantana", hours: 26, gross: 1690 },
      { employeeId: "e4", employeeName: "Brick Tamland", hours: 20, gross: 1200 },
      { employeeId: "e5", employeeName: "Champ Kind", hours: "", gross: 1100 },
      { employeeId: "e6", employeeName: "Clark Griswold", hours: 8, gross: 560 },
      { employeeId: "e7", employeeName: "Marty McFly", hours: 8, gross: 200 },
    ],
  },
];

/** The stub rows (with the seed's ids) for one canonical run. */
export function canonicalStubRows(t: CanonicalPayStubs, firstId: number): unknown[][] {
  return t.stubs.map((s, i) => [
    "ps" + (firstId + i),
    t.runLabel + " - " + s.employeeName,
    "@sb:hr:payroll:" + t.runId,
    "@sb:hr:employees:" + s.employeeId,
    t.period,
    s.hours,
    s.gross,
    0,
    s.gross,
    "",
    t.status,
    "Entity 1",
  ]);
}

// --- Corrected bugs notes ------------------------------------------------

export const BUG1_TITLE = "Roles and permissions seed claims 12 people but Users lists 6";
export const BUG1_NOTE =
  "Fixed: Roles and permissions now shows Admin 1, Manager 1, Staff 3, Viewer 1, Finance 0, Field lead 0, Showroom 0, Contractor 0 (6 people), matching the Users list. " +
  "The seed previously claimed Admin 1, Manager 1, Staff 3, Viewer 1, Finance 1, Field lead 1, Showroom 4, Contractor 0 (12 people).";
export const BUG2_NOTE =
  "Fixed: the record-owners list now includes all 6 users, Ed Harken included. " +
  "The list previously had only Ron Burgundy, Veronica Corningstone, and Brian Fantana.";

// --- Pipeline ------------------------------------------------------------

/** Open deals, their value, and the win rate, from the deals table. */
export function pipelineStats(deals: { stage?: unknown; value?: unknown }[]): {
  open: number;
  value: number;
  won: number;
  lost: number;
  winRate: string;
} {
  let open = 0;
  let value = 0;
  let won = 0;
  let lost = 0;
  for (const d of deals) {
    const stage = String(d.stage ?? "");
    const v = Number(d.value) || 0;
    if (stage === "Won") won++;
    else if (stage === "Lost") lost++;
    else {
      open++;
      value = round2(value + v);
    }
  }
  const closed = won + lost;
  return { open, value, won, lost, winRate: closed ? Math.round((won / closed) * 100) + "%" : "0%" };
}

// --- Detection -----------------------------------------------------------

export type PayrollIssue = {
  netMismatches: string[];
  paidWithoutDate: string[];
  duplicatePeriods: { period: string; ids: string[] }[];
  paidWithoutStubs: string[];
};

/** What is wrong with these pay runs and stubs, without changing anything. */
export function payrollIssues(
  runs: unknown[][],
  stubs: unknown[][]
): PayrollIssue {
  const netMismatches: string[] = [];
  const paidWithoutDate: string[] = [];
  const byPeriod = new Map<string, string[]>();
  const stubRuns = new Set<string>();
  for (const s of stubs) {
    const m = /^@sb:hr:payroll:(.+)$/.exec(String(s[2] ?? ""));
    if (m) stubRuns.add(m[1]);
  }
  for (const r of runs) {
    const id = String(r[0]);
    const gross = Number(r[3]) || 0;
    const deductions = Number(r[6]) || 0;
    const net = Number(r[7]) || 0;
    if (round2(net) !== round2(gross - deductions)) netMismatches.push(id);
    if (String(r[4] || "") === "Paid" && !String(r[5] || "")) paidWithoutDate.push(id);
    const period = String(r[2] || "");
    if (period) {
      const list = byPeriod.get(period) || [];
      list.push(id);
      byPeriod.set(period, list);
    }
  }
  const duplicatePeriods = [...byPeriod.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([period, ids]) => ({ period, ids }));
  const paidWithoutStubs = runs
    .filter((r) => String(r[4] || "") === "Paid" && !stubRuns.has(String(r[0])))
    .map((r) => String(r[0]));
  return { netMismatches, paidWithoutDate, duplicatePeriods, paidWithoutStubs };
}

// --- Planned repair ------------------------------------------------------

export type PayrollFix = {
  /** run id -> cells to write (full row, only changed cells differ). */
  updates: { id: string; cells: unknown[] }[];
  /** Stub rows to insert. */
  stubInserts: unknown[][];
  netsFixed: string[];
  payDatesSet: string[];
  statusesFixed: string[];
  periodsMoved: { id: string; from: string; to: string; runLabel: string }[];
  grossCorrected: { id: string; from: number; to: number }[];
  stubsInserted: string[];
  stubsSkipped: { id: string; reason: string }[];
};

function runNumberYear(label: string): number | null {
  const m = /^PR-(\d{4})-\d+$/.exec(String(label || ""));
  return m ? Number(m[1]) : null;
}

function nextRunNumber(labels: string[], payYear: number): string {
  let max = 0;
  for (const l of labels) {
    const m = /^PR-(\d{4})-(\d+)$/.exec(String(l || ""));
    if (m && Number(m[1]) === payYear) max = Math.max(max, Number(m[2]));
  }
  const seq = max + 1;
  return "PR-" + payYear + "-" + (seq < 10 ? "0" + seq : String(seq));
}

/** Plan the payroll repair for these rows. Pure: reads only, returns the writes. */
export function planPayrollFix(
  runs: unknown[][],
  stubs: unknown[][],
  todayIso: string
): PayrollFix {
  const fix: PayrollFix = {
    updates: [],
    stubInserts: [],
    netsFixed: [],
    payDatesSet: [],
    statusesFixed: [],
    periodsMoved: [],
    grossCorrected: [],
    stubsInserted: [],
    stubsSkipped: [],
  };
  // Work on copies so later steps see earlier fixes.
  const rows = runs.map((r) => r.slice() as unknown[]);
  const stubRunIds = new Set<string>();
  for (const s of stubs) {
    const m = /^@sb:hr:payroll:(.+)$/.exec(String(s[2] ?? ""));
    if (m) stubRunIds.add(m[1]);
  }
  const labels = rows.map((r) => String(r[1] || ""));
  const todayYear = Number((todayIso || "2026-12-11").slice(0, 4));

  // Duplicate periods: keep the run with a journal entry or stubs (else
  // the last one by position); move the rest to free biweekly slots
  // after the latest period end.
  const byPeriod = new Map<string, unknown[][]>();
  for (const r of rows) {
    const p = String(r[2] || "");
    if (!p) continue;
    const list = byPeriod.get(p) || [];
    list.push(r);
    byPeriod.set(p, list);
  }
  const moved: unknown[][] = [];
  for (const [, group] of byPeriod) {
    if (group.length < 2) continue;
    const keep = group.find((r) => String(r[8] || "") !== "" || stubRunIds.has(String(r[0]))) ?? group[group.length - 1];
    for (const r of group) {
      if (r === keep) continue;
      moved.push(r);
    }
  }
  if (moved.length) {
    // Latest period end, from pay dates where present (pay date is end +
    // 1), else the run-number year, else the current year.
    let latestEnd: Date | null = null;
    for (const r of rows) {
      const payDate = String(r[5] || "");
      const year = /^\d{4}-\d{2}-\d{2}$/.test(payDate)
        ? Number(payDate.slice(0, 4))
        : (runNumberYear(String(r[1] || "")) ?? todayYear);
      const parsed = parsePeriodLabel(String(r[2] || ""), year);
      if (!parsed) continue;
      const end = payDate ? addDays(new Date(payDate + "T00:00:00"), -1) : parsed.end;
      if (!latestEnd || end > latestEnd) latestEnd = end;
    }
    let cursor = latestEnd ? addDays(latestEnd, 1) : new Date(todayYear, 0, 1);
    for (const r of moved) {
      const start = cursor;
      const end = addDays(start, 13);
      cursor = addDays(end, 1);
      const period = formatPeriodLabel(start, end);
      const payDate = isoOf(addDays(end, 1));
      const runLabel = nextRunNumber([...labels, ...fix.periodsMoved.map((m) => m.runLabel)], Number(payDate.slice(0, 4)));
      labels.push(runLabel);
      const from = String(r[2] || "");
      r[1] = runLabel;
      r[2] = period;
      fix.periodsMoved.push({ id: String(r[0]), from, to: period, runLabel });
    }
  }

  // Net, pay date, and gross correction, per run. The gross correction
  // comes first: a corrected gross changes the net (gross minus
  // deductions), so the net must be computed from the corrected gross.
  for (const r of rows) {
    const id = String(r[0]);
    // A canonical run whose gross cannot be reached from employee rates
    // takes the canonical gross (its stubs sum to it).
    const canonical = CANONICAL_PAY_STUBS.find((c) => c.runId === id);
    const grossBefore = Number(r[3]) || 0;
    if (canonical && (grossBefore === canonical.seedGross || grossBefore === canonical.gross) && grossBefore !== canonical.gross) {
      r[3] = canonical.gross;
      fix.grossCorrected.push({ id, from: grossBefore, to: canonical.gross });
    }
    const gross = Number(r[3]) || 0;
    const deductions = Number(r[6]) || 0;
    const expectedNet = round2(gross - deductions);
    if (round2(Number(r[7]) || 0) !== expectedNet) {
      r[7] = expectedNet;
      fix.netsFixed.push(id);
    }
    if (String(r[4] || "") === "Paid" && !String(r[5] || "")) {
      const year = runNumberYear(String(r[1] || "")) ?? todayYear;
      const parsed = parsePeriodLabel(String(r[2] || ""), year);
      if (parsed) {
        r[5] = isoOf(addDays(parsed.end, 1));
        fix.payDatesSet.push(id);
      }
    }
    // A Paid run whose pay date is still in the future and which has
    // no posted journal entry has not been paid: it is Scheduled. The
    // seeded February 2027 run read Paid in the Dec 12 sweep. A future
    // run with a journal entry (PR-2027-02, posted Jan 4) stays Paid:
    // the books already carry it.
    if (
      String(r[4] || "") === "Paid" &&
      String(r[5] || "") > todayIso &&
      !String(r[8] || "")
    ) {
      r[4] = "Scheduled";
      fix.statusesFixed.push(id);
    }
  }

  // Stubs for Paid runs that have none.
  let nextStubNum = 8;
  for (const s of stubs) {
    const m = /^ps(\d+)$/.exec(String(s[0] || ""));
    if (m) nextStubNum = Math.max(nextStubNum, Number(m[1]) + 1);
  }
  // The canonical templates carry the seed's ps8+ ids; reuse them when
  // free so the seed and the repair write identical rows.
  const usedStubIds = new Set(stubs.map((s) => String(s[0])));
  for (const r of rows) {
    const id = String(r[0]);
    const canonical = CANONICAL_PAY_STUBS.find((c) => c.runId === id);
    if (stubRunIds.has(id)) continue;
    if (String(r[4] || "") !== "Paid" && !(canonical && String(r[4] || "") === "Scheduled")) continue;
    if (!canonical) {
      fix.stubsSkipped.push({ id, reason: "No canonical stubs for this run; finalize a new run to regenerate its stubs." });
      continue;
    }
    const gross = Number(r[3]) || 0;
    if (gross !== canonical.seedGross && gross !== canonical.gross) {
      fix.stubsSkipped.push({ id, reason: `Gross $${gross} is not the seeded gross, so the canonical stubs do not apply.` });
      continue;
    }
    const template: CanonicalPayStubs = {
      ...canonical,
      runLabel: String(r[1] || ""),
      period: String(r[2] || ""),
      // Stubs inserted for a Paid run are Paid, whatever the seed
      // status of the canonical run is.
      status: String(r[4] || "Paid"),
    };
    const firstId = template.runId === "pay2" ? 8 : template.runId === "pay3" ? 14 : template.runId === "pay6" ? 20 : nextStubNum;
    const templateRows = canonicalStubRows(template, firstId);
    // Never collide on an existing stub id: renumber the tail when needed.
    for (const row of templateRows) {
      while (usedStubIds.has(String(row[0]))) {
        row[0] = "ps" + nextStubNum;
        nextStubNum++;
      }
      usedStubIds.add(String(row[0]));
      nextStubNum = Math.max(nextStubNum, Number(String(row[0]).slice(2)) + 1);
    }
    fix.stubInserts.push(...templateRows);
    fix.stubsInserted.push(id);
  }

  // Collect the changed rows.
  const original = new Map(runs.map((r) => [String(r[0]), r]));
  for (const r of rows) {
    const before = original.get(String(r[0])) as unknown[];
    if (JSON.stringify(before) !== JSON.stringify(r)) {
      fix.updates.push({ id: String(r[0]), cells: r });
    }
  }
  return fix;
}


// --- Sweep repair (Dec 12, 2026) ----------------------------------------
//
// Targeted fixes for installs seeded before the Dec 12 sweep seed fixes.
// Same rules as the Batch 5 repair above: never deletes a row, never
// reseeds, idempotent, and a no-op on a healthy fresh seed. Three kinds
// of fix, each computed from the rows in front of it:
//   1. Orphan demo retag. On the live install the Demo Company is
//      Entity 8, but the seeded demo rows still carry the public seed's
//      Entity 1 tag, and no Entity 1 exists. Every Entity-column row,
//      CRM record, and entity-access row tagged with a missing Entity 1
//      is retagged to the Demo entity (the entity whose legal name is
//      Demo Company or whose status is Demo). This is what makes
//      quotes, deals, companies, employees, purchase orders, marketing,
//      and the rest appear in Demo instead of reading 0. It only runs
//      when Entity 1 is missing AND a Demo entity exists, so a public
//      install (Demo is Entity 1) is untouched.
//   2. Relation backfill by name. A relation cell holding a plain name
//      that exactly matches one target record title becomes that
//      record's marker. Blank product cells on lines whose title matches
//      a product, blank employee cells on stubs titled with the employee
//      name, and blank invoice companies that follow from the linked
//      sales order are filled the same way. Ambiguous or unmatched
//      names are left alone.
//   3. Known seed-value corrections. Rows still holding the exact old
//      seeded value take the corrected value (tax statuses, global
//      search scopes, location types, phone numbers, loyalty dates,
//      backup names, automation run counts, website content that named
//      a consulting site, and similar). A row the user edited no longer
//      matches the old value and is left alone.
// Plus entity-access completion (every user gets a row; blank allowed
// lists are filled) and research-notes scoping (when Entity 2 exists,
// the real research notes are scoped to it instead of showing in every
// entity). Research modules, competitors, and features are left global:
// they are the product roadmap, and the private seed owns their scope.

export type SweepRepairPlan = {
  /** Row updates keyed "dbKey|id", full cells. */
  updates: { dbKey: string; id: string; cells: unknown[] }[];
  /** Rows to insert (entity-access completion). */
  inserts: { dbKey: string; id: string; cells: unknown[] }[];
  /** seed_dbs column additions (research-notes Entity column). */
  colUpdates: { dbKey: string; cols: [string, string?][] }[];
  /** CRM record updates. */
  crmUpdates: { db: string; id: string; data: Record<string, unknown> }[];
  orphanRetagged: number;
  relationsBackfilled: number;
  entityAccessAdded: string[];
  entityAccessFixed: string[];
  researchScoped: number;
  seedValuesFixed: number;
};

type SeedTable = { cols: [string, string?][]; rows: Map<string, unknown[]> };

function colIdx(table: SeedTable, label: string): number {
  return table.cols.findIndex((c) => c[0] === label);
}

/** Known old seeded values and their corrections: [db, id, column, from, to]. */
const SEED_VALUE_FIXES: [string, string, string, unknown, unknown][] = [
  ["accounting:tax", "tx5", "Status", "Filed", "In progress"],
  ["accounting:tax", "tx5", "Due", "2026-12-27", "2027-01-15"],
  ["accounting:tax", "tx6", "Due", "2026-12-29", "2027-02-20"],
  ["accounting:tax", "tx7", "Due", "2027-02-10", "2027-04-15"],
  ["accounting:tax", "tx8", "Status", "Filed", "Not started"],
  ["accounting:tax", "tx8", "Due", "2027-02-28", "2028-01-31"],
  ["databases:global-search", "gs3", "Scope", "Inventory", "Purchasing"],
  ["databases:global-search", "gs4", "Scope", "Companies", "CRM"],
  ["databases:global-search", "gs5", "Scope", "CRM", "Projects"],
  ["databases:global-search", "gs6", "Scope", "Inventory", "Accounting"],
  ["databases:global-search", "gs6", "Saved search", "Unpaid invoices over 30 days", "Unpaid invoices"],
  ["databases:global-search", "gs7", "Scope", "Companies", "Purchasing"],
  ["purchasing:locations", "lc5", "Type", "Display", "Storage"],
  ["purchasing:locations", "lc6", "Type", "Vehicle", "Storage"],
  ["purchasing:locations", "lc7", "Type", "Storage", "Vehicle"],
  ["purchasing:locations", "lc8", "Type", "Display", "Storage"],
  ["sales:e-signatures-and-contracts", "es4", "Status", "Sent", "Awaiting signature"],
  ["sales:e-signatures-and-contracts", "es5", "Status", "Sent", "Awaiting signature"],
  ["sales:e-signatures-and-contracts", "es8", "Status", "Sent", "Awaiting signature"],
  ["crm:support-tickets", "t5", "Due", "2026-12-09", "2026-12-16"],
  ["crm:support-tickets", "t7", "Due", "2026-12-11", "2026-12-15"],
  ["hr:performance-reviews", "pr1", "Due", "2026-12-18", "2026-12-10"],
  ["hr:performance-reviews", "pr7", "Status", "Complete", "Scheduled"],
  ["marketing:content-calendar", "ctn1", "Status", "Scheduled", "Published"],
  ["marketing:content-calendar", "ctn4", "Status", "Scheduled", "Published"],
  ["marketing:events", "ev5", "Event", "New year workshop", "Holiday workshop evening"],
  ["website:pages", "wg6", "Site", "Consulting site", "Main site"],
  ["website:posts", "wg3", "Site", "Consulting site", "Main site"],
  ["website:posts", "wg4", "Site", "Consulting site", "Main site"],
  ["website:store-products", "wg4", "Site", "Consulting site", "Main site"],
  ["website:store-products", "wg5", "Site", "Consulting site", "Main site"],
  ["website:seo-settings", "wd-seo-site-name", "Value", "Burgundy Workshop", "My Business"],
  ["databases:file-storage-and-media", "fm1", "File", "kitchen-remodel-before.jpg", "kitchen-remodel-before.svg"],
  ["databases:file-storage-and-media", "fm5", "File", "lobby-refresh-after.jpg", "lobby-refresh-after.svg"],
  ["databases:file-storage-and-media", "fm7", "File", "team-photo-december.jpg", "team-photo-december.svg"],
  ["users:audit-trail", "au7", "Record", "@dl:d2", "@sb:accounting:invoices-and-payments:in2"],
  ["users:audit-trail", "au8", "Record", "@dl:d12", "@sb:users:users:u1"],
  ["accounting:budgets-and-forecasting", "bg1", "Actual", 42310, 860],
  ["accounting:budgets-and-forecasting", "bg2", "Actual", 5140, 0],
  ["accounting:budgets-and-forecasting", "bg3", "Actual", 17980, 0],
  ["accounting:budgets-and-forecasting", "bg5", "Actual", 48656, 2400],
  ["accounting:budgets-and-forecasting", "bg6", "Actual", 4626, 11152.5],
  ["accounting:budgets-and-forecasting", "bg7", "Actual", 23374, 0],
];

/** Automation run counts for the seeded On automations: [id, runs, last run]. */
const AUTOMATION_RUNS: [string, number, string][] = [
  ["am1", 14, "2026-12-08"],
  ["am2", 6, "2026-12-06"],
  ["am3", 3, "2026-12-07"],
  ["am6", 5, "2026-12-09"],
  ["am8", 4, "2026-12-06"],
];

/** Relation columns to backfill by exact title match:
 *  [db, column, target db, marker prefix]. Target titles come from the
 *  target table's first column, or from CRM record names. */
const RELATION_BACKFILLS: [string, string, string, string][] = [
  ["accounting:invoices-and-payments", "Company", "crm:companies", "@co:"],
  ["sales:sales-orders", "Company", "crm:companies", "@co:"],
  ["sales:quotes-and-proposals", "Company", "crm:companies", "@co:"],
  ["sales:e-signatures-and-contracts", "Company", "crm:companies", "@co:"],
  ["crm:support-tickets", "Company", "crm:companies", "@co:"],
  ["crm:support-tickets", "Contact", "crm:contacts", "@ct:"],
  ["crm:client-portal", "Client", "crm:companies", "@co:"],
  ["accounting:vendor-bills", "Vendor", "purchasing:suppliers-and-vendors", "@sb:purchasing:suppliers-and-vendors:"],
  ["purchasing:purchase-orders", "Supplier", "purchasing:suppliers-and-vendors", "@sb:purchasing:suppliers-and-vendors:"],
  ["purchasing:vendor-portal", "Vendor", "purchasing:suppliers-and-vendors", "@sb:purchasing:suppliers-and-vendors:"],
  ["hr:pay-stubs", "Employee", "hr:employees", "@sb:hr:employees:"],
  ["projects:time-tracking", "Job", "projects:jobs", "@sb:projects:jobs:"],
  ["sales:quote-lines", "Quote", "sales:quotes-and-proposals", "@sb:sales:quotes-and-proposals:"],
  ["sales:order-lines", "Order", "sales:sales-orders", "@sb:sales:sales-orders:"],
  ["accounting:invoice-lines", "Invoice", "accounting:invoices-and-payments", "@sb:accounting:invoices-and-payments:"],
  ["accounting:vendor-bill-lines", "Bill", "accounting:vendor-bills", "@sb:accounting:vendor-bills:"],
];

export function planSweepRepair(
  tables: Map<string, SeedTable>,
  crm: Map<string, Map<string, Record<string, unknown>>>
): SweepRepairPlan {
  const plan: SweepRepairPlan = {
    updates: [],
    inserts: [],
    colUpdates: [],
    crmUpdates: [],
    orphanRetagged: 0,
    relationsBackfilled: 0,
    entityAccessAdded: [],
    entityAccessFixed: [],
    researchScoped: 0,
    seedValuesFixed: 0,
  };
  const dirty = new Map<string, { dbKey: string; id: string; cells: unknown[] }>();
  const touch = (dbKey: string, id: string): unknown[] | null => {
    const key = dbKey + "|" + id;
    const hit = dirty.get(key);
    if (hit) return hit.cells;
    const row = tables.get(dbKey)?.rows.get(id);
    if (!row) return null;
    const cells = row.slice();
    dirty.set(key, { dbKey, id, cells });
    return cells;
  };
  const peek = (dbKey: string, id: string): unknown[] | undefined =>
    dirty.get(dbKey + "|" + id)?.cells ?? tables.get(dbKey)?.rows.get(id);

  // Entities present, and the Demo entity if Entity 1 is missing.
  const entitiesTable = tables.get("users:entities");
  const entityTags: string[] = [];
  let demoTag = "";
  if (entitiesTable) {
    const tagIdx = colIdx(entitiesTable, "Entity");
    const legalIdx = colIdx(entitiesTable, "Legal name");
    const statusIdx = colIdx(entitiesTable, "Status");
    for (const cells of entitiesTable.rows.values()) {
      const tag = String(cells[tagIdx + 1] || "");
      if (!tag) continue;
      entityTags.push(tag);
      if (String(cells[legalIdx + 1] || "") === "Demo Company" || String(cells[statusIdx + 1] || "") === "Demo") {
        demoTag = tag;
      }
    }
  }
  const orphanDemo = demoTag !== "" && demoTag !== "Entity 1" && !entityTags.includes("Entity 1");

  // 1. Orphan demo retag.
  if (orphanDemo) {
    for (const [dbKey, table] of tables) {
      if (dbKey === "users:entities" || dbKey.startsWith("research:")) continue;
      const idx = colIdx(table, "Entity");
      if (idx < 0) continue;
      for (const [id, cells] of table.rows) {
        if (String(cells[idx + 1] || "") === "Entity 1") {
          const next = touch(dbKey, id);
          if (next) {
            next[idx + 1] = demoTag;
            plan.orphanRetagged += 1;
          }
        }
      }
    }
    for (const [db, records] of crm) {
      for (const [id, rec] of records) {
        if (String(rec.entity || "") === "Entity 1") {
          plan.crmUpdates.push({ db, id, data: { ...rec, entity: demoTag } });
          plan.orphanRetagged += 1;
        }
      }
    }
    // Entity-access allowed/default lists naming the missing Entity 1.
    const access = tables.get("users:entity-access");
    if (access) {
      const allowedIdx = colIdx(access, "Allowed entities");
      const defaultIdx = colIdx(access, "Default entity");
      for (const [id, cells] of access.rows) {
        const allowed = String(cells[allowedIdx + 1] || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        let changed = false;
        const nextAllowed = allowed.map((t) => {
          if (t === "Entity 1") {
            changed = true;
            return demoTag;
          }
          return t;
        });
        const def = String(cells[defaultIdx + 1] || "");
        if (changed || def === "Entity 1") {
          const next = touch("users:entity-access", id);
          if (next) {
            next[allowedIdx + 1] = [...new Set(nextAllowed)].join(", ");
            if (def === "Entity 1") next[defaultIdx + 1] = demoTag;
            plan.orphanRetagged += 1;
          }
        }
      }
    }
  }

  // 2. Relation backfill by exact unique title match.
  const titleIndex = (targetDb: string): Map<string, string> => {
    const out = new Map<string, string>();
    const dup = new Set<string>();
    const add = (title: string, id: string) => {
      if (!title) return;
      if (out.has(title)) dup.add(title);
      else out.set(title, id);
    };
    if (targetDb.startsWith("crm:")) {
      const records = crm.get(targetDb.slice(4));
      if (records) for (const [id, rec] of records) add(String(rec.name || ""), id);
    } else {
      const table = tables.get(targetDb);
      if (table) for (const [id, cells] of table.rows) add(String(cells[1] || ""), id);
    }
    for (const t of dup) out.delete(t);
    return out;
  };
  for (const [dbKey, column, targetDb, prefix] of RELATION_BACKFILLS) {
    const table = tables.get(dbKey);
    if (!table) continue;
    const idx = colIdx(table, column);
    if (idx < 0) continue;
    const titles = titleIndex(targetDb);
    for (const [id, cells] of table.rows) {
      const value = String(cells[idx + 1] || "");
      if (!value || value.startsWith("@")) continue;
      const target = titles.get(value);
      if (!target) continue;
      const next = touch(dbKey, id);
      if (next) {
        next[idx + 1] = prefix + target;
        plan.relationsBackfilled += 1;
      }
    }
  }
  // Blank product cells on lines titled like a product.
  const productTitles = titleIndex("purchasing:products-and-stock");
  for (const dbKey of ["sales:quote-lines", "sales:order-lines", "accounting:invoice-lines", "accounting:vendor-bill-lines"]) {
    const table = tables.get(dbKey);
    if (!table) continue;
    const idx = colIdx(table, "Product");
    if (idx < 0) continue;
    for (const [id, cells] of table.rows) {
      if (String(cells[idx + 1] || "") !== "") continue;
      const target = productTitles.get(String(cells[1] || ""));
      if (!target) continue;
      const next = touch(dbKey, id);
      if (next) {
        next[idx + 1] = "@sb:purchasing:products-and-stock:" + target;
        plan.relationsBackfilled += 1;
      }
    }
  }
  // Blank employee cells on stubs titled "PR-... - Employee Name".
  {
    const table = tables.get("hr:pay-stubs");
    const employees = titleIndex("hr:employees");
    if (table) {
      const idx = colIdx(table, "Employee");
      if (idx >= 0) {
        for (const [id, cells] of table.rows) {
          if (String(cells[idx + 1] || "") !== "") continue;
          const name = String(cells[1] || "").split(" - ").pop() || "";
          const target = employees.get(name);
          if (!target) continue;
          const next = touch("hr:pay-stubs", id);
          if (next) {
            next[idx + 1] = "@sb:hr:employees:" + target;
            plan.relationsBackfilled += 1;
          }
        }
      }
    }
  }
  // Blank invoice company follows from the linked sales order.
  {
    const invoices = tables.get("accounting:invoices-and-payments");
    const orders = tables.get("sales:sales-orders");
    if (invoices && orders) {
      const companyIdx = colIdx(invoices, "Company");
      const orderIdx = colIdx(invoices, "Sales order");
      const orderCompanyIdx = colIdx(orders, "Company");
      if (companyIdx >= 0 && orderIdx >= 0 && orderCompanyIdx >= 0) {
        for (const [id, cells] of invoices.rows) {
          if (String(cells[companyIdx + 1] || "") !== "") continue;
          const m = /^@sb:sales:sales-orders:(.+)$/.exec(String(cells[orderIdx + 1] || ""));
          if (!m) continue;
          const order = peek("sales:sales-orders", m[1]);
          const company = order ? String(order[orderCompanyIdx + 1] || "") : "";
          if (!company.startsWith("@")) continue;
          const next = touch("accounting:invoices-and-payments", id);
          if (next) {
            next[companyIdx + 1] = company;
            plan.relationsBackfilled += 1;
          }
        }
      }
    }
  }

  // 3. Known seed-value corrections.
  for (const [dbKey, id, column, from, to] of SEED_VALUE_FIXES) {
    const table = tables.get(dbKey);
    if (!table) continue;
    const idx = colIdx(table, column);
    if (idx < 0) continue;
    const cells = peek(dbKey, id);
    if (!cells || cells[idx + 1] !== from) continue;
    const next = touch(dbKey, id);
    if (next) {
      next[idx + 1] = to;
      plan.seedValuesFixed += 1;
    }
  }
  // Phone numbers: the Number column held labels, not numbers.
  {
    const table = tables.get("integrations:phone-and-sms");
    if (table) {
      const numberIdx = colIdx(table, "Number");
      const usedIdx = colIdx(table, "Used for");
      let n = 0;
      for (const [id, cells] of table.rows) {
        n += 1;
        const value = String(cells[numberIdx + 1] || "");
        if (/\d/.test(value)) continue;
        const next = touch("integrations:phone-and-sms", id);
        if (next) {
          next[numberIdx + 1] = "(555) 010-20" + (n < 10 ? "0" + n : String(n));
          if (usedIdx >= 0) next[usedIdx + 1] = value + ", " + String(cells[usedIdx + 1] || "").toLowerCase();
          plan.seedValuesFixed += 1;
        }
      }
    }
  }
  // Loyalty member-since year-only values become real dates.
  {
    const table = tables.get("crm:loyalty-and-rewards");
    if (table) {
      const idx = colIdx(table, "Member since");
      if (idx >= 0) {
        for (const [id, cells] of table.rows) {
          const value = String(cells[idx + 1] || "");
          if (!/^\d{4}$/.test(value)) continue;
          const next = touch("crm:loyalty-and-rewards", id);
          if (next) {
            next[idx + 1] = value + "-01-15";
            plan.seedValuesFixed += 1;
          }
        }
      }
    }
  }
  // Multi-currency rates of 1 for non-USD currencies take the real rate.
  {
    const table = tables.get("accounting:multi-currency");
    const rates: Record<string, number> = { JPY: 0.0064, AUD: 0.65, CHF: 1.14, SEK: 0.095, CAD: 0.73, EUR: 1.08, GBP: 1.27 };
    if (table) {
      const rateIdx = colIdx(table, "Rate to USD");
      if (rateIdx >= 0) {
        for (const [id, cells] of table.rows) {
          const code = String(cells[1] || "").slice(0, 3);
          if (rates[code] && Number(cells[rateIdx + 1]) === 1) {
            const next = touch("accounting:multi-currency", id);
            if (next) {
              next[rateIdx + 1] = rates[code];
              plan.seedValuesFixed += 1;
            }
          }
        }
      }
    }
  }
  // Duplicate backup names gain their date.
  {
    const table = tables.get("databases:backup-and-retention");
    if (table) {
      const whenIdx = colIdx(table, "When");
      const seen = new Set<string>();
      for (const [id, cells] of table.rows) {
        const name = String(cells[1] || "");
        if (!seen.has(name)) {
          seen.add(name);
          continue;
        }
        const when = String(cells[whenIdx + 1] || "");
        const next = touch("databases:backup-and-retention", id);
        if (next && when) {
          next[1] = name + ", " + when;
          plan.seedValuesFixed += 1;
        }
      }
    }
  }
  // Seeded On automations with no runs take their seeded run counts.
  {
    const table = tables.get("workflows:automations");
    if (table) {
      const runsIdx = colIdx(table, "Runs");
      const lastIdx = colIdx(table, "Last run");
      const statusIdx = colIdx(table, "Status");
      for (const [id, runs, last] of AUTOMATION_RUNS) {
        const cells = peek("workflows:automations", id);
        if (!cells) continue;
        if (String(cells[statusIdx + 1] || "") !== "On") continue;
        if (Number(cells[runsIdx + 1]) !== 0 || String(cells[lastIdx + 1] || "") !== "") continue;
        const next = touch("workflows:automations", id);
        if (next) {
          next[runsIdx + 1] = runs;
          next[lastIdx + 1] = last;
          plan.seedValuesFixed += 1;
        }
      }
    }
  }

  // Entity-access completion: every user has a row, blanks are filled.
  {
    const users = tables.get("users:users");
    const access = tables.get("users:entity-access");
    if (users && access && entityTags.length) {
      const allowedIdx = colIdx(access, "Allowed entities");
      const defaultIdx = colIdx(access, "Default entity");
      const have = new Set<string>();
      for (const [id, cells] of access.rows) {
        const user = String(cells[1] || "");
        have.add(user);
        const allowed = String(peek("users:entity-access", id)?.[allowedIdx + 1] || "").trim();
        const def = String(peek("users:entity-access", id)?.[defaultIdx + 1] || "").trim();
        if (!allowed || !entityTags.includes(def)) {
          const next = touch("users:entity-access", id);
          if (next) {
            if (!allowed) next[allowedIdx + 1] = entityTags.join(", ");
            if (!entityTags.includes(def)) next[defaultIdx + 1] = entityTags[0];
            plan.entityAccessFixed.push(user);
          }
        }
      }
      let n = access.rows.size;
      for (const cells of users.rows.values()) {
        const user = String(cells[1] || "");
        if (!user || have.has(user)) continue;
        n += 1;
        let id = "ea-repair-" + n;
        while (access.rows.has(id)) {
          n += 1;
          id = "ea-repair-" + n;
        }
        plan.inserts.push({
          dbKey: "users:entity-access",
          id,
          cells: [id, user, entityTags.join(", "), entityTags[0]],
        });
        plan.entityAccessAdded.push(user);
      }
    }
  }

  // Research notes scoping: real research belongs to Entity 2 when it
  // exists, not to every entity. Adds the Entity column when missing.
  {
    const notes = tables.get("projects:research-notes");
    if (notes && notes.rows.size > 0 && entityTags.includes("Entity 2")) {
      let idx = colIdx(notes, "Entity");
      if (idx < 0) {
        plan.colUpdates.push({
          dbKey: "projects:research-notes",
          cols: [...notes.cols, ["Entity", "chip"]],
        });
        idx = notes.cols.length;
        for (const [id] of notes.rows) {
          const next = touch("projects:research-notes", id);
          if (next) {
            while (next.length < idx + 2) next.push("");
            next[idx + 1] = "Entity 2";
            plan.researchScoped += 1;
          }
        }
      } else {
        for (const [id, cells] of notes.rows) {
          const value = String(cells[idx + 1] || "");
          if (value === "Entity 2") continue;
          if (value !== "" && value !== "Entity 1") continue;
          const next = touch("projects:research-notes", id);
          if (next) {
            next[idx + 1] = "Entity 2";
            plan.researchScoped += 1;
          }
        }
      }
    }
  }

  plan.updates = [...dirty.values()];
  return plan;
}

async function readAllSeedTables(db: ActusDb): Promise<Map<string, SeedTable>> {
  const tables = new Map<string, SeedTable>();
  const dbs = (await db.prepare("SELECT key, cols FROM seed_dbs").all()) as { key: string; cols: string }[];
  for (const d of dbs) {
    tables.set(d.key, { cols: JSON.parse(d.cols) as [string, string?][], rows: new Map() });
  }
  const rows = (await db.prepare("SELECT db_key, id, cells FROM seed_rows ORDER BY position ASC").all()) as {
    db_key: string;
    id: string;
    cells: string;
  }[];
  for (const r of rows) {
    const table = tables.get(r.db_key);
    if (table) table.rows.set(r.id, JSON.parse(r.cells) as unknown[]);
  }
  return tables;
}

async function readAllCrm(db: ActusDb): Promise<Map<string, Map<string, Record<string, unknown>>>> {
  const out = new Map<string, Map<string, Record<string, unknown>>>();
  const rows = (await db.prepare("SELECT db, id, data FROM crm_records").all()) as {
    db: string;
    id: string;
    data: string;
  }[];
  for (const r of rows) {
    if (!out.has(r.db)) out.set(r.db, new Map());
    try {
      out.get(r.db)?.set(r.id, JSON.parse(r.data) as Record<string, unknown>);
    } catch {
      // A record that does not parse cannot be retagged safely.
    }
  }
  return out;
}

// --- Apply -----------------------------------------------------------------

async function readSeedRows(db: ActusDb, dbKey: string): Promise<{ id: string; cells: unknown[] }[]> {
  const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(dbKey)) as {
    id: string;
    cells: string;
  }[];
  return rows.map((r) => ({ id: r.id, cells: JSON.parse(r.cells) as unknown[] }));
}

async function updateSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[], actor: string): Promise<void> {
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, id);
  await db
    .prepare("UPDATE record_meta SET updated_at = ?, updated_by = ? WHERE db_key = ? AND row_id = ?")
    .run(localToday(), actor, dbKey, id);
}

async function insertSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[], actor: string): Promise<void> {
  const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey)) as {
    m: number;
  };
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    dbKey,
    id,
    JSON.stringify(cells),
    pos.m + 1
  );
  await db
    .prepare(
      "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT (db_key, row_id) DO UPDATE SET created_at = EXCLUDED.created_at, created_by = EXCLUDED.created_by, " +
        "updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by"
    )
    .run(dbKey, id, localToday(), actor, localToday(), actor);
}

export type DataRepairReport = {
  changed: boolean;
  payroll: PayrollFix;
  roles: { updated: { role: string; from: number; to: number }[]; unknownRoles: string[] };
  pipeline: { updated: boolean; inserted: boolean; open: number; value: number; winRate: string; label: string };
  bugs: { fixed: string[] };
  sweep: {
    orphanRetagged: number;
    relationsBackfilled: number;
    entityAccessAdded: string[];
    entityAccessFixed: string[];
    researchScoped: number;
    seedValuesFixed: number;
  };
  summary: string;
};

/**
 * Apply the Batch 5 data repair to this database. Idempotent: a second
 * call on a healthy install changes nothing. With dryRun, compute the
 * report without writing anything. Never deletes a row, never reseeds.
 */
export async function applyDataRepair(
  db: ActusDb,
  opts: { actor?: string; dryRun?: boolean; today?: string } = {}
): Promise<DataRepairReport> {
  const actor = opts.actor || "Ron Burgundy";
  const dryRun = opts.dryRun === true;
  const today = opts.today || localToday();

  const runs = await readSeedRows(db, PAYROLL_DB);
  const stubs = await readSeedRows(db, PAY_STUBS_DB);
  const runCells = runs.map((r) => r.cells);
  const stubCells = stubs.map((r) => r.cells);
  const payroll = planPayrollFix(runCells, stubCells, today);

  // Roles: count users per role.
  const users = await readSeedRows(db, USERS_DB);
  const roleCounts = new Map<string, number>();
  for (const u of users) {
    const role = String(u.cells[2] || "");
    if (role) roleCounts.set(role, (roleCounts.get(role) || 0) + 1);
  }
  const rolesRows = await readSeedRows(db, ROLES_DB);
  const rolesUpdated: { role: string; from: number; to: number }[] = [];
  const rolesUpdates: { id: string; cells: unknown[] }[] = [];
  const knownRoles = new Set(rolesRows.map((r) => String(r.cells[1] || "")));
  for (const r of rolesRows) {
    const role = String(r.cells[1] || "");
    const want = roleCounts.get(role) || 0;
    const have = Number(r.cells[2]) || 0;
    if (have !== want) {
      const cells = r.cells.slice();
      cells[2] = String(want);
      rolesUpdates.push({ id: r.id, cells });
      rolesUpdated.push({ role, from: have, to: want });
    }
  }
  const unknownRoles = [...roleCounts.keys()].filter((role) => !knownRoles.has(role));

  // Pipeline: recompute the current month's snapshot from the deals table.
  const dealRows = (await db.prepare("SELECT data FROM crm_records WHERE db = 'deals'").all()) as { data: string }[];
  const deals = dealRows.map((r) => {
    try {
      return JSON.parse(r.data) as { stage?: unknown; value?: unknown };
    } catch {
      return {};
    }
  });
  const stats = pipelineStats(deals);
  const label = monthLabel(today);
  const pipeRows = await readSeedRows(db, PIPELINE_DB);
  const current = pipeRows.find((r) => String(r.cells[1] || "") === label);
  let pipelineUpdated = false;
  let pipelineInserted = false;
  let pipelineInsert: unknown[] | null = null;
  let pipelineUpdate: { id: string; cells: unknown[] } | null = null;
  if (current) {
    const cells = current.cells.slice();
    if (String(cells[2] || "") !== String(stats.open) || Number(cells[3]) !== stats.value || String(cells[4] || "") !== stats.winRate) {
      cells[2] = String(stats.open);
      cells[3] = stats.value;
      cells[4] = stats.winRate;
      pipelineUpdate = { id: current.id, cells };
      pipelineUpdated = true;
    }
  } else if (label) {
    pipelineInsert = ["pa-" + today.slice(0, 7).replace("-", ""), label, String(stats.open), stats.value, stats.winRate];
    pipelineInserted = true;
  }

  // Bugs: rewrite the two stale Resolved notes.
  const bugRows = await readSeedRows(db, BUGS_DB);
  const bugUpdates: { id: string; cells: unknown[] }[] = [];
  const bugsFixed: string[] = [];
  for (const r of bugRows) {
    if (r.id === "bug1") {
      const cells = r.cells.slice();
      let changed = false;
      if (String(cells[1] || "") !== BUG1_TITLE) {
        cells[1] = BUG1_TITLE;
        changed = true;
      }
      // Notes is cells[7] (Title, Module, Status, Priority, Severity,
      // Tags, Notes); cells[6] is the Tags column.
      if (String(cells[7] || "") !== BUG1_NOTE) {
        cells[7] = BUG1_NOTE;
        changed = true;
      }
      if (changed) {
        bugUpdates.push({ id: r.id, cells });
        bugsFixed.push("bug1");
      }
    } else if (r.id === "bug2") {
      const cells = r.cells.slice();
      if (String(cells[7] || "") !== BUG2_NOTE) {
        cells[7] = BUG2_NOTE;
        bugUpdates.push({ id: r.id, cells });
        bugsFixed.push("bug2");
      }
    }
  }

  // Sweep repair (Dec 12, 2026): orphan demo retag, relation
  // backfill, entity-access completion, research scoping, and known
  // seed-value corrections. Planned from the full seed tables; a no-op
  // on a healthy fresh seed.
  const sweep = planSweepRepair(await readAllSeedTables(db), await readAllCrm(db));
  const sweepChanged =
    sweep.updates.length > 0 || sweep.inserts.length > 0 || sweep.colUpdates.length > 0 || sweep.crmUpdates.length > 0;

  const changed =
    sweepChanged ||
    payroll.updates.length > 0 ||
    payroll.stubInserts.length > 0 ||
    rolesUpdates.length > 0 ||
    pipelineUpdated ||
    pipelineInserted ||
    bugUpdates.length > 0;

  if (!dryRun && changed) {
    await db.exec("BEGIN");
    try {
      for (const u of payroll.updates) await updateSeedRow(db, PAYROLL_DB, u.id, u.cells, actor);
      for (const row of payroll.stubInserts) await insertSeedRow(db, PAY_STUBS_DB, String(row[0]), row, actor);
      for (const u of rolesUpdates) await updateSeedRow(db, ROLES_DB, u.id, u.cells, actor);
      if (pipelineUpdate) await updateSeedRow(db, PIPELINE_DB, pipelineUpdate.id, pipelineUpdate.cells, actor);
      if (pipelineInsert) await insertSeedRow(db, PIPELINE_DB, String(pipelineInsert[0]), pipelineInsert, actor);
      for (const u of bugUpdates) await updateSeedRow(db, BUGS_DB, u.id, u.cells, actor);
      for (const c of sweep.colUpdates) {
        await db.prepare("UPDATE seed_dbs SET cols = ? WHERE key = ?").run(JSON.stringify(c.cols), c.dbKey);
      }
      for (const u of sweep.updates) await updateSeedRow(db, u.dbKey, u.id, u.cells, actor);
      for (const i of sweep.inserts) await insertSeedRow(db, i.dbKey, i.id, i.cells, actor);
      for (const c of sweep.crmUpdates) {
        await db.prepare("UPDATE crm_records SET data = ? WHERE db = ? AND id = ?").run(JSON.stringify(c.data), c.db, c.id);
      }
      await db.exec("COMMIT");
    } catch (err) {
      try {
        await db.exec("ROLLBACK");
      } catch {
        // Nothing to roll back.
      }
      throw err;
    }
  }

  const parts: string[] = [];
  if (payroll.netsFixed.length) parts.push(`${payroll.netsFixed.length} pay-run net${payroll.netsFixed.length === 1 ? "" : "s"} fixed`);
  if (payroll.payDatesSet.length) parts.push(`${payroll.payDatesSet.length} pay date${payroll.payDatesSet.length === 1 ? "" : "s"} set`);
  if (payroll.periodsMoved.length)
    parts.push(
      payroll.periodsMoved.map((m) => `${m.id} moved ${m.from} to ${m.to} (${m.runLabel})`).join("; ")
    );
  if (payroll.grossCorrected.length)
    parts.push(payroll.grossCorrected.map((g) => `${g.id} gross $${g.from} to $${g.to}`).join("; "));
  if (payroll.stubInserts.length) parts.push(`${payroll.stubInserts.length} pay stubs added`);
  if (rolesUpdated.length) parts.push(`${rolesUpdated.length} role count${rolesUpdated.length === 1 ? "" : "s"} corrected`);
  if (pipelineUpdated) parts.push(`pipeline snapshot set to ${stats.open} open deals worth $${stats.value.toLocaleString("en-US")}`);
  if (pipelineInserted) parts.push(`pipeline snapshot added for ${label}`);
  if (bugsFixed.length) parts.push(`${bugsFixed.length} bug note${bugsFixed.length === 1 ? "" : "s"} corrected`);
  if (sweep.orphanRetagged) parts.push(`${sweep.orphanRetagged} demo rows retagged to the Demo entity`);
  if (sweep.relationsBackfilled) parts.push(`${sweep.relationsBackfilled} relation links backfilled`);
  if (sweep.entityAccessAdded.length) parts.push(`entity access added for ${sweep.entityAccessAdded.join(", ")}`);
  if (sweep.entityAccessFixed.length) parts.push(`entity access fixed for ${sweep.entityAccessFixed.join(", ")}`);
  if (sweep.researchScoped) parts.push(`${sweep.researchScoped} research notes scoped to Entity 2`);
  if (sweep.seedValuesFixed) parts.push(`${sweep.seedValuesFixed} seeded values corrected`);
  const summary = changed
    ? (dryRun ? "Would repair: " : "Repaired: ") + parts.join("; ") + "."
    : "Nothing to repair: pay runs, role counts, pipeline snapshot, bug notes, entity tags, and relation links already agree.";

  return {
    changed,
    payroll,
    roles: { updated: rolesUpdated, unknownRoles },
    pipeline: { updated: pipelineUpdated, inserted: pipelineInserted, open: stats.open, value: stats.value, winRate: stats.winRate, label },
    bugs: { fixed: bugsFixed },
    sweep: {
      orphanRetagged: sweep.orphanRetagged,
      relationsBackfilled: sweep.relationsBackfilled,
      entityAccessAdded: sweep.entityAccessAdded,
      entityAccessFixed: sweep.entityAccessFixed,
      researchScoped: sweep.researchScoped,
      seedValuesFixed: sweep.seedValuesFixed,
    },
    summary,
  };
}
