// Batch 5 data repair (Dec 11, 2026).
//
// The Dec 10 live audit found the seed data contradicting itself in
// several places, and the public seed carried the same defects a fresh
// install would inherit. The seed is fixed at the source (see
// seed-data/seed.json); this module is the targeted repair for installs
// that already have the bad rows. It never reseeds: it corrects cells,
// re-periods the two duplicated pay runs, and inserts the pay stubs the
// Paid runs should have had. The Dec 12 corrective pass below also
// restores seeded demo rows an entity cleanup deleted, and removes the
// duplicated chart and closed bank rows the first repair created or
// exposed; it deletes nothing else.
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
import { withDbTransaction, type ActusDb } from "./db";
import { localToday } from "./crm-server";
import { bpicSeededPage, isUnchangedBpicSeedBody } from "./website/bpic-pages";
import { actusSeoStarterBody, isUnchangedActusStarterBody } from "./website/actus-seo";
import fs from "node:fs";
import path from "node:path";
import { ACTUS_ALL_PAGES, ACTUS_SITE_PAGES, actusSitePageData, isUnchangedGeneratedActusBody } from "./website/actus-site";
import { refreshActusDesign, belongsToActusSite, buildConversionChangeset, bareSlug, describeConversionPlan, planConversion, planSeoUpserts, templateIdFor, type ConversionSnapshot, type SeoExisting } from "./website/site-conversion";
import { ACTUS_FOOTER, ACTUS_HEADER_LINKS, LEGACY_HEADER_LINKS, LEGACY_FOOTER } from "./website/actus-footer";
import { ACTUS_MARKETING_MEDIA } from "./website/product-tour";
import { LEGACY_ACTUS_DRAFTS } from "./website/actus-site-legacy";
import { ACTUS_POST_TYPES, SEO_SECTION_FIELDS, sectionFields, templateBody } from "./website/actus-post-types";
import { actusStarterPage } from "./website/builder";
import { FUTURE_COPY_REPAIR_NAME, describeFutureCopyPlan, planFutureCopyPurge, type FutureCopyChange } from "./website/future-copy-repair";
import { createHash } from "node:crypto";
import { stringifyPuckBody } from "./website/puck-data";
import { ensureDemoLocations, missingDemoLocations } from "./accounting-reports";
import { ensureBrandKits, missingBrandKits } from "./brand-kit";
import {
  applyProcessTreeConsolidation,
  planProcessTreeConsolidationFromDb,
} from "./process-tree";
import { deletedAuditRecords } from "./audit";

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
export function canonicalStubRows(t: CanonicalPayStubs, firstId: number, entityTag = "Entity 1"): unknown[][] {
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
    entityTag,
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
  todayIso: string,
  entityTag = "Entity 1"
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
    const templateRows = canonicalStubRows(template, firstId, entityTag);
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
  /** Rows to insert (entity-access completion, restored demo rows). */
  inserts: { dbKey: string; id: string; cells: unknown[] }[];
  /** Rows to delete: duplicated chart rows, closed seeded bank
   *  accounts, and the stranded TEST Alpha and TEST Beta research
   *  notes only. Nothing else is ever deleted by the repair. */
  deletes: { dbKey: string; id: string }[];
  /** seed_dbs column additions (research-notes Entity column). */
  colUpdates: { dbKey: string; cols: [string, string?][] }[];
  /** CRM record updates. */
  crmUpdates: { db: string; id: string; data: Record<string, unknown> }[];
  /** CRM records to restore (deleted seeded demo records). */
  crmInserts: { db: string; id: string; data: Record<string, unknown> }[];
  /** Custom-column values to restore for restored or existing rows. */
  customValueInserts: { dbKey: string; colId: string; rowId: string; value: unknown }[];
  /** Custom-column definitions to restore when missing. */
  customColInserts: {
    dbKey: string;
    colId: string;
    label: string;
    type: string;
    options: string[] | null;
    target: string | null;
    multi: number | null;
    position: number;
  }[];
  orphanRetagged: number;
  /** Every existing row whose Entity tag the repair would change,
   *  named exactly (database, id, title, from, to) so the preview
   *  never asks the admin to confirm an unnamed retag count
   *  (Dec 19, 2026 audit, High 1). Derived at the end of planning
   *  by comparing planned rows with the rows as read. */
  retaggedRows: { dbKey: string; id: string; title: string; from: string; to: string }[];
  relationsBackfilled: number;
  entityAccessAdded: string[];
  entityAccessFixed: string[];
  researchScoped: number;
  seedValuesFixed: number;
  restoredRows: number;
  restoredCrm: number;
  chartDuplicatesRemoved: number;
  bankAccountsRemoved: number;
  strandedTestNotesRemoved: number;
  websiteMurphyRetagged: number;
  /** Website pages, posts, and sites re-scoped to their owning
   *  business, plus a missing Actus starter draft inserted once. */
  websitePagesRescoped: number;
  websiteRepairItems: string[];
  websiteWarnings: string[];
  /** Future A/B/C copy purge (C02): exact-match changes with full
   *  before/after bodies, so the repair is reversible. */
  futureCopyChanges: FutureCopyChange[];
  /** Accounting Reports locations (collect 9): named preview items. */
  accountingRepairItems: string[];
  demoTag: string;
};

/** The bundled public seed, as the corrective repair reads it. The
 *  private bundle is never read here: restored rows are public demo
 *  rows only, scoped to the Demo entity. */
export type RepairSeedBundle = {
  seed: Record<string, { cols: [string, string?][]; rows: unknown[][] }>;
  crm: Record<string, { records: Record<string, unknown>[] }>;
  verticals: {
    crm: Record<string, Record<string, unknown>[]>;
    seedRows: Record<string, unknown[][]>;
    customValues: Record<string, Record<string, Record<string, unknown>>>;
    presetUsers: string[];
  }[];
  customColumns: {
    columns: Record<
      string,
      { id: string; label: string; type: string; options?: string[]; target?: string; multi?: boolean; position: number }[]
    >;
    values: Record<string, Record<string, Record<string, unknown>>>;
  };
  /** "dbKey|colId|rowId" keys already in custom_values. */
  existingCustomValues?: Set<string>;
  /** "dbKey|colId" keys already in custom_cols. */
  existingCustomCols?: Set<string>;
};

export function readRepairSeedBundle(dir = path.join(process.cwd(), "seed-data")): RepairSeedBundle {
  const read = <T>(name: string): T => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as T;
  const verticals: RepairSeedBundle["verticals"] = [];
  const vDir = path.join(dir, "verticals");
  if (fs.existsSync(vDir)) {
    for (const f of fs.readdirSync(vDir).filter((x) => x.endsWith(".json")).sort()) {
      verticals.push(read(path.join("verticals", f)));
    }
  }
  return {
    seed: read("seed.json"),
    crm: read("crm.json"),
    verticals,
    customColumns: read("custom-columns.json"),
  };
}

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
  tablesIn: Map<string, SeedTable>,
  crmIn: Map<string, Map<string, Record<string, unknown>>>,
  bundle?: RepairSeedBundle
): SweepRepairPlan {
  // Work on clones: the corrective pass rewrites tables in place while
  // planning, and callers (tests, dry run) keep their input untouched.
  const tables = new Map<string, SeedTable>();
  for (const [k, t] of tablesIn) {
    tables.set(k, { cols: t.cols.map((c) => [...c] as [string, string?]), rows: new Map([...t.rows].map(([id, r]) => [id, r.slice()])) });
  }
  const crm = new Map<string, Map<string, Record<string, unknown>>>();
  for (const [k, m] of crmIn) crm.set(k, new Map([...m].map(([id, r]) => [id, { ...r }])));
  const plan: SweepRepairPlan = {
    updates: [],
    inserts: [],
    deletes: [],
    colUpdates: [],
    crmUpdates: [],
    crmInserts: [],
    customValueInserts: [],
    customColInserts: [],
    orphanRetagged: 0,
    retaggedRows: [],
    relationsBackfilled: 0,
    entityAccessAdded: [],
    entityAccessFixed: [],
    researchScoped: 0,
    seedValuesFixed: 0,
    restoredRows: 0,
    restoredCrm: 0,
    chartDuplicatesRemoved: 0,
    bankAccountsRemoved: 0,
    strandedTestNotesRemoved: 0,
    websiteMurphyRetagged: 0,
    websitePagesRescoped: 0,
    websiteRepairItems: [],
    websiteWarnings: [],
    futureCopyChanges: [],
    accountingRepairItems: [],
    demoTag: "",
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

  // Deleted records stay deleted (Dec 19, 2026 audit, High 1). The
  // audit trail is the tombstone: a seeded row the user deleted
  // (and did not recreate) is never restored by this repair, no
  // matter which pass would reinsert it. Rows an entity cleanup
  // removed without a trail entry still restore as before.
  const deletedKeys = deletedAuditRecords(
    [...(tables.get("users:audit-trail")?.rows.values() ?? [])]
  ).keys;
  const wasDeleted = (dbKey: string, id: string): boolean => deletedKeys.has(dbKey + "|" + id);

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

  plan.demoTag = demoTag;

  // Website owner tags resolved by legal name first (Dec 15, 2026
  // Doctor preview mismatch): the live preview named Home, Careers,
  // Services, and Murphy bed plans moving to Demo, with no Contact
  // at all and BPIC Pages reading 0. Root cause: those pages carry
  // Site "Main site" or blank (the seed-value fixes renamed the
  // Consulting site to Main site on seeded rows), so site ownership
  // fell through to the Demo owner of the Main site, and the
  // Consulting site only routed to a hardcoded Entity 2. The known
  // seeded BPIC pages are authoritative over the ambiguous Main
  // site label when the Consulting site exists on the install, or
  // on the exact private shape (BPIC, Murphy Bed Plans, Actus ERP,
  // and an orphan Demo all present by legal name). A public
  // Demo-only install never matches, so its pages stay in Demo.
  const legalByTagAll = new Map<string, string>();
  if (entitiesTable) {
    const tagIdx = colIdx(entitiesTable, "Entity");
    const legalIdx = colIdx(entitiesTable, "Legal name");
    for (const cells of entitiesTable.rows.values()) {
      const tag = String(cells[tagIdx + 1] || "");
      if (tag) legalByTagAll.set(tag, String(cells[legalIdx + 1] || ""));
    }
  }
  const tagByLegal = (legal: string, fallback: string): string => {
    for (const [tag, name] of legalByTagAll) if (name === legal) return tag;
    return entityTags.includes(fallback) ? fallback : "";
  };
  const bpicTag = tagByLegal("Business Process Improvement Consultant", "Entity 2");
  const murphyTag = tagByLegal("Murphy Bed Plans", "Entity 5");
  const actusSiteName = (value: unknown) => /^Actus ERP(?: website| site)?$/i.test(String(value ?? "").trim());
  const actusTagAll = (() => {
    for (const [tag, name] of legalByTagAll) if (name.trim().toLowerCase() === "actus erp") return tag;
    // Fallback: the business that owns an Actus ERP site row. A legal
    // name edited away from "Actus ERP" must not silently disable
    // every Actus draft repair (homepage, archives, referral).
    const sites = tables.get("website:sites");
    if (sites) {
      const sEntityIdx = colIdx(sites, "Entity");
      for (const cells of sites.rows.values()) {
        if (!actusSiteName(cells[1])) continue;
        const tag = sEntityIdx >= 0 ? String(cells[sEntityIdx + 1] || "") : "";
        // Never the Demo business: a fresh public seed carries the
        // Actus site under Demo and must stay a Doctor no-op.
        if (tag && entityTags.includes(tag) && tag !== demoTag
          && (legalByTagAll.get(tag) || "").trim() !== "Demo Company") return tag;
      }
    }
    return "";
  })();
  const normSlug = (v: unknown) => String(v || "").trim().toLowerCase().replace(/^\//, "");
  // Stable Actus site identity (W1): conversion, creation, refresh,
  // and SEO scope by site + page identity, never by slug alone. A
  // second site under the same business may reuse about/contact;
  // those rows are quarantined, not claimed.
  // One Actus site, possibly several site rows (Dec 16, 2026 live
  // verify): the seeded wb-site-actus can sit next to a live Actus
  // ERP site row with a generated id, drafts split across both.
  // Canonical id prefers wb-site-actus, then an Actus-named row
  // owned by the Actus business, then any Actus-named row. Every
  // Actus-named row id is an alias: its pages belong and normalize
  // to the canonical id; duplicate rows are removed in the
  // ownership pass below so staging slug lookup stays unambiguous.
  const deletedActusSiteAliases = new Set<string>();
  const actusSiteAliases = (): string[] => {
    const sites = tables.get("website:sites");
    const current = sites ? [...sites.rows.entries()]
      .filter(([, cells]) => actusSiteName(cells[1]) && (!actusTagAll || colIdx(sites, "Entity") < 0
        || cells[colIdx(sites, "Entity") + 1] === actusTagAll))
      .map(([sid]) => sid) : [];
    // Aliases deleted earlier in this same plan still name the
    // Actus site for pages that have not normalized yet.
    return [...new Set([...current, ...deletedActusSiteAliases])];
  };
  const actusSiteIdNow = (): string => {
    const sites = tables.get("website:sites");
    if (!sites) return "wb-site-actus";
    if (sites.rows.has("wb-site-actus")) return "wb-site-actus";
    const sEntityIdx = colIdx(sites, "Entity");
    for (const [sid, cells] of sites.rows.entries()) {
      if (actusSiteName(cells[1]) && actusTagAll
        && (sEntityIdx < 0 || String(cells[sEntityIdx + 1] || "") === actusTagAll)) return sid;
    }
    const aliases = actusSiteAliases();
    return aliases[0] ?? "wb-site-actus";
  };
  const isActusOwnedPage = (id: string, cells: unknown[], table: SeedTable): boolean => {
    const siteIdx = colIdx(table, "Site");
    return belongsToActusSite({ id, site: siteIdx >= 0 ? String(cells[siteIdx + 1] || "") : "" }, actusSiteIdNow(), actusSiteAliases());
  };
  const BPIC_PAGE_IDS = new Set(["wa-1", "wa-2", "wb-page-services", "wb-page-contact"]);
  const BPIC_PAGE_TITLE_SLUGS = new Set(["home|home", "careers|careers", "services|services", "contact|contact"]);
  const isKnownBpicPage = (cells: unknown[]): boolean =>
    BPIC_PAGE_IDS.has(String(cells[0] || "")) ||
    BPIC_PAGE_TITLE_SLUGS.has(`${String(cells[1] || "").trim().toLowerCase()}|${normSlug(cells[2])}`);
  const isMurphyPlansPage = (cells: unknown[]): boolean =>
    /murphy bed plans/i.test(String(cells[1] || "")) || normSlug(cells[2]) === "murphy-bed-plans";
  const consultingSitePresent = (() => {
    const sites = tables.get("website:sites");
    if (sites && [...sites.rows.values()].some((c) => String(c[1] || "") === "Consulting site")) return true;
    for (const dbKey of ["website:pages", "website:posts"]) {
      const table = tables.get(dbKey);
      if (!table) continue;
      const siteIdx = colIdx(table, "Site");
      if (siteIdx >= 0 && [...table.rows.values()].some((c) => String(c[siteIdx + 1] || "") === "Consulting site")) return true;
    }
    return false;
  })();
  const bpicPageMappingActive =
    !!bpicTag && (consultingSitePresent || (!!murphyTag && !!actusTagAll && orphanDemo));

  // Stranded sweep test notes (Dec 13, 2026). TEST Alpha and TEST
  // Beta were created in Research notes while working in Demo, but a
  // racing entity save left them with a blank or Entity 1 tag, so no
  // entity could see or delete them. Remove exactly those titles in
  // exactly that database when the tag is blank or Entity 1 (a table
  // with no Entity column reads the same way). A note with either
  // title in any other entity is left alone. This runs before the
  // orphan retag and the research scoping below, which would
  // otherwise re-home the test rows into Demo or Entity 2.
  {
    const notes = tables.get("projects:research-notes");
    if (notes) {
      const entityIdx = colIdx(notes, "Entity");
      for (const [id, cells] of [...notes.rows]) {
        const title = String(cells[1] || "");
        if (title !== "TEST Alpha" && title !== "TEST Beta") continue;
        const tag = entityIdx >= 0 ? String(cells[entityIdx + 1] || "") : "";
        if (tag !== "" && tag !== "Entity 1") continue;
        plan.deletes.push({ dbKey: "projects:research-notes", id });
        notes.rows.delete(id);
        plan.strandedTestNotesRemoved += 1;
      }
    }
  }

  // 0. Corrective pass (Dec 12, 2026, second repair). Root cause of
  //    the first repair's failure: an earlier entity cleanup deleted
  //    the seeded demo operational rows and CRM records outright (they
  //    were tagged with the deleted Entity 1), while preserving the
  //    books. The first repair could only retag what survived, which
  //    was the chart of accounts and bank accounts, duplicating Demo's
  //    books. This pass restores the missing public demo rows from the
  //    bundled seed, scoped to the Demo entity, upgrades older table
  //    columns to the seed shape so untagged demo rows stop leaking
  //    into every entity, and removes the duplicated chart set and
  //    the closed seeded bank accounts. Existing rows are never
  //    overwritten with seed values, private tables (bpic:*, mbp:*,
  //    research:*) are never touched, and a fresh public install
  //    (Demo is Entity 1) skips the whole pass.
  const correctiveUpdates = new Map<string, { dbKey: string; id: string; cells: unknown[] }>();
  if (orphanDemo && bundle) {
    // Databases, integrations, website, and reporting joined Dec 13,
    // 2026 (evening sweep): their tables were excluded, so live
    // tables seeded before the Entity column existed never upgraded
    // and the same rows showed in every business. Users tables stay
    // shared by design (one login, entity access governs), as do
    // the reference tables in RESTORE_EXCLUDE below.
    const RESTORE_PREFIXES = ["accounting:", "sales:", "purchasing:", "projects:", "hr:", "marketing:", "crm:", "meetings:", "workflows:", "databases:", "integrations:", "website:", "reporting:"];
    const RESTORE_EXCLUDE = new Set([
      "accounting:chart-of-accounts",
      "accounting:journal-entries",
      "accounting:journal-lines",
      "accounting:bank-accounts",
      "accounting:general-ledger",
      "accounting:profit-and-loss",
      "accounting:balance-sheet",
      "projects:research-notes",
      "hr:payroll",
      "hr:pay-stubs",
      "meetings:transcription-settings",
      "hr:expense-settings",
      "hr:leave-types",
      "hr:review-criteria",
      "databases:verticals",
      "website:templates",
      "website:post-types",
      "website:site-roles",
      "reporting:constraint-finder",
    ]);
    const restorable = (dbKey: string) =>
      !RESTORE_EXCLUDE.has(dbKey) &&
      (RESTORE_PREFIXES.some((p) => dbKey.startsWith(p)) || dbKey === "databases:document-templates");
    const recordUpdate = (dbKey: string, id: string, cells: unknown[]) => {
      correctiveUpdates.set(dbKey + "|" + id, { dbKey, id, cells });
      tables.get(dbKey)?.rows.set(id, cells);
    };
    const seedEntityIdx = (dbKey: string) => (bundle.seed[dbKey]?.cols ?? []).findIndex((c) => c[0] === "Entity");
    // Website rows whose content names Murphy Bed Plans belong to
    // that business, not Demo, when it exists on this install. The
    // seeded Murphy-bed pages showed under every business.
    const retagTarget = (dbKey: string, cells: unknown[]): string => {
      // Known BPIC pages restore into BPIC, never Demo or Murphy,
      // even though the seeded Home body names Murphy beds.
      if (dbKey === "website:pages" && String(cells[0] || "").startsWith("wb-actus-") && actusTagAll) return actusTagAll;
      if (dbKey === "website:pages" && bpicPageMappingActive && isKnownBpicPage(cells)) return bpicTag;
      if (dbKey === "website:pages" && murphyTag && isMurphyPlansPage(cells)) {
        plan.websiteMurphyRetagged += 1;
        return murphyTag;
      }
      if (dbKey.startsWith("website:") && murphyTag && /murphy/i.test(JSON.stringify(cells))) {
        plan.websiteMurphyRetagged += 1;
        return murphyTag;
      }
      return demoTag;
    };

    // 0a. Column upgrade: live tables seeded before the sweep lack the
    //     Entity column (or carry an older column order), so their
    //     demo rows showed in every entity and the retag could not see
    //     them. Take the seed columns and remap each existing row by
    //     column label. Rows tagged with a live entity keep their tag;
    //     blank or Entity 1 rows in these demo tables take the Demo tag.
    for (const [dbKey, seedTable] of Object.entries(bundle.seed)) {
      if (!restorable(dbKey) && dbKey !== "hr:payroll" && dbKey !== "hr:pay-stubs") continue;
      const table = tables.get(dbKey);
      if (!table) continue;
      const seedLabels = seedTable.cols.map((c) => c[0]);
      const liveLabels = table.cols.map((c) => c[0]);
      const entityIdx = seedLabels.indexOf("Entity");
      if (JSON.stringify(seedLabels) !== JSON.stringify(liveLabels)) {
        plan.colUpdates.push({ dbKey, cols: seedTable.cols });
        for (const [id, cells] of table.rows) {
          const next: unknown[] = [id];
          for (let i = 0; i < seedLabels.length; i++) {
            const liveIdx = liveLabels.indexOf(seedLabels[i]);
            let value = liveIdx >= 0 ? cells[liveIdx + 1] : "";
            // A row longer than the live columns may already carry its
            // Entity cell at the seed position (private rows).
            if (value === "" || value === undefined) {
              const extra = cells[i + 1];
              if (seedLabels[i] === "Entity" && typeof extra === "string" && /^Entity \d+$/.test(extra)) value = extra;
            }
            next.push(value === undefined ? "" : value);
          }
          if (entityIdx >= 0) {
            const tag = String(next[entityIdx + 1] || "");
            if (tag === "" || tag === "Entity 1") {
              next[entityIdx + 1] = retagTarget(dbKey, next);
              plan.orphanRetagged += 1;
            }
          }
          if (JSON.stringify(next) !== JSON.stringify(cells)) recordUpdate(dbKey, id, next);
          else table.rows.set(id, next);
        }
        table.cols = seedTable.cols.map((c) => [...c] as [string, string?]);
      } else if (entityIdx >= 0) {
        // Columns already match: blank demo rows still take the tag.
        for (const [id, cells] of table.rows) {
          const tag = String(cells[entityIdx + 1] || "");
          if (tag === "" || tag === "Entity 1") {
            const next = cells.slice();
            while (next.length < seedLabels.length + 1) next.push("");
            next[entityIdx + 1] = retagTarget(dbKey, next);
            plan.orphanRetagged += 1;
            recordUpdate(dbKey, id, next);
          }
        }
      }
    }

    // 0b. Chart of accounts: the first repair retagged the preserved
    //     Entity 1 chart into Demo on top of Demo's own copy, so every
    //     account code appears twice and the trial balance and balance
    //     sheet double-count. Keep one row per code in Demo: the
    //     suffixed copy the journal lines reference. Delete the other
    //     set and remap any journal line that named a deleted row.
    {
      const chart = tables.get("accounting:chart-of-accounts");
      const seedChart = bundle.seed["accounting:chart-of-accounts"];
      if (chart && seedChart) {
        if (JSON.stringify(chart.cols.map((c) => c[0])) !== JSON.stringify(seedChart.cols.map((c) => c[0]))) {
          plan.colUpdates.push({ dbKey: "accounting:chart-of-accounts", cols: seedChart.cols });
          chart.cols = seedChart.cols.map((c) => [...c] as [string, string?]);
        }
        const codeIdx = colIdx(chart, "Code");
        const entityIdx = colIdx(chart, "Entity");
        const byCode = new Map<string, { id: string; cells: unknown[] }[]>();
        for (const [id, cells] of chart.rows) {
          const tag = String(cells[entityIdx + 1] || "");
          if (tag !== demoTag && tag !== "Entity 1" && tag !== "") continue;
          const code = String(cells[codeIdx + 1] || "");
          if (!byCode.has(code)) byCode.set(code, []);
          byCode.get(code)?.push({ id, cells });
        }
        const remapAccount = new Map<string, string>();
        for (const [, rows] of byCode) {
          if (rows.length < 2) {
            // A lone orphan chart row belongs to Demo.
            const only = rows[0];
            if (String(only.cells[entityIdx + 1] || "") !== demoTag) {
              const next = only.cells.slice();
              next[entityIdx + 1] = demoTag;
              plan.orphanRetagged += 1;
              recordUpdate("accounting:chart-of-accounts", only.id, next);
            }
            continue;
          }
          const keep =
            rows.find((r) => r.id.includes("-ent") && String(r.cells[entityIdx + 1] || "") === demoTag) ??
            rows.find((r) => String(r.cells[entityIdx + 1] || "") === demoTag) ??
            rows[0];
          if (String(keep.cells[entityIdx + 1] || "") !== demoTag) {
            const next = keep.cells.slice();
            next[entityIdx + 1] = demoTag;
            recordUpdate("accounting:chart-of-accounts", keep.id, next);
          }
          for (const r of rows) {
            if (r.id === keep.id) continue;
            plan.deletes.push({ dbKey: "accounting:chart-of-accounts", id: r.id });
            chart.rows.delete(r.id);
            correctiveUpdates.delete("accounting:chart-of-accounts|" + r.id);
            remapAccount.set(r.id, keep.id);
            plan.chartDuplicatesRemoved += 1;
          }
        }
        if (remapAccount.size) {
          const lines = tables.get("accounting:journal-lines");
          if (lines) {
            const acctIdx = colIdx(lines, "Account");
            if (acctIdx >= 0) {
              for (const [id, cells] of lines.rows) {
                const target = remapAccount.get(String(cells[acctIdx + 1] || ""));
                if (!target) continue;
                const next = cells.slice();
                next[acctIdx + 1] = target;
                recordUpdate("accounting:journal-lines", id, next);
              }
            }
          }
        }
      }
    }

    // 0c. Bank accounts: the preserved Entity 1 set carried old
    //     balances and every account read Active. The seeded Demo set
    //     is three active accounts (checking $56,816, savings $15,200,
    //     petty cash $240); the closed seeded accounts are removed so
    //     the page reads 3 records totaling $72,256.
    {
      const banks = tables.get("accounting:bank-accounts");
      const seedBanks = bundle.seed["accounting:bank-accounts"];
      if (banks && seedBanks) {
        if (JSON.stringify(banks.cols.map((c) => c[0])) !== JSON.stringify(seedBanks.cols.map((c) => c[0]))) {
          plan.colUpdates.push({ dbKey: "accounting:bank-accounts", cols: seedBanks.cols });
          // Remap existing rows by label before judging them.
          const liveLabels = banks.cols.map((c) => c[0]);
          for (const [id, cells] of banks.rows) {
            const next: unknown[] = [id];
            for (const label of seedBanks.cols.map((c) => c[0])) {
              const liveIdx = liveLabels.indexOf(label);
              next.push(liveIdx >= 0 ? cells[liveIdx + 1] ?? "" : "");
            }
            banks.rows.set(id, next);
          }
          banks.cols = seedBanks.cols.map((c) => [...c] as [string, string?]);
        }
        const entityIdx = colIdx(banks, "Entity");
        const statusIdx = colIdx(banks, "Status");
        for (const seedRow of seedBanks.rows) {
          const id = String(seedRow[0]);
          const existing = banks.rows.get(id);
          const seedCells = seedRow.slice();
          seedCells[entityIdx + 1] = demoTag;
          if (String(seedRow[statusIdx + 1] || "") === "Closed") {
            if (existing && [demoTag, "Entity 1", ""].includes(String(existing[entityIdx + 1] || ""))) {
              plan.deletes.push({ dbKey: "accounting:bank-accounts", id });
              banks.rows.delete(id);
              correctiveUpdates.delete("accounting:bank-accounts|" + id);
              plan.bankAccountsRemoved += 1;
            }
            continue;
          }
          if (!existing && !wasDeleted("accounting:bank-accounts", id)) {
            plan.inserts.push({ dbKey: "accounting:bank-accounts", id, cells: seedCells });
            banks.rows.set(id, seedCells);
            plan.restoredRows += 1;
          } else if (existing && [demoTag, "Entity 1", ""].includes(String(existing[entityIdx + 1] || ""))) {
            if (JSON.stringify(existing) !== JSON.stringify(seedCells)) {
              recordUpdate("accounting:bank-accounts", id, seedCells);
              plan.seedValuesFixed += 1;
            }
          }
        }
      }
    }

    // 0d. Restore missing seeded demo rows and CRM records. A row is
    //     restored only when its id is absent; existing rows keep
    //     their values. Relation cells that named a missing target
    //     resolve again once the target exists, which is counted as
    //     relations backfilled.
    const restoredIds = new Set<string>();
    const insertRestored = (dbKey: string, cells: unknown[]) => {
      const table = tables.get(dbKey);
      if (!table) return;
      const id = String(cells[0]);
      if (table.rows.has(id)) return;
      if (wasDeleted(dbKey, id)) return;
      // A live Actus ERP site row under a generated id is the Actus
      // site; restoring the seeded wb-site-actus next to it split
      // drafts across two site ids and quarantined half of them.
      if (dbKey === "website:sites" && id === "wb-site-actus"
        && actusSiteAliases().length) return;
      if (dbKey === "website:pages" && id === "wb-actus-home") {
        const slugIdx = colIdx(table, "Slug");
        if (slugIdx >= 0 && [...table.rows.values()].some((c) => String(c[slugIdx + 1] || "") === "actus-home")) return;
      }
      plan.inserts.push({ dbKey, id, cells });
      table.rows.set(id, cells);
      restoredIds.add(id);
      plan.restoredRows += 1;
    };
    for (const [dbKey, seedTable] of Object.entries(bundle.seed)) {
      if (!restorable(dbKey)) continue;
      const entityIdx = seedEntityIdx(dbKey);
      for (const row of seedTable.rows) {
        const cells = row.slice();
        if (entityIdx >= 0) cells[entityIdx + 1] = retagTarget(dbKey, cells);
        insertRestored(dbKey, cells);
      }
    }
    for (const vertical of bundle.verticals) {
      for (const [dbKey, rows] of Object.entries(vertical.seedRows)) {
        if (!restorable(dbKey)) continue;
        const seedTable = bundle.seed[dbKey];
        if (!seedTable) continue;
        const entityIdx = seedEntityIdx(dbKey);
        for (const row of rows) {
          const cells = row.slice();
          // Vertical rows ship without the Entity cell; insert the tag.
          if (cells.length === seedTable.cols.length && entityIdx >= 0) cells.splice(entityIdx + 1, 0, demoTag);
          else if (entityIdx >= 0 && String(cells[entityIdx + 1] || "") === "Entity 1") cells[entityIdx + 1] = demoTag;
          insertRestored(dbKey, cells);
        }
      }
    }
    const restoreCrm = (db: string, rec: Record<string, unknown>) => {
      if (!crm.has(db)) crm.set(db, new Map());
      const id = String(rec.id || "");
      if (!id || crm.get(db)?.has(id)) return;
      if (wasDeleted("crm:" + db, id)) return;
      const data = { ...rec, entity: demoTag };
      plan.crmInserts.push({ db, id, data });
      crm.get(db)?.set(id, data);
      restoredIds.add(id);
      plan.restoredCrm += 1;
    };
    for (const [db, entry] of Object.entries(bundle.crm)) {
      for (const rec of entry.records) restoreCrm(db, rec);
    }
    for (const vertical of bundle.verticals) {
      for (const [db, recs] of Object.entries(vertical.crm)) {
        for (const rec of recs) restoreCrm(db, rec);
      }
    }
    // Existing CRM records still tagged Entity 1 or blank are demo
    // records when they carry a seeded id; private records keep their
    // entity. Seeded ids are the ones in the bundle.
    const seededCrmIds = new Set<string>();
    for (const entry of Object.values(bundle.crm)) for (const r of entry.records) seededCrmIds.add(String(r.id));
    for (const vertical of bundle.verticals)
      for (const recs of Object.values(vertical.crm)) for (const r of recs) seededCrmIds.add(String(r.id));
    for (const [db, records] of crm) {
      for (const [id, rec] of records) {
        const tag = String(rec.entity || "");
        if ((tag === "Entity 1" || tag === "") && seededCrmIds.has(id)) {
          plan.crmUpdates.push({ db, id, data: { ...rec, entity: demoTag } });
          records.set(id, { ...rec, entity: demoTag });
          plan.orphanRetagged += 1;
        }
      }
    }
    // Relation cells whose target was missing and is now restored.
    if (restoredIds.size) {
      for (const [, table] of tables) {
        for (const cells of table.rows.values()) {
          for (const cell of cells) {
            if (typeof cell !== "string" || !cell.startsWith("@")) continue;
            const target = cell.split(":").pop() || "";
            if (restoredIds.has(target)) plan.relationsBackfilled += 1;
          }
        }
      }
    }

    // 0e. Custom-column definitions and values for the restored rows
    //     (quote, order, and invoice line totals live there), plus any
    //     seeded value missing on an existing demo row.
    {
      const existingValues = bundle.existingCustomValues ?? new Set<string>();
      const existingCols = bundle.existingCustomCols ?? new Set<string>();
      for (const [dbKey, cols] of Object.entries(bundle.customColumns.columns)) {
        if (!restorable(dbKey)) continue;
        for (const col of cols) {
          if (existingCols.has(dbKey + "|" + col.id)) continue;
          plan.customColInserts.push({
            dbKey,
            colId: col.id,
            label: col.label,
            type: col.type,
            options: col.options ?? null,
            target: col.target ?? null,
            multi: col.multi ? 1 : null,
            position: col.position,
          });
        }
      }
      const addValues = (values: Record<string, Record<string, Record<string, unknown>>>) => {
        for (const [dbKey, byCol] of Object.entries(values)) {
          if (!restorable(dbKey)) continue;
          const table = tables.get(dbKey);
          if (!table) continue;
          for (const [colId, byRow] of Object.entries(byCol)) {
            for (const [rowId, value] of Object.entries(byRow)) {
              if (!table.rows.has(rowId)) continue;
              const key = dbKey + "|" + colId + "|" + rowId;
              if (existingValues.has(key)) continue;
              existingValues.add(key);
              plan.customValueInserts.push({ dbKey, colId, rowId, value });
            }
          }
        }
      };
      addValues(bundle.customColumns.values);
      for (const vertical of bundle.verticals) addValues(vertical.customValues);
    }

    // 0f. Loyalty member-since: an older column order left points
    //     under Member since. When Member since holds a year after
    //     this year and Points holds a date or plausible year, swap
    //     them back.
    {
      const loyalty = tables.get("crm:loyalty-and-rewards");
      if (loyalty) {
        const pointsIdx = colIdx(loyalty, "Points");
        const sinceIdx = colIdx(loyalty, "Member since");
        if (pointsIdx >= 0 && sinceIdx >= 0) {
          for (const [id, cells] of loyalty.rows) {
            const since = String(cells[sinceIdx + 1] || "");
            const points = String(cells[pointsIdx + 1] || "");
            const sinceYear = /^\d{4}(-\d{2}-\d{2})?$/.test(since) ? Number(since.slice(0, 4)) : 0;
            const pointsYear = /^\d{4}(-\d{2}-\d{2})?$/.test(points) ? Number(points.slice(0, 4)) : 0;
            if (!(sinceYear >= 2000 && sinceYear <= 2026) && pointsYear >= 2000 && pointsYear <= 2026) {
              const next = cells.slice();
              next[sinceIdx + 1] = points.length === 4 ? points + "-01-15" : points;
              next[pointsIdx + 1] = Number(since);
              recordUpdate("crm:loyalty-and-rewards", id, next);
              plan.seedValuesFixed += 1;
            }
          }
        }
      }
    }

    // Replace only an obsolete Demo tag. A partial or empty business
    // assignment may be intentional, even for a seeded profile.
    {
      const access = tables.get("users:entity-access");
      const seedUsers = new Set((bundle.seed["users:users"]?.rows ?? []).map((r) => String(r[1] || "")));
      if (access) {
        const allowedIdx = colIdx(access, "Allowed entities");
        const defaultIdx = colIdx(access, "Default entity");
        for (const [id, cells] of access.rows) {
          const user = String(cells[1] || "");
          if (!seedUsers.has(user)) continue;
          const allowed = String(cells[allowedIdx + 1] || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          if (!allowed.includes("Entity 1") || entityTags.includes("Entity 1")) continue;
          const next = cells.slice();
          next[allowedIdx + 1] = [...new Set(allowed.map(tag => tag === "Entity 1" ? demoTag : tag))].join(", ");
          if (next[defaultIdx + 1] === "Entity 1") next[defaultIdx + 1] = demoTag;
          recordUpdate("users:entity-access", id, next);
          if (!plan.entityAccessFixed.includes(user)) plan.entityAccessFixed.push(user);
        }
      }
    }
  }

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
      const sourceEntity = colIdx(table, "Entity");
      const dest = tables.get(targetDb);
      const destEntity = dest ? colIdx(dest, "Entity") : -1;
      if (sourceEntity >= 0 && destEntity >= 0 && dest?.rows.get(target)?.[destEntity + 1] !== cells[sourceEntity + 1]) continue;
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
          if (!/^\d{4}$/.test(value) || Number(value) < 2000 || Number(value) > 2026) continue;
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

  // Keep explicit assignments. Never widen access to fix a default.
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
        const assigned = allowed.split(",").map(tag => tag.trim()).filter(tag => entityTags.includes(tag));
        if (assigned.length && !assigned.includes(def)) {
          const next = touch("users:entity-access", id);
          if (next) {
            next[defaultIdx + 1] = assigned[0];
            if (!plan.entityAccessFixed.includes(user)) plan.entityAccessFixed.push(user);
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
          cells: [id, user, demoTag, demoTag],
        });
        plan.entityAccessAdded.push(user);
      }
    }
  }

  // Accounting locations (collect item 9, Dec 16, 2026): journal
  // entries gain a Location column so activity can be assigned to
  // a place the business operates from. Existing rows keep every
  // cell; the new cell reads blank (No location) until assigned,
  // and reports also read the location from the source document
  // that posted the entry. Named in the preview; once the column
  // exists the second preview is empty for this item.
  {
    const journal = tables.get("accounting:journal-entries");
    if (journal && colIdx(journal, "Location") < 0) {
      plan.colUpdates.push({
        dbKey: "accounting:journal-entries",
        cols: [...journal.cols, ["Location", "chip"]],
      });
      plan.accountingRepairItems.push(
        "Journal entries gain a Location column for location reporting (existing entries keep their figures and read as No location until assigned)"
      );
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

  // Website page ownership (Dec 14, 2026 live verify). Template
  // import and MCP page creation wrote pages with a blank Entity
  // cell, which reads as Entity 1: on an install where Entity 1 was
  // deleted those pages listed on the then-unscoped dashboard and
  // in no business's editor or Pages table. The seeded Actus
  // starter draft was also scoped to Demo instead of the Actus ERP
  // business. A page belongs to the business that owns its site;
  // stranded pages (blank, a deleted tag, or mis-homed into Demo by
  // the corrective pass above) move to that owner. A page already
  // scoped to a real business is left alone, Murphy Bed Plans
  // pages included. Idempotent: once scoped, nothing moves again.
  {
    const legalByTag = legalByTagAll;
    const actusTag = actusTagAll;
    const demoOwner = demoTag || (entityTags.includes("Entity 1") ? "Entity 1" : entityTags[0] || "");
    const validTag = (v: unknown) => {
      const tag = String(v || "").trim();
      return tag && entityTags.includes(tag) ? tag : "";
    };
    // Re-scope one row. A row the corrective pass just planned to
    // insert must be fixed in its insert cells: an UPDATE against a
    // row that does not exist yet would silently do nothing and the
    // insert would land with the old tag.
    const rescope = (
      dbKey: string,
      id: string,
      entityIdx: number,
      owner: string,
      label?: string,
      opts?: { siteIdx?: number; siteName?: string; inserted?: boolean }
    ) => {
      const planned = plan.inserts.find((i) => i.dbKey === dbKey && i.id === id);
      const cells = planned ? planned.cells : touch(dbKey, id);
      if (!cells) return;
      while (cells.length <= entityIdx + 1) cells.push("");
      cells[entityIdx + 1] = owner;
      if (opts?.siteName && opts.siteIdx !== undefined && opts.siteIdx >= 0) {
        while (cells.length <= opts.siteIdx + 1) cells.push("");
        cells[opts.siteIdx + 1] = opts.siteName;
      }
      tables.get(dbKey)?.rows.set(id, cells);
      plan.websitePagesRescoped += 1;
      const ownerName = legalByTag.get(owner) || owner;
      plan.websiteRepairItems.push(
        opts?.inserted || planned
          ? `${label || id} is inserted for ${ownerName}`
          : `${label || id} moves to ${ownerName}`
      );
    };
    // BPIC seeded content refresh (Dec 15, 2026 live content):
    // Home, Careers, Services, and Contact landed in BPIC carrying
    // Murphy bed and My Business sample copy. Refresh Body to BPIC
    // diagnostic copy only when it is still the unchanged seeded
    // sample, named in the preview. A user edit skips the page.
    const refreshBpicContent = (id: string, cells: unknown[]) => {
      if (!bpicPageMappingActive) return;
      const table = tables.get("website:pages");
      if (!table) return;
      const bodyIdx = colIdx(table, "Body");
      if (bodyIdx < 0) return;
      const seeded = bpicSeededPage(id, String(cells[1] || ""), String(cells[2] || ""));
      if (!seeded) return;
      const currentBody = String(cells[bodyIdx + 1] || "");
      if (!isUnchangedBpicSeedBody(seeded, currentBody)) return;
      const planned = plan.inserts.find((i) => i.dbKey === "website:pages" && i.id === id);
      const target = planned ? planned.cells : touch("website:pages", id);
      if (!target) return;
      while (target.length <= bodyIdx + 1) target.push("");
      target[bodyIdx + 1] = seeded.newBody;
      tables.get("website:pages")?.rows.set(id, target);
      plan.websitePagesRescoped += 1;
      plan.websiteRepairItems.push(
        `Website page "${seeded.title}" content is refreshed for ${legalByTag.get(bpicTag) || bpicTag}`
      );
    };
    // Site owners first: the site row's own tag when it names a real
    // business, the Actus ERP business for the Actus site, the
    // consultant template's business for the Consulting site, and
    // Demo for the seeded Main and Landscaping sites.
    const siteOwner = new Map<string, string>();
    const sitesTable = tables.get("website:sites");
    if (sitesTable) {
      const entityIdx = colIdx(sitesTable, "Entity");
      for (const [id, cells] of sitesTable.rows) {
        const name = String(cells[1] || "");
        const current = entityIdx >= 0 ? String(cells[entityIdx + 1] || "") : "";
        let owner = validTag(current);
        // Known sites have known owners even when the row carries a
        // valid but wrong tag: the Dec 15, 2026 live repair moved
        // the Actus site and draft, while BPIC Home and Contact sat
        // scoped to another business than their Consulting site and
        // showed in no business at all.
        if (actusSiteName(name) && actusTag && (id === "wb-site-actus" || !owner || current === demoOwner || owner === actusTag)) owner = actusTag;
        else if (name === "Consulting site" && bpicTag) owner = bpicTag;
        else if (!owner) owner = demoOwner;
        if (name && owner) siteOwner.set(name, owner);
        if (entityIdx >= 0 && owner && current !== owner) {
          rescope("website:sites", id, entityIdx, owner, `Website site "${name || id}"`);
        }
      }
      // Duplicate Actus ERP site rows (seeded wb-site-actus next to a
      // live generated-id row) split drafts across two site ids and
      // make the staging slug ambiguous. Pages naming an alias
      // normalize to the canonical id in conversion below; the
      // duplicate row itself is removed and named here. A row this
      // same plan inserted is dropped from the inserts instead.
      if (actusTag) {
        const canonical = actusSiteIdNow();
        for (const [id, cells] of [...sitesTable.rows.entries()]) {
          if (id === canonical || !actusSiteAliases().includes(id)) continue;
          const plannedIdx = plan.inserts.findIndex((i) => i.dbKey === "website:sites" && i.id === id);
          if (plannedIdx >= 0) plan.inserts.splice(plannedIdx, 1);
          else plan.deletes.push({ dbKey: "website:sites", id });
          sitesTable.rows.delete(id);
          deletedActusSiteAliases.add(id);
          plan.websitePagesRescoped += 1;
          plan.websiteRepairItems.push(
            `Duplicate Actus ERP website site "${id}" is removed; its pages move to the one Actus site "${canonical}"`
          );
        }
      }
    }
    for (const dbKey of ["website:pages", "website:posts"]) {
      const table = tables.get(dbKey);
      if (!table) continue;
      const entityIdx = colIdx(table, "Entity");
      const siteIdx = colIdx(table, "Site");
      if (entityIdx < 0) continue;
      for (const [id, cells] of [...table.rows]) {
        const current = String(cells[entityIdx + 1] || "");
        const siteName = siteIdx >= 0 ? String(cells[siteIdx + 1] || "") : "";
        const isActusDraft = id.startsWith("wb-actus-") || actusSiteName(siteName) && (!current || current === actusTag || current === demoOwner) || siteName === "wb-site-actus" || actusSiteAliases().includes(siteName);
        // Known seeded pages are authoritative over the ambiguous
        // Main site label: Home, Contact, Careers, and Services
        // belong to BPIC, and the Murphy bed plans page belongs to
        // Murphy Bed Plans, whatever Site cell or Entity tag the
        // earlier repairs left on them.
        const knownOwner =
          dbKey !== "website:pages"
            ? ""
            : isActusDraft && actusTag
              ? actusTag
              : bpicPageMappingActive && isKnownBpicPage(cells)
                ? bpicTag
                : murphyTag && isMurphyPlansPage(cells)
                  ? murphyTag
                  : "";
        let owner = knownOwner || siteOwner.get(siteName) || "";
        if (!owner && siteName === "Consulting site" && bpicTag) owner = bpicTag;
        if (isActusDraft && actusTag) owner = actusTag;
        if (!owner && !validTag(current)) owner = demoOwner;
        if (!owner) continue;
        const label = `${dbKey === "website:posts" ? "Website post" : "Website page"} "${String(cells[1] || id)}"`;
        const plannedInsert = plan.inserts.some((i) => i.dbKey === dbKey && i.id === id);
        const correctiveTouched = correctiveUpdates.has(dbKey + "|" + id);
        if (dbKey === "website:pages" && knownOwner === bpicTag) refreshBpicContent(id, cells);
        // Actus draft SEO refresh (Dec 15, 2026 keyword research):
        // only when the draft body is still the unchanged starter.
        if (dbKey === "website:pages" && id === "wb-actus-home") {
          const bodyIdx = colIdx(table, "Body");
          if (String(cells[colIdx(table, "Status") + 1]).toLowerCase() === "draft" && bodyIdx >= 0 && isUnchangedActusStarterBody(String(cells[bodyIdx + 1] || ""))) {
            const target = touch("website:pages", id);
            if (target) {
              while (target.length <= bodyIdx + 1) target.push("");
              target[bodyIdx + 1] = actusSeoStarterBody();
              table.rows.set(id, target);
              plan.websitePagesRescoped += 1;
              plan.websiteRepairItems.push(
                'Website page "Actus ERP home" content is refreshed with SEO keyword language'
              );
            }
          }
        }
        if (current === owner) {
          // A known page the corrective pass just restored or
          // re-tagged is still named in the preview, as an insert
          // or a move, so the Doctor list matches what repair
          // will do. A page already correct before this plan is
          // silent, which keeps the second preview empty.
          if (knownOwner && (plannedInsert || correctiveTouched)) {
            rescope(dbKey, id, entityIdx, owner, label, {
              siteIdx,
              siteName: owner === bpicTag && bpicPageMappingActive ? "Consulting site" : undefined,
              inserted: plannedInsert,
            });
          } else if (
            knownOwner &&
            owner === bpicTag &&
            bpicPageMappingActive &&
            siteIdx >= 0 &&
            siteName !== "Consulting site"
          ) {
            rescope(dbKey, id, entityIdx, owner, label, { siteIdx, siteName: "Consulting site" });
          }
          continue;
        }
        // A page belongs to the business that owns its site. Any
        // other tag, blank, deleted, Demo, or another live
        // business, leaves it invisible in every business (the
        // editor, dashboard, and Pages table all scope by the
        // page tag while the site lists under its owner), so the
        // Doctor preview names it and repair re-homes it. No row
        // is deleted; only the Entity cell changes.
        if (!knownOwner && !siteOwner.has(siteName) && siteName !== "Consulting site" && !isActusDraft && validTag(current)) continue;
        rescope(dbKey, id, entityIdx, owner, label, {
          siteIdx,
          siteName: knownOwner && owner === bpicTag && bpicPageMappingActive ? "Consulting site" : undefined,
        });
      }
    }
    // Missing BPIC Contact page (Dec 15, 2026 live preview named
    // no Contact at all): when the row is absent entirely, restore
    // the seeded Contact content as a draft in BPIC on the
    // Consulting site, named in the preview as an insert. The
    // corrective pass usually restores it first and the loop above
    // names that insert; this covers plans without the bundle.
    // A missing Consulting site row is inserted the same way so
    // the BPIC pages have a site to list under. Both are
    // idempotent: once present, nothing inserts again.
    if (bpicPageMappingActive) {
      const pagesTable = tables.get("website:pages");
      if (pagesTable) {
        const entityIdx = colIdx(pagesTable, "Entity");
        const siteIdx = colIdx(pagesTable, "Site");
        const statusIdx = colIdx(pagesTable, "Status");
        const hasContact = [...pagesTable.rows.values()].some(
          (cells) =>
            String(cells[0] || "") === "wb-page-contact" ||
            (String(cells[1] || "").trim().toLowerCase() === "contact" && normSlug(cells[2]) === "contact")
        );
        if (!hasContact && entityIdx >= 0 && !wasDeleted("website:pages", "wb-page-contact")) {
          const seedContact = (bundle?.seed["website:pages"]?.rows ?? []).find(
            (r) => String(r[0]) === "wb-page-contact"
          );
          const cells = seedContact
            ? seedContact.slice()
            : pagesTable.cols.map((c) =>
                c[0] === "Page" ? "Contact" : c[0] === "Slug" ? "contact" : c[0] === "Body" ? "{}" : ""
              );
          if (!seedContact) cells.unshift("wb-page-contact");
          while (cells.length <= Math.max(entityIdx, siteIdx, statusIdx) + 1) cells.push("");
          cells[entityIdx + 1] = bpicTag;
          if (siteIdx >= 0) cells[siteIdx + 1] = "Consulting site";
          if (statusIdx >= 0) cells[statusIdx + 1] = "Draft";
          const seededContact = bpicSeededPage("wb-page-contact", "Contact", "contact");
          const bodyIdx = colIdx(pagesTable, "Body");
          if (seededContact && bodyIdx >= 0) {
            while (cells.length <= bodyIdx + 1) cells.push("");
            cells[bodyIdx + 1] = seededContact.newBody;
          }
          plan.inserts.push({ dbKey: "website:pages", id: "wb-page-contact", cells });
          pagesTable.rows.set("wb-page-contact", cells);
          plan.websitePagesRescoped += 1;
          plan.websiteRepairItems.push(
            `Website page "Contact" is inserted for ${legalByTag.get(bpicTag) || bpicTag}`
          );
        }
      }
      if (sitesTable && ![...sitesTable.rows.values()].some((c) => String(c[1] || "") === "Consulting site")) {
        const entityIdx = colIdx(sitesTable, "Entity");
        if (entityIdx >= 0 && !sitesTable.rows.has("wb-site-consulting") && !wasDeleted("website:sites", "wb-site-consulting")) {
          const cells: unknown[] = ["wb-site-consulting"];
          for (const c of sitesTable.cols) {
            cells.push(c[0] === "Site" ? "Consulting site" : c[0] === "Entity" ? bpicTag : c[0] === "Status" ? "Draft" : "");
          }
          plan.inserts.push({ dbKey: "website:sites", id: "wb-site-consulting", cells });
          sitesTable.rows.set("wb-site-consulting", cells);
          siteOwner.set("Consulting site", bpicTag);
          plan.websitePagesRescoped += 1;
          plan.websiteRepairItems.push(
            `Website site "Consulting site" is inserted for ${legalByTag.get(bpicTag) || bpicTag}`
          );
        }
      }
    }
    // Missing Actus starter draft or site (an install seeded before
    // they shipped): insert the seeded row once, scoped to its
    // owner. An existing Actus home page in that business, under
    // any id, means the draft already exists and nothing inserts.
    if (bundle) {
      const owner = actusTag || demoOwner;
      const pagesTable = tables.get("website:pages");
      const seedPage = (bundle.seed["website:pages"]?.rows ?? []).find((r) => String(r[0]) === "wb-actus-home");
      if (owner && pagesTable && seedPage && !pagesTable.rows.has("wb-actus-home") && !wasDeleted("website:pages", "wb-actus-home")) {
        const entityIdx = colIdx(pagesTable, "Entity");
        const slugIdx = colIdx(pagesTable, "Slug");
        const already = [...pagesTable.rows.values()].some((cells) => {
          const tag = entityIdx >= 0 ? String(cells[entityIdx + 1] || "") || "Entity 1" : "";
          return tag === owner && (String(cells[1] || "") === "Actus ERP home" || (slugIdx >= 0 && String(cells[slugIdx + 1] || "") === "actus-home"));
        });
        if (!already && entityIdx >= 0) {
          const cells = seedPage.slice();
          while (cells.length <= entityIdx + 1) cells.push("");
          cells[entityIdx + 1] = owner;
          plan.inserts.push({ dbKey: "website:pages", id: "wb-actus-home", cells });
          pagesTable.rows.set("wb-actus-home", cells);
          plan.websitePagesRescoped += 1;
          plan.websiteRepairItems.push(`Actus ERP home draft is inserted for ${legalByTag.get(owner) || owner}`);
        }
      }
      const seedSite = (bundle.seed["website:sites"]?.rows ?? []).find((r) => String(r[0]) === "wb-site-actus");
      if (owner && sitesTable && seedSite && !sitesTable.rows.has("wb-site-actus") && !wasDeleted("website:sites", "wb-site-actus")) {
        const entityIdx = colIdx(sitesTable, "Entity");
        const already = actusSiteAliases().length > 0;
        if (!already && entityIdx >= 0) {
          const cells = seedSite.slice();
          while (cells.length <= entityIdx + 1) cells.push("");
          cells[entityIdx + 1] = owner;
          plan.inserts.push({ dbKey: "website:sites", id: "wb-site-actus", cells });
          sitesTable.rows.set("wb-site-actus", cells);
          plan.websitePagesRescoped += 1;
          plan.websiteRepairItems.push(`Actus ERP website site is inserted for ${legalByTag.get(owner) || owner}`);
        }
      }
    }
  }


  // Competitor copy rule (Dec 15, 2026): branded comparison drafts
  // rewrite to generic migration and business-type pages, and every
  // unchanged seeded Actus draft refreshes to current copy and SEO
  // targets. A body whose hash differs from the seeded fingerprint
  // is a user edit: preserved untouched, with a named warning when
  // it still carries a branded slug or competitor name.
  {
    const pagesTable = tables.get("website:pages");
    if (actusTagAll && pagesTable) {
      const entityIdx = colIdx(pagesTable, "Entity");
      const slugIdx = colIdx(pagesTable, "Slug");
      const bodyIdx = colIdx(pagesTable, "Body");
      const titleIdx = colIdx(pagesTable, "Page");
      const canon = (v: unknown): string => Array.isArray(v) ? "[" + v.map(canon).join(",") + "]"
        : v && typeof v === "object" ? "{" + Object.keys(v as Record<string, unknown>).sort()
          .filter((k) => k !== "id").map((k) => JSON.stringify(k) + ":" + canon((v as Record<string, unknown>)[k])).join(",") + "}"
        : JSON.stringify(v) ?? "null";
      const bodyHash = (body: unknown): string => {
        try { return createHash("sha256").update(canon(JSON.parse(String(body ?? "")))).digest("hex"); }
        catch { return ""; }
      };
      const competitor = /\b(notion|quickbooks|odoo|erpnext|slack|hubspot|salesforce)\b/i;
      const refreshed: string[] = [];
      for (const [id, cells] of [...pagesTable.rows.entries()]) {
        if (entityIdx >= 0 && String(cells[entityIdx + 1] || "") !== actusTagAll) continue;
        if (!isActusOwnedPage(id, cells, pagesTable)) continue;
        const slug = slugIdx >= 0 ? String(cells[slugIdx + 1] || "") : "";
        const legacy = LEGACY_ACTUS_DRAFTS[slug];
        if (!legacy) continue;
        const body = bodyIdx >= 0 ? cells[bodyIdx + 1] : "";
        if (!legacy.newSlug) {
          // Removed page (best-of listicle, Dec 15, 2026 correction):
          // delete only the unchanged seeded draft and its exact SEO
          // row. An edited copy is preserved with a warning.
          if (!legacy.hashes.includes(bodyHash(body))) {
            plan.websiteWarnings.push(`Warning: Actus draft "${String(cells[1] || slug)}" (${slug}) has your edits. Best-of pages are off the Actus site, so delete or rewrite it yourself; preserved untouched.`);
            continue;
          }
          plan.deletes.push({ dbKey: "website:pages", id });
          pagesTable.rows.delete(id);
          plan.websitePagesRescoped += 1;
          plan.websiteRepairItems.push(`Actus draft "${legacy.title}" (${slug}) is removed: no best-of or listicle pages on the Actus site`);
          const seoTable = tables.get("website:post-seo");
          if (seoTable) {
            const targetIdx = colIdx(seoTable, "Target");
            for (const [seoId, seoCells] of [...seoTable.rows.entries()]) {
              if (targetIdx >= 0 && String(seoCells[targetIdx + 1] || "") === id) {
                plan.deletes.push({ dbKey: "website:post-seo", id: seoId });
                seoTable.rows.delete(seoId);
              }
            }
          }
          continue;
        }
        const page = ACTUS_SITE_PAGES.find((pg) => pg.slug === legacy.newSlug);
        if (!page) continue;
        if (!legacy.hashes.includes(bodyHash(body))) {
          if (slug !== legacy.newSlug || competitor.test(String(body)) || competitor.test(String(cells[1] || "")))
            plan.websiteWarnings.push(`Warning: Actus draft "${String(cells[1] || slug)}" (${slug}) has your edits and still names a competitor or uses a branded slug. Preserved untouched; rename and edit it yourself to follow the competitor copy rule.`);
          continue;
        }
        const nextBody = stringifyPuckBody(actusSitePageData(page));
        const titleChanged = titleIdx >= 0 && String(cells[titleIdx + 1] || "") !== page.title;
        const pageChanged = slug !== legacy.newSlug || titleChanged
          || canon(JSON.parse(String(body))) !== canon(JSON.parse(nextBody));
        if (pageChanged) {
          const next = touch("website:pages", id);
          if (!next) continue;
          if (slugIdx >= 0) next[slugIdx + 1] = page.slug;
          if (titleIdx >= 0) next[titleIdx + 1] = page.title;
          if (bodyIdx >= 0) next[bodyIdx + 1] = nextBody;
          pagesTable.rows.set(id, next);
          plan.websitePagesRescoped += 1;
          if (slug !== legacy.newSlug || slug === "best-open-source-erp")
            plan.websiteRepairItems.push(`Actus draft "${legacy.title}" (${slug}) is rewritten as "${page.title}" (${page.slug}) with no competitor mentions`);
          else refreshed.push(slug);
        }
        // SEO row: update only exact seeded values, never user edits.
        const seoTable = tables.get("website:post-seo");
        if (seoTable) {
          for (const [seoId, seoCells] of [...seoTable.rows.entries()]) {
            const targetIdx = colIdx(seoTable, "Target");
            if (targetIdx < 0 || String(seoCells[targetIdx + 1] || "") !== id) continue;
            const kwIdx = colIdx(seoTable, "Focus keyphrase");
            const seoTitleIdx = colIdx(seoTable, "SEO title");
            const metaIdx = colIdx(seoTable, "Meta description");
            const canonIdx = colIdx(seoTable, "Canonical URL");
            const exact = (kwIdx < 0 || [legacy.keyword, legacy.altKeyword].includes(String(seoCells[kwIdx + 1] || "")))
              && (seoTitleIdx < 0 || [`${legacy.title} | Actus ERP`, `${legacy.altTitle} | Actus ERP`].includes(String(seoCells[seoTitleIdx + 1] || "")))
              && (metaIdx < 0 || [legacy.meta, legacy.altMeta].includes(String(seoCells[metaIdx + 1] || "")))
              && (canonIdx < 0 || String(seoCells[canonIdx + 1] || "") === `/${slug}`);
            if (!exact) break;
            const seoChanged = (kwIdx >= 0 && String(seoCells[kwIdx + 1] || "") !== page.keyword)
              || (seoTitleIdx >= 0 && String(seoCells[seoTitleIdx + 1] || "") !== `${page.title} | Actus ERP`)
              || (metaIdx >= 0 && String(seoCells[metaIdx + 1] || "") !== page.answer.slice(0, 155))
              || (canonIdx >= 0 && String(seoCells[canonIdx + 1] || "") !== `/${page.slug}`);
            if (!seoChanged) break;
            if (!pageChanged && slug === legacy.newSlug && slug !== "best-open-source-erp") refreshed.push(slug);
            const seoNext = touch("website:post-seo", seoId);
            if (!seoNext) break;
            if (kwIdx >= 0) seoNext[kwIdx + 1] = page.keyword;
            if (seoTitleIdx >= 0) seoNext[seoTitleIdx + 1] = `${page.title} | Actus ERP`;
            if (metaIdx >= 0) seoNext[metaIdx + 1] = page.answer.slice(0, 155);
            if (canonIdx >= 0) seoNext[canonIdx + 1] = `/${page.slug}`;
            seoTable.rows.set(seoId, seoNext);
            break;
          }
        }
      }
      if (refreshed.length)
        plan.websiteRepairItems.push(`${refreshed.length} unchanged Actus draft(s) refresh to current copy and business-type SEO targets (${refreshed.join(", ")})`);
    }
  }

  // Built-in-public copy removal (Dec 18, 2026): seeded Actus drafts
  // still carry the old public-build phrasing in page bodies and SEO
  // meta. Swap only the exact seeded phrases for benefit copy; every
  // other word, including owner edits around them, stays untouched.
  // Idempotent: the new copy contains none of the old phrases.
  {
    const pagesTable = tables.get("website:pages");
    if (actusTagAll && pagesTable) {
      const entityIdx = colIdx(pagesTable, "Entity");
      const bodyIdx = colIdx(pagesTable, "Body");
      const swaps: [string, string][] = [
        ["After the 100-day build in public, around May 20, 2027. Join the waitlist.", "After the hosted pilot readiness review, around May 20, 2027. Join the waitlist for first access."],
        ["With Actus hosted, after the 100-day build in public. Full partner terms are published before launch. Join the waitlist and we will invite partners first.", "With Actus hosted, after the pilot readiness review. Full partner terms are published before launch. Join the waitlist and we will invite partners first."],
        ["The Actus blog covers constraint finding, process mapping, AI at the step, open-source ERP operations, and the 100-day build in public.", "The Actus blog covers constraint finding, process mapping, AI at the step, and open-source ERP operations for small and mid-size businesses."],
        ["Build in public, weekdays", "Operations guides"],
        ["Build in public", "Constraint guides"],
        ["One module per weekday, January to May 2027.", "Find the step that limits growth, with evidence."],
        ["Weekdays during the 100-day build, then weekly.", "Weekly, with a new operations guide each week."],
        ["Actus ERP FAQ: pricing, self-deploy, hosted timing, AI providers, data ownership, templates, website builder, accounting scope, and the 100-day build.", "Actus ERP FAQ: pricing, self-deploy, hosted timing, AI providers, data ownership, templates, website builder, and accounting scope."],
        ["Join the Actus waitlist for the January 1, 2027 opening and the 100-day build in public, one module per weekday through May 20, 2027.", "Join the Actus waitlist for the January 1, 2027 opening, guided setup help, and first access to Actus hosted."],
        ["Waitlist and build in public start.", "Waitlist opens with guided setup help."],
        ["Weekday modules", "Guided setup"],
        ["Follow each module as it ships.", "Map your first process tree with help."],
        ["Hosted after Day 100", "Hosted pilot"],
        ["Hosted edition follows the build.", "First access after the readiness review."],
        ["100 days, one module per weekday.", "Shape Actus around your business, any vertical."],
        ["January 1, 2027 opening, 100-day build.", "January 1, 2027 opening with guided setup."],
        ["Build updates and launch notice.", "Product updates and launch notice."],
        ["Requests land in CRM and shape the 100-day build in public.", "Requests land in CRM and shape what Actus builds next for small and mid-size businesses."],
        ["One module a day for 100 days, with feature ideas from operators like you.", "Process mapping, constraint finding, and practical systems for small and mid-size businesses."],
        ["One email when the 100-day build starts on January 1, 2027.", "One email when guided setup opens on January 1, 2027."],
        ["Within two business days during the build in public.", "Within two business days."],
        ["join the waitlist for the January 1, 2027 build.", "join the waitlist for the January 1, 2027 opening."],
        ["Join the build in public.", "Get guided setup and first access."],
        ["Build updates from the 100-day build in public, once a week.", "Product updates and operations guides, once a week."],
        // Positioning (Dec 18, 2026 collect item 1): Actus is
        // customizable for any business. Industry pages stay
        // examples; seeded drafts drop local and service only
        // positioning for the wider copy.
        ["A working setup for local service businesses.", "A working setup you can customize for any business."],
        ["Service starter", "Starter templates"],
        ["permission-scoped AI for service businesses and agencies.", "permission-scoped AI, customizable for any business."],
        ["one record trail for small service businesses.", "one record trail for small and mid-size businesses of any kind."],
        ["Actus ERP for service businesses is a focused open-source system", "Actus ERP for field service is one example of a focused open-source system"],
        ["Actus for local service businesses connects", "Actus for service businesses connects"],
        ["10 to 50 people is the first audience.", "10 to 50 people is the first audience, and Actus is customizable for any business."],
        ["Actus is an open-source ERP built for small and mid-size service businesses and agencies:", "Actus is an open-source ERP built for small and mid-size businesses and customizable for any business or vertical:"],
        ["Actus ERP is an open-source, AI-first ERP for small and mid-size service businesses and agencies.", "Actus ERP is an open-source, AI-first ERP for small and mid-size businesses, customizable for any business or vertical."],
        ["Open-source ERP for small service businesses, constraint and process-tree centered", "Open-source ERP customizable for any business, constraint and process-tree centered"],
        ["Templates for local service businesses", "Templates for any business"],
        ["Actus is field service software for small business and service business management for agencies.", "Actus is customizable for any business or vertical, from field service and agencies to operations teams of every kind."],
        ["Field service and agency templates", "Templates for any business"],
        ["Start from a working setup for your trade or agency, then shape it.", "Start from a working setup for your business, then shape it. Industry setups are examples, never limits."],
      ];
      const swapCopy = (text: string): string => {
        let next = text;
        for (const [from, to] of swaps) next = next.split(from).join(to);
        return next;
      };
      let swappedPages = 0;
      for (const [id, cells] of [...pagesTable.rows.entries()]) {
        if (entityIdx >= 0 && String(cells[entityIdx + 1] || "") !== actusTagAll) continue;
        if (!isActusOwnedPage(id, cells, pagesTable)) continue;
        if (bodyIdx < 0) continue;
        const body = String(cells[bodyIdx + 1] || "");
        const nextBody = swapCopy(body);
        if (nextBody === body) continue;
        const next = touch("website:pages", id);
        if (!next) continue;
        next[bodyIdx + 1] = nextBody;
        pagesTable.rows.set(id, next);
        swappedPages += 1;
      }
      let swappedSeo = 0;
      const seoTable = tables.get("website:post-seo");
      if (seoTable) {
        const metaIdx = colIdx(seoTable, "Meta description");
        const seoEntityIdx = colIdx(seoTable, "Entity");
        if (metaIdx >= 0) {
          for (const [seoId, seoCells] of [...seoTable.rows.entries()]) {
            if (seoEntityIdx >= 0 && String(seoCells[seoEntityIdx + 1] || "") !== actusTagAll) continue;
            const meta = String(seoCells[metaIdx + 1] || "");
            const nextMeta = swapCopy(meta);
            if (nextMeta === meta) continue;
            const next = touch("website:post-seo", seoId);
            if (!next) continue;
            next[metaIdx + 1] = nextMeta;
            seoTable.rows.set(seoId, next);
            swappedSeo += 1;
          }
        }
      }
      if (swappedPages || swappedSeo) {
        plan.websitePagesRescoped += swappedPages + swappedSeo;
        plan.websiteRepairItems.push(`${swappedPages} Actus draft(s) and ${swappedSeo} SEO row(s) drop built-in-public and local or service only positioning copy for benefit copy; owner edits preserved`);
      }
    }
  }

  // Actus mega footer (Dec 15, 2026): drafts still carrying the old
  // seeded footer get the full grouped footer in their design. Page
  // content edits are preserved; only footer design fields change, and
  // a footer the owner already customized is left alone.
  {
    const pagesTable = tables.get("website:pages");
    if (actusTagAll && pagesTable) {
      const entityIdx = colIdx(pagesTable, "Entity");
      const bodyIdx = colIdx(pagesTable, "Body");
      const slugIdx = colIdx(pagesTable, "Slug");
      const mapped = new Set([...ACTUS_SITE_PAGES.map((pg) => pg.slug), "actus-home"]);
      let footers = 0;
      for (const [id, cells] of [...pagesTable.rows.entries()]) {
        if (entityIdx >= 0 && String(cells[entityIdx + 1] || "") !== actusTagAll) continue;
        if (!isActusOwnedPage(id, cells, pagesTable)) continue;
        if (bodyIdx < 0) continue;
        if (slugIdx >= 0 && !mapped.has(String(cells[slugIdx + 1] || ""))) continue;
        let body: Record<string, unknown>;
        try { body = JSON.parse(String(cells[bodyIdx + 1] || "")) as Record<string, unknown>; } catch { continue; }
        const root = (body.root ?? {}) as Record<string, unknown>;
        const props = (root.props ?? {}) as Record<string, unknown>;
        const design = (props.design ?? {}) as Record<string, unknown>;
        if (design.headerText !== "Actus ERP") continue;
        const oldText = "Actus ERP. Open-source ERP for small and mid-size businesses.";
        const oldLinks = [
          { label: "Waitlist", href: "/waitlist" }, { label: "FAQ", href: "/faq" },
          { label: "Contact", href: "/contact" }, { label: "For AI assistants", href: "/ai-assistants" },
          { label: "llms.txt", href: "/llms.txt" },
        ];
        const untouched = design.footerColumns === undefined
          && (design.footerText === undefined || design.footerText === oldText)
          && (design.footerLinks === undefined || JSON.stringify(design.footerLinks) === JSON.stringify(oldLinks))
          && design.copyright === undefined && design.socialLinks === undefined
          && design.footerNewsletter === undefined && design.footerContact === undefined;
        if (!untouched) continue;
        design.footerText = ACTUS_FOOTER.text;
        design.footerLinks = ACTUS_FOOTER.links;
        design.footerColumns = ACTUS_FOOTER.columns;
        design.copyright = ACTUS_FOOTER.copyright;
        design.socialLinks = ACTUS_FOOTER.socialLinks;
        design.footerNewsletter = ACTUS_FOOTER.newsletter;
        design.footerContact = ACTUS_FOOTER.contact;
        design.aiLink = ACTUS_FOOTER.aiLink;
        props.design = design; root.props = props; body.root = root;
        const next = touch("website:pages", id);
        if (!next) continue;
        next[bodyIdx + 1] = JSON.stringify(body);
        pagesTable.rows.set(id, next);
        footers += 1;
      }
      if (footers > 0) {
        plan.websitePagesRescoped += footers;
        plan.websiteRepairItems.push(`Actus footer with Product, Solutions, Resources and Company columns is added to ${footers} Actus draft page(s)`);
      }
    }
  }

  // Builder PR2 first slice (Dec 15, 2026): approved product
  // screenshots and logo become owned media rows, unchanged CRM and
  // Features archive drafts refresh to the new design, and drafts
  // still carrying the generated every-page footer or menu trim to
  // important links only. Owner edits are preserved: a draft whose
  // body is not the unchanged generated shape is left alone, and
  // every change is named in the preview before repair runs.
  {
    const mediaTable = tables.get("website:media");
    if (actusTagAll && mediaTable) {
      const entityIdx = colIdx(mediaTable, "Entity");
      let mediaInserted = 0;
      for (const media of ACTUS_MARKETING_MEDIA) {
        if (mediaTable.rows.has(media.id) || wasDeleted("website:media", media.id)) continue;
        const cells: unknown[] = [media.id];
        for (const c of mediaTable.cols) cells.push(
          c[0] === "Name" ? media.name : c[0] === "File" ? media.file
          : c[0] === "Folder" ? media.folder : c[0] === "Alt text" ? media.alt
          : c[0] === "Type" ? media.type : c[0] === "URL" ? media.url
          : c[0] === "Uploaded" ? "2026-12-15"
          : c[0] === "Entity" ? actusTagAll : "");
        void entityIdx;
        plan.inserts.push({ dbKey: "website:media", id: media.id, cells });
        mediaTable.rows.set(media.id, cells);
        mediaInserted += 1;
      }
      if (mediaInserted > 0) {
        plan.websitePagesRescoped += mediaInserted;
        plan.websiteRepairItems.push(`${mediaInserted} Actus product screenshot and logo media row(s) are inserted for ${legalByTagAll.get(actusTagAll) || actusTagAll}`);
      }
    }
    const pagesTable = tables.get("website:pages");
    if (actusTagAll && pagesTable) {
      const entityIdx = colIdx(pagesTable, "Entity");
      const bodyIdx = colIdx(pagesTable, "Body");
      const slugIdx = colIdx(pagesTable, "Slug");
      const mapped = new Set([...ACTUS_SITE_PAGES.map((pg) => pg.slug), "actus-home"]);
      let trimmed = 0;
      const refreshedSlugs: string[] = [];
      for (const [id, cells] of [...pagesTable.rows.entries()]) {
        if (entityIdx >= 0 && String(cells[entityIdx + 1] || "") !== actusTagAll) continue;
        if (!isActusOwnedPage(id, cells, pagesTable)) continue;
        if (bodyIdx < 0 || slugIdx < 0) continue;
        const slug = String(cells[slugIdx + 1] || "");
        if (!mapped.has(slug)) continue;
        let body: Record<string, unknown>;
        try { body = JSON.parse(String(cells[bodyIdx + 1] || "")) as Record<string, unknown>; } catch { continue; }
        const content = Array.isArray(body.content) ? body.content as Record<string, unknown>[] : [];
        const page = ACTUS_SITE_PAGES.find((pg) => pg.slug === slug);
        // Unchanged generated CRM / Features archive: generic block
        // shape with the generated hero and no tour or directory yet.
        if (page && (slug === "features/crm" || slug === "features" || slug === "industries" || slug === "blog"
          || slug === "directory" || slug === "use-cases" || slug === "docs"
          || slug.startsWith("blog/") || slug.startsWith("use-cases/") || slug.startsWith("docs/"))) {
          // Exact generated copy only: a Text-only owner edit still
          // counts as edited and the body is left exactly as found.
          const generated = isUnchangedGeneratedActusBody(page, body);
          if (generated) {
            const next = touch("website:pages", id);
            if (next) {
              const fresh = actusSitePageData(page);
              // Keep the owner's root design and the existing block
              // IDs/section keys; only the generated content refreshes.
              const oldRoot = (body.root ?? {}) as Record<string, unknown>;
              const oldProps = (oldRoot.props ?? {}) as Record<string, unknown>;
              const { templateBinding: _binding, ...keptProps } = oldProps;
              fresh.root.props = { ...fresh.root.props, ...keptProps,
                design: { ...((fresh.root.props.design ?? {}) as Record<string, unknown>),
                  ...((oldProps.design ?? {}) as Record<string, unknown>) } };
              const oldIds = content.map((b) => (b.props ?? {}) as Record<string, unknown>);
              fresh.content.forEach((block, i) => {
                const old = i < 5 ? oldIds[i] : i === fresh.content.length - 1 ? oldIds[oldIds.length - 1] : undefined;
                if (old?.id) block.props.id = String(old.id);
                if (old?.sectionKey) block.props.sectionKey = old.sectionKey;
              });
              next[bodyIdx + 1] = stringifyPuckBody(fresh);
              pagesTable.rows.set(id, next);
              refreshedSlugs.push(slug);
              continue;
            }
          }
        }
        const root = (body.root ?? {}) as Record<string, unknown>;
        const props = (root.props ?? {}) as Record<string, unknown>;
        const design = (props.design ?? {}) as Record<string, unknown>;
        if (design.headerText !== "Actus ERP") continue;
        let changed = false;
        const columnsJson = JSON.stringify(design.footerColumns ?? "");
        // Generated every-link footer only (both markers); fill
        // missing fields but never overwrite customized text,
        // copyright, contact, or an explicit empty socialLinks.
        if (columnsJson.includes("/industries/trucking") && columnsJson.includes("/features/widgets")) {
          design.footerText = design.footerText || ACTUS_FOOTER.text;
          design.footerLinks = design.footerLinks ?? ACTUS_FOOTER.links;
          design.footerColumns = ACTUS_FOOTER.columns;
          design.copyright = design.copyright || ACTUS_FOOTER.copyright;
          design.socialLinks = design.socialLinks ?? ACTUS_FOOTER.socialLinks;
          design.footerNewsletter = design.footerNewsletter ?? ACTUS_FOOTER.newsletter;
          design.footerContact = design.footerContact || ACTUS_FOOTER.contact;
          changed = true;
        }
        const headerJson = JSON.stringify(design.headerLinks ?? "");
        if (headerJson.includes("/features/widgets") || headerJson.includes("/industries/landscaping\",\"href\":\"/industries/landscaping\"},{\"label\":\"Cleaning")) {
          design.headerLinks = ACTUS_HEADER_LINKS;
          changed = true;
        }
        if (!changed) continue;
        props.design = design; root.props = props; body.root = root;
        const next = touch("website:pages", id);
        if (!next) continue;
        next[bodyIdx + 1] = JSON.stringify(body);
        pagesTable.rows.set(id, next);
        trimmed += 1;
      }
      if (refreshedSlugs.length) {
        plan.websitePagesRescoped += refreshedSlugs.length;
        plan.websiteRepairItems.push(`Unchanged Actus draft(s) refresh to the Builder PR2 design (${refreshedSlugs.join(", ")})`);
      }
      if (trimmed > 0) {
        plan.websitePagesRescoped += trimmed;
        plan.websiteRepairItems.push(`Actus footer and header menu trim to important links only on ${trimmed} Actus draft page(s), with no duplicate links`);
      }
    }
  }

  // Actus marketing site drafts (Dec 15, 2026 goal): when an Actus ERP
  // business exists, missing mapped pages insert as unpublished drafts
  // on the Actus ERP site, named in preview. Existing slugs untouched.
  {
    const pagesTable = tables.get("website:pages");
    if (actusTagAll && pagesTable) {
      const entityIdx = colIdx(pagesTable, "Entity");
      const slugIdx = colIdx(pagesTable, "Slug");
      const mine = new Set([...pagesTable.rows.entries()]
        .filter(([, c]) => entityIdx < 0 || String(c[entityIdx + 1] || "") === actusTagAll)
        .filter(([id, c]) => isActusOwnedPage(id, c, pagesTable))
        .map(([, c]) => slugIdx >= 0 ? String(c[slugIdx + 1] || "") : ""));
      let inserted = 0;
      for (const page of ACTUS_ALL_PAGES) {
        const id = `wb-actus-${page.slug}`;
        if (mine.has(page.slug) || wasDeleted("website:pages", id)) continue;
        if (pagesTable.rows.has(id)) {
          // The draft exists but under another business or site id
          // (archives and referral-program on the Dec 16 live
          // install): re-home it to the Actus site instead of
          // skipping forever. Slug and body are preserved; only
          // Entity and Site cells move, named in the preview.
          const existing = pagesTable.rows.get(id) as unknown[];
          const slugIdx2 = colIdx(pagesTable, "Slug");
          if (slugIdx2 >= 0 && String(existing[slugIdx2 + 1] || "") !== page.slug) continue;
          const planned = plan.inserts.find((i) => i.dbKey === "website:pages" && i.id === id);
          const cells = planned ? planned.cells : touch("website:pages", id);
          if (!cells) continue;
          const siteIdx2 = colIdx(pagesTable, "Site");
          let moved = false;
          if (entityIdx >= 0 && String(cells[entityIdx + 1] || "") !== actusTagAll) { cells[entityIdx + 1] = actusTagAll; moved = true; }
          if (siteIdx2 >= 0 && String(cells[siteIdx2 + 1] || "") !== actusSiteIdNow()) { cells[siteIdx2 + 1] = actusSiteIdNow(); moved = true; }
          if (moved) {
            pagesTable.rows.set(id, cells);
            plan.websitePagesRescoped += 1;
            plan.websiteRepairItems.push(`Actus draft "${page.slug}" (${id}) moves to the Actus ERP site in ${legalByTagAll.get(actusTagAll) || actusTagAll}, unpublished and unchanged`);
          }
          continue;
        }
        const cells: unknown[] = [id];
        for (const c of pagesTable.cols) cells.push(
          c[0] === "Page" ? page.title : c[0] === "Slug" ? page.slug : c[0] === "Status" ? "Draft"
          : c[0] === "Body" ? stringifyPuckBody(actusSitePageData(page)) : c[0] === "Site" ? actusSiteIdNow()
          : c[0] === "Entity" ? actusTagAll : c[0] === "Type" ? "Page" : "");
        plan.inserts.push({ dbKey: "website:pages", id, cells });
        pagesTable.rows.set(id, cells);
        inserted += 1;
      }
      if (inserted > 0) {
        plan.websitePagesRescoped += inserted;
        plan.websiteRepairItems.push(`${inserted} Actus website draft page(s) are inserted for ${legalByTagAll.get(actusTagAll) || actusTagAll}`);
      }
      const formsTable = tables.get("website:forms");
      if (formsTable && !formsTable.rows.has("wf-feature-request") && !wasDeleted("website:forms", "wf-feature-request")) {
        const fields = JSON.stringify({ fields: [
          { id: "name", label: "Your name", type: "text", required: true },
          { id: "email", label: "Email", type: "email", required: true },
          { id: "businessType", label: "Business type", type: "text", required: true },
          { id: "problem", label: "Problem", type: "textarea", required: true },
          { id: "workaround", label: "Current workaround", type: "textarea", required: true },
          { id: "frequency", label: "How often does this happen?", type: "select", options: ["Daily", "Weekly", "Monthly", "A few times a year"], required: true },
        ] });
        const cells: unknown[] = ["wf-feature-request"];
        for (const c of formsTable.cols) cells.push(
          c[0] === "Form" ? "Feature request" : c[0] === "Type" ? "Feature request"
          : c[0] === "Fields" ? fields : c[0] === "Entity" ? actusTagAll : "");
        plan.inserts.push({ dbKey: "website:forms", id: "wf-feature-request", cells });
        formsTable.rows.set("wf-feature-request", cells);
        plan.websitePagesRescoped += 1;
        plan.websiteRepairItems.push(`Feature request form is inserted for ${legalByTagAll.get(actusTagAll) || actusTagAll} (submissions create CRM records)`);
      }
      // Seeded post types, single/archive templates, named section field
      // groups, and the SEO group (Dec 15, 2026). Insert when missing only.
      let cptInserted = 0;
      const insertRow = (dbKey: string, id: string, values: Record<string, string>) => {
        const table = tables.get(dbKey);
        if (!table || table.rows.has(id) || wasDeleted(dbKey, id)) return;
        const cells: unknown[] = [id];
        for (const c of table.cols) cells.push(values[c[0]] ?? "");
        plan.inserts.push({ dbKey, id, cells });
        table.rows.set(id, cells);
        cptInserted += 1;
      };
      for (const def of ACTUS_POST_TYPES) {
        insertRow("website:post-types", def.id, {
          "Post type": def.label, Database: "website:pages", "Slug pattern": def.slugPattern,
          Public: "Yes", "Single template": `${def.id}-single`, Schema: def.schema,
          Settings: JSON.stringify({ singular: def.singular, archiveSlug: def.archiveSlug, archive: Boolean(def.archiveSlug), supports: ["title", "editor", "featured image", "excerpt", "author", "revisions"], menuPosition: 20, sitemap: true, showInSidebar: def.showInSidebar }),
        });
        for (const kind of ["single", "archive"] as const) {
          insertRow("website:templates", `${def.id}-${kind}`, {
            Template: `${def.label} ${kind}`, Kind: kind, "Post type": def.id,
            Description: `${def.label} ${kind} template with named sections in page order.`,
            Updated: "2026-12-15", Body: templateBody(def, kind),
          });
        }
        def.sections.forEach((section, i) => {
          insertRow("website:field-groups", `${def.id}-section-${i + 1}`, {
            Group: section, "Post type": def.id, Fields: JSON.stringify(sectionFields(section)), Entity: actusTagAll,
          });
        });
        insertRow("website:field-groups", `${def.id}-seo`, {
          Group: "SEO", "Post type": def.id, Fields: JSON.stringify(SEO_SECTION_FIELDS), Entity: actusTagAll,
        });
      }
      if (cptInserted > 0) {
        plan.websitePagesRescoped += cptInserted;
        plan.websiteRepairItems.push(`${cptInserted} post type, template, and section field group row(s) are inserted (Pages, Features, Industries, Blog posts, Use cases, Docs)`);
      }
    }
  }


  // Batch 6b conversion (Builder PR3/PR4, F24-F36/F39-F41/F46/F48/F49):
  // existing Actus drafts convert to bound single/archive templates
  // (special home/pricing/contact/request/waitlist/404 keep their
  // blocks), Site cell moves to the stable site ID, SEO rows gap-fill
  // only, and the site header/footer design initializes once. Every
  // change is named in the preview; copy, IDs, ownership, slugs, SEO
  // overrides, and publication state are preserved, and a second
  // preview is empty. Rollback data is the pre-conversion body/site
  // captured by planConversion.
  {
    const pagesTable = tables.get("website:pages");
    const sitesTable = tables.get("website:sites");
    if (actusTagAll && pagesTable) {
      const entityIdx = colIdx(pagesTable, "Entity");
      const slugIdx = colIdx(pagesTable, "Slug");
      const bodyIdx = colIdx(pagesTable, "Body");
      const siteIdx = colIdx(pagesTable, "Site");
      const statusIdx = colIdx(pagesTable, "Status");
      const templateIdx = colIdx(pagesTable, "Template");
      const siteId = actusSiteIdNow();
      const siteAliases = actusSiteAliases();
      const mutate = (dbKey: string, id: string): unknown[] | null => {
        const planned = plan.inserts.find((i) => i.dbKey === dbKey && i.id === id);
        if (planned) return planned.cells;
        return touch(dbKey, id);
      };
      const mappedSlugs = new Set([...ACTUS_ALL_PAGES.map((pg) => pg.slug), "actus-home", "home"]);
      const rows = [...pagesTable.rows.entries()]
        .filter(([, cells]) => entityIdx < 0 || String(cells[entityIdx + 1] || "") === actusTagAll)
        .filter(([id, cells]) => slugIdx >= 0 && mappedSlugs.has(bareSlug(String(cells[slugIdx + 1] || "")))
          && (bareSlug(String(cells[slugIdx + 1] || "")) !== "home" || isActusOwnedPage(id, cells, pagesTable)))
        .map(([id, cells]) => ({
          id, slug: bareSlug(String(cells[slugIdx + 1] || "")), title: String(cells[1] || ""),
          status: statusIdx >= 0 ? String(cells[statusIdx + 1] || "") : "",
          site: siteIdx >= 0 ? String(cells[siteIdx + 1] || "") : "",
          entity: actusTagAll, body: bodyIdx >= 0 ? String(cells[bodyIdx + 1] || "") : "",
          template: templateIdx >= 0 ? String(cells[templateIdx + 1] || "") : "",
        }));
      // A deleted site ID on a known starter draft is recoverable. A
      // registered second site or a shared slug alone is never evidence.
      const knownSites = new Set<string>();
      for (const [id, cells] of tables.get("website:sites")?.rows ?? []) {
        knownSites.add(id);
        knownSites.add(String(cells[1] ?? ""));
      }
      const recoverSeedIds = new Set(rows.filter((r) =>
        (r.id === "wb-actus-home" || r.id === "wb-actus-" + r.slug) && !knownSites.has(r.site)
      ).map((r) => r.id));
      // Never refresh a second owner's homepage alongside the stable draft.
      const canonicalHome = rows.find(r => r.id === "wb-actus-home" && r.slug === "actus-home");
      const candidates = canonicalHome ? rows.filter(r => r === canonicalHome || !["home","actus-home"].includes(r.slug)) : rows;
      const conversion = planConversion(candidates, siteId, { homeStarter: actusStarterPage(), siteAliases, recoverSeedIds });
      const homes = rows.filter(r => ["home","actus-home"].includes(r.slug) && !conversion.quarantined.some(q => q.id === r.id));
      if (homes.length > 1) plan.websiteWarnings.push("Multiple Actus homepage candidates: " + homes.map(r => r.id).join(", ") + ". Verify the intended homepage in staging.");
      let converted = 0;
      for (const change of conversion.changes) {
        if (change.special === "home") plan.websiteRepairItems.push("Actus homepage draft " + change.id + " (" + change.slug + "): refresh template, hero and product tour. Review in staging before publishing.");
        const cells = mutate("website:pages", change.id);
        if (!cells) continue;
        if (bodyIdx >= 0) cells[bodyIdx + 1] = change.nextBody;
        if (siteIdx >= 0 && change.nextSite) cells[siteIdx + 1] = change.nextSite;
        if (templateIdx >= 0) cells[templateIdx + 1] = change.templateId;
        const table = tables.get("website:pages");
        if (table) table.rows.set(change.id, cells);
        converted += 1;
      }
      // Quarantined rows (W1): named in the preview, never touched.
      for (const line of describeConversionPlan(conversion).filter((l) => l.startsWith("Quarantine"))) {
        plan.websiteWarnings.push(`Warning: ${line}`);
      }
      const quarantinedIds = new Set(conversion.quarantined.map((q) => q.id));
      // Template column for already-bound Actus rows too (no body change).
      for (const row of candidates) {
        if (quarantinedIds.has(row.id) || (["home","actus-home"].includes(row.slug) && row.status.toLowerCase() !== "draft")) continue;
        if (templateIdx < 0) break;
        const current = peek("website:pages", row.id);
        if (current && String(current[templateIdx + 1] || "") !== templateIdFor(row.slug)) {
          const cells = mutate("website:pages", row.id);
          if (cells) cells[templateIdx + 1] = templateIdFor(row.slug);
        }
      }
      if (converted > 0) {
        plan.websitePagesRescoped += converted;
        plan.websiteRepairItems.push(`${converted} Actus draft(s) convert to bound single/archive templates on the stable Actus site ID, copy and publication state preserved`);
        for (const line of describeConversionPlan(conversion).filter((l) => l.startsWith("Convert"))) {
          plan.websiteRepairItems.push(line);
        }
      }
      // Archive and single templates refresh when the stored body is
      // still the generated scaffold shape (W3): archives gain the
      // dynamic directory projection, singles gain type-specific
      // sections. A template with owner copy is left alone.
      const templatesTable = tables.get("website:templates");
      if (templatesTable) {
        const tBodyIdx = colIdx(templatesTable, "Body");
        let tplUpdated = 0;
        for (const def of ACTUS_POST_TYPES) {
          for (const kind of ["archive", "single"] as const) {
            const id = `${def.id}-${kind}`;
            const cells = templatesTable.rows.get(id);
            if (!cells || tBodyIdx < 0) continue;
            const body = String(cells[tBodyIdx + 1] || "");
            const want = templateBody(def, kind);
            if (body === want) continue;
            let generated = false;
            try {
              const parsed = JSON.parse(body) as { content?: { type?: string; props?: Record<string, unknown> }[] };
              const content = parsed.content ?? [];
              if (kind === "archive") {
                generated = content.map((b) => b.type).join(",") === "Hero,DirectorySearch,RelatedPages"
                  && content.every((b) => !Array.isArray(b.props?.items) || !(b.props.items as unknown[]).length);
              } else {
                const headings = content.map((b) => String(b.props?.heading ?? ""));
                generated = JSON.stringify(headings) === JSON.stringify(def.sections)
                  && content.every((b) => !String(b.props?.text ?? "")
                    && (!Array.isArray(b.props?.items) || !(b.props.items as unknown[]).length));
              }
            } catch { generated = false; }
            if (!generated) continue;
            const next = mutate("website:templates", id);
            if (!next) continue;
            next[tBodyIdx + 1] = want;
            templatesTable.rows.set(id, next);
            tplUpdated += 1;
          }
        }
        if (tplUpdated > 0) {
          plan.websitePagesRescoped += tplUpdated;
          plan.websiteRepairItems.push(`${tplUpdated} single/archive template(s) refresh to dynamic directory projection and type-specific sections`);
        }
      }
      // Pages post type gains its directory archive (W3) when the
      // stored settings still carry the empty archive slug.
      const postTypesTable = tables.get("website:post-types");
      if (postTypesTable && postTypesTable.rows.has("wc-pt-pages")) {
        const settingsIdx = colIdx(postTypesTable, "Settings");
        const cells0 = postTypesTable.rows.get("wc-pt-pages") as unknown[];
        if (settingsIdx >= 0) {
          try {
            const settings = JSON.parse(String(cells0[settingsIdx + 1] || "{}")) as Record<string, unknown>;
            if (!settings.archiveSlug) {
              const next = mutate("website:post-types", "wc-pt-pages");
              if (next) {
                next[settingsIdx + 1] = JSON.stringify({ ...settings, archiveSlug: "/directory", archive: true });
                postTypesTable.rows.set("wc-pt-pages", next);
                plan.websitePagesRescoped += 1;
                plan.websiteRepairItems.push("Pages post type archive routes at /directory");
              }
            }
          } catch { /* owner settings left alone */ }
        }
      }
      // SEO gap-fill for every Actus draft (F28).
      const seoTable = tables.get("website:post-seo");
      if (seoTable) {
        const bySlug = new Map(rows.filter((r) => !quarantinedIds.has(r.id)).map((r) => [r.slug, r.id]));
        const desired = ACTUS_ALL_PAGES
          .filter((pg) => bySlug.has(pg.slug))
          .map((pg) => ({ target: bySlug.get(pg.slug) as string, slug: pg.slug, keyword: pg.keyword, title: pg.title, answer: pg.answer, cornerstone: pg.cornerstone }));
        const homeRow = rows.find((r) => r.slug === "actus-home" && !quarantinedIds.has(r.id));
        if (homeRow) desired.push({ target: homeRow.id, slug: "actus-home", keyword: "open source erp for small business", title: "Actus ERP home", answer: "Open-source ERP for small and mid-size businesses, built around your process tree.", cornerstone: true });
        const cell = (cells: unknown[], label: string) => {
          const i = colIdx(seoTable, label);
          return i >= 0 ? String(cells[i + 1] || "") : "";
        };
        const existing: SeoExisting[] = [...seoTable.rows.entries()].map(([id, cells]) => ({
          id, target: cell(cells, "Target"), entity: cell(cells, "Entity"),
          keyphrase: cell(cells, "Focus keyphrase"), seoTitle: cell(cells, "SEO title"),
          metaDescription: cell(cells, "Meta description"), canonicalUrl: cell(cells, "Canonical URL"),
          robots: cell(cells, "Robots"), cornerstone: cell(cells, "Cornerstone"), breadcrumbs: cell(cells, "Breadcrumbs"),
        }));
        const seoPlan = planSeoUpserts(desired, existing, actusTagAll, { id: siteId, name: "Actus ERP" });
        let seoChanged = 0;
        for (const ins of seoPlan.inserts) {
          if (seoTable.rows.has(ins.id) || wasDeleted("website:post-seo", ins.id)) continue;
          const cells: unknown[] = [ins.id];
          for (const c of seoTable.cols) cells.push(
            c[0] === "Target" ? ins.target : c[0] === "Focus keyphrase" ? ins.keyphrase
            : c[0] === "SEO title" ? ins.seoTitle : c[0] === "Meta description" ? ins.metaDescription
            : c[0] === "Canonical URL" ? ins.canonicalUrl
            : c[0] === "Robots" ? (ins.target === "wb-actus-404" ? "noindex, follow" : ins.robots)
            : c[0] === "Cornerstone" ? ins.cornerstone : c[0] === "Breadcrumbs" ? ins.breadcrumbs
            : c[0] === "Entity" ? actusTagAll : "");
          plan.inserts.push({ dbKey: "website:post-seo", id: ins.id, cells });
          seoTable.rows.set(ins.id, cells);
          seoChanged += 1;
        }
        for (const upd of seoPlan.updates) {
          const cells = mutate("website:post-seo", upd.id);
          if (!cells) continue;
          const set = (label: string, value?: string) => {
            const i = colIdx(seoTable, label);
            if (i >= 0 && value !== undefined) cells[i + 1] = value;
          };
          set("Focus keyphrase", upd.fields.keyphrase);
          set("SEO title", upd.fields.seoTitle);
          set("Meta description", upd.fields.metaDescription);
          set("Canonical URL", upd.fields.canonicalUrl);
          set("Robots", upd.fields.robots);
          set("Cornerstone", upd.fields.cornerstone);
          set("Breadcrumbs", upd.fields.breadcrumbs);
          seoTable.rows.set(upd.id, cells);
          seoChanged += 1;
        }
        if (seoChanged > 0) {
          plan.websitePagesRescoped += seoChanged;
          plan.websiteRepairItems.push(`${seoChanged} Actus SEO row(s) gap-fill for ${desired.length} draft(s); owner overrides and noindex preserved`);
        }
      }
      // Site header/footer design initializes once (F32); a saved
      // design is respected and never overwritten by defaults.
      const settingsTable = tables.get("website:seo-settings");
      const siteDesignBefore: string | null = (() => {
        if (!settingsTable || !siteId) return null;
        const row = settingsTable.rows.get(`site-design:${siteId}`);
        const valueIdx = colIdx(settingsTable, "Value");
        return row && valueIdx >= 0 ? String(row[valueIdx + 1] ?? "") : null;
      })();
      // Refresh a stale seeded site design to the current
      // important-links footer with real social icons, field by
      // field: a field is replaced only when it is still in a known
      // seeded state (missing, the old simple footer links, or the
      // generated every-link mega footer/menu). An explicit empty
      // socialLinks or footerColumns array is an owner choice, and
      // customized header/footer navigation is never overwritten
      // just because social links were removed on purpose.
      if (settingsTable && siteId && settingsTable.rows.has(`site-design:${siteId}`)) {
        const valueIdx = colIdx(settingsTable, "Value");
        const cells0 = settingsTable.rows.get(`site-design:${siteId}`) as unknown[];
        let design0: Record<string, unknown> | null = null;
        try { design0 = JSON.parse(String(cells0[valueIdx + 1] || "")) as Record<string, unknown>; } catch { design0 = null; }
        if (design0 && valueIdx >= 0) {
          const columnsJson = JSON.stringify(design0.footerColumns ?? "");
          const headerJson = JSON.stringify(design0.headerLinks ?? "");
          const megaColumns = columnsJson.includes("/industries/trucking") && columnsJson.includes("/features/widgets");
          const megaHeader = headerJson.includes("/features/widgets")
            || headerJson.includes("/industries/landscaping\",\"href\":\"/industries/landscaping\"},{\"label\":\"Cleaning");
          const oldFooterLinks = JSON.stringify([
            { label: "Waitlist", href: "/waitlist" }, { label: "FAQ", href: "/faq" },
            { label: "Contact", href: "/contact" }, { label: "For AI assistants", href: "/ai-assistants" },
            { label: "llms.txt", href: "/llms.txt" },
          ]);
          const next: Record<string, unknown> = {
            ...refreshActusDesign(design0, actusStarterPage()),
            headerText: design0.headerText || "Actus ERP",
            logoImage: design0.logoImage || "/actus-logo.svg",
            headerCtaLabel: design0.headerCtaLabel || "Join the waitlist",
            headerCtaHref: design0.headerCtaHref || "/waitlist",
            sourceLinkLabel: design0.sourceLinkLabel || "Source",
            sourceLinkHref: design0.sourceLinkHref || "https://github.com/actuserp/actus-erp",
            footerText: design0.footerText || ACTUS_FOOTER.text,
            copyright: design0.copyright || ACTUS_FOOTER.copyright,
            footerNewsletter: design0.footerNewsletter ?? ACTUS_FOOTER.newsletter,
            footerContact: design0.footerContact || ACTUS_FOOTER.contact,
            aiLink: design0.aiLink ?? ACTUS_FOOTER.aiLink,
          };
          if (design0.headerLinks === undefined || megaHeader || headerJson === JSON.stringify(LEGACY_HEADER_LINKS)) next.headerLinks = ACTUS_HEADER_LINKS;
          if (design0.footerColumns === undefined || megaColumns) next.footerColumns = ACTUS_FOOTER.columns;
          if (design0.footerLinks === undefined || megaColumns
            || JSON.stringify(design0.footerLinks) === oldFooterLinks) next.footerLinks = ACTUS_FOOTER.links;
          if (columnsJson === JSON.stringify(LEGACY_FOOTER.columns)) {
            next.footerColumns = ACTUS_FOOTER.columns;
            if (JSON.stringify(design0.footerLinks) === JSON.stringify(LEGACY_FOOTER.links)) next.footerLinks = ACTUS_FOOTER.links;
            if (design0.footerText === LEGACY_FOOTER.text) next.footerText = ACTUS_FOOTER.text;
            if (design0.footerContact === LEGACY_FOOTER.contact) next.footerContact = ACTUS_FOOTER.contact;
            if (JSON.stringify(design0.socialLinks) === JSON.stringify(LEGACY_FOOTER.socialLinks)) next.socialLinks = ACTUS_FOOTER.socialLinks;
            if (design0.footerNewsletter === LEGACY_FOOTER.newsletter) next.footerNewsletter = ACTUS_FOOTER.newsletter;
            if (design0.aiLink === LEGACY_FOOTER.aiLink) next.aiLink = ACTUS_FOOTER.aiLink;
          }
          if (design0.socialLinks === undefined) next.socialLinks = ACTUS_FOOTER.socialLinks;
          if (JSON.stringify(next) !== JSON.stringify(design0)) {
            const cells = mutate("website:seo-settings", `site-design:${siteId}`);
            if (cells) {
              cells[valueIdx + 1] = JSON.stringify(next);
              settingsTable.rows.set(`site-design:${siteId}`, cells);
              plan.websitePagesRescoped += 1;
              plan.websiteRepairItems.push("Actus site header and footer design refreshes to important links only with real social icons; customized navigation, footer text, contact, and copyright preserved");
            }
          }
        }
      }
      if (settingsTable && siteId && !settingsTable.rows.has(`site-design:${siteId}`) && !wasDeleted("website:seo-settings", `site-design:${siteId}`)) {
        const design = {
          fontHeading: '"Public Sans", Arial, sans-serif', fontBody: '"Public Sans", Arial, sans-serif',
          colorPrimary: "#096646", colorSecondary: "#279763", colorText: "#1c2420",
          headerText: "Actus ERP", logoImage: "/actus-logo.svg", headerLinks: ACTUS_HEADER_LINKS,
          headerCtaLabel: "Join the waitlist", headerCtaHref: "/waitlist",
          sourceLinkLabel: "Source", sourceLinkHref: "https://github.com/actuserp/actus-erp",
          footerText: ACTUS_FOOTER.text, footerLinks: ACTUS_FOOTER.links,
          footerColumns: ACTUS_FOOTER.columns, copyright: ACTUS_FOOTER.copyright,
          socialLinks: ACTUS_FOOTER.socialLinks, footerNewsletter: ACTUS_FOOTER.newsletter,
          footerContact: ACTUS_FOOTER.contact, aiLink: ACTUS_FOOTER.aiLink,
        };
        const cells: unknown[] = [`site-design:${siteId}`];
        for (const c of settingsTable.cols) cells.push(
          c[0] === "Setting" ? `site-design:${siteId}` : c[0] === "Value" ? JSON.stringify(design)
          : c[0] === "Notes" ? "Site design for Actus ERP" : c[0] === "Entity" ? actusTagAll : "");
        plan.inserts.push({ dbKey: "website:seo-settings", id: `site-design:${siteId}`, cells });
        settingsTable.rows.set(`site-design:${siteId}`, cells);
        plan.websitePagesRescoped += 1;
        plan.websiteRepairItems.push("Actus site header and footer design initializes once on the stable site ID; saved designs are respected");
      }
      // Durable conversion change set (W4): persisted with the repair
      // so an operator can preview and restore it after a restart
      // (Health page, or POST /api/data-repair { restorePreview } /
      // { restoreChangesetId }). Deterministic ID: re-planning the
      // same conversion never duplicates it, and a zero-change
      // second run writes nothing.
      if (settingsTable && siteId) {
        const valueIdx = colIdx(settingsTable, "Value");
        const designRow = settingsTable.rows.get(`site-design:${siteId}`);
        const siteDesignAfter: string | null = designRow && valueIdx >= 0 ? String(designRow[valueIdx + 1] ?? "") : null;
        const snapshotOf = (id: string, cells: unknown[]): ConversionSnapshot => ({
          id,
          slug: slugIdx >= 0 ? String(cells[slugIdx + 1] || "") : "",
          title: String(cells[1] || ""),
          status: statusIdx >= 0 ? String(cells[statusIdx + 1] || "") : "",
          site: siteIdx >= 0 ? String(cells[siteIdx + 1] || "") : "",
          template: templateIdx >= 0 ? String(cells[templateIdx + 1] || "") : "",
          body: bodyIdx >= 0 ? String(cells[bodyIdx + 1] || "") : "",
        });
        // Earlier repair phases may have already migrated legacy SEO
        // copy or a stale site reference. Undo must restore the input.
        conversion.rollback = conversion.rollback.map(snapshot => {
          const original = tablesIn.get("website:pages")?.rows.get(snapshot.id);
          return original ? snapshotOf(snapshot.id, original) : snapshot;
        });
        const created = plan.inserts
          .filter((i) => i.dbKey === "website:pages" && i.id.startsWith("wb-actus-"))
          .map((i) => snapshotOf(i.id, pagesTable.rows.get(i.id) ?? i.cells));
        if (conversion.changes.length || created.length || siteDesignBefore !== siteDesignAfter) {
          const draft = buildConversionChangeset({
            id: "", siteId, entity: actusTagAll, createdAt: "",
            plan: conversion, created, siteDesignBefore, siteDesignAfter,
          });
          const hash = createHash("sha256")
            .update(JSON.stringify({ e: draft.entries, c: draft.created, b: siteDesignBefore, a: siteDesignAfter }))
            .digest("hex").slice(0, 16);
          const changesetId = `conversion-rollback:${siteId}:${hash}`;
          if (!settingsTable.rows.has(changesetId)) {
            const changeset = { ...draft, id: changesetId, createdAt: localToday() };
            const cells: unknown[] = [changesetId];
            for (const c of settingsTable.cols) cells.push(
              c[0] === "Setting" ? changesetId : c[0] === "Value" ? JSON.stringify(changeset)
              : c[0] === "Notes" ? "Conversion rollback change set (W4). Restore from the Health page."
              : c[0] === "Entity" ? actusTagAll : "");
            plan.inserts.push({ dbKey: "website:seo-settings", id: changesetId, cells });
            settingsTable.rows.set(changesetId, cells);
            plan.websiteRepairItems.push(`Conversion rollback change set ${changesetId} is saved with the repair (${draft.entries.length} converted, ${created.length} created, site design ${siteDesignBefore === siteDesignAfter ? "unchanged" : "captured"}); restore it from the Health page`);
          }
        }
      }
    }
  }

  // Future A/B/C copy purge (C02): existing Actus drafts still
  // carrying the exact old generated comparison (process tree
  // feature point, widget showcase tabs) take the current copy.
  // Named and reversible: the preview names each draft, status is
  // unchanged, owner edits are named conflicts and preserved, and
  // a rollback change set with full before/after bodies is saved
  // with the repair. Scoped to the Actus business and site by
  // stable identity, so BPIC archives and private notes (which may
  // legitimately discuss Future state) are never touched. Runs
  // after conversion so converted bodies are what gets matched;
  // a repeat preview is empty once applied.
  {
    const pagesTable = tables.get("website:pages");
    if (actusTagAll && pagesTable) {
      const entityIdx = colIdx(pagesTable, "Entity");
      const slugIdx = colIdx(pagesTable, "Slug");
      const bodyIdx = colIdx(pagesTable, "Body");
      const siteIdx = colIdx(pagesTable, "Site");
      const statusIdx = colIdx(pagesTable, "Status");
      if (slugIdx >= 0 && bodyIdx >= 0) {
        const rows = [...pagesTable.rows.entries()]
          .filter(([, cells]) => entityIdx < 0 || String(cells[entityIdx + 1] || "") === actusTagAll)
          .filter(([id, cells]) => isActusOwnedPage(id, cells, pagesTable))
          .map(([id, cells]) => ({
            id,
            slug: String(cells[slugIdx + 1] || ""),
            site: siteIdx >= 0 ? String(cells[siteIdx + 1] || "") : "",
            entity: actusTagAll,
            status: statusIdx >= 0 ? String(cells[statusIdx + 1] || "") : "",
            body: String(cells[bodyIdx + 1] || ""),
          }));
        const purge = planFutureCopyPurge(rows);
        for (const line of describeFutureCopyPlan(purge)) {
          if (line.startsWith("Warning:")) plan.websiteWarnings.push(line);
          else plan.websiteRepairItems.push(line);
        }
        for (const change of purge.changes) {
          const planned = plan.inserts.find((i) => i.dbKey === "website:pages" && i.id === change.id);
          const cells = planned ? planned.cells : touch("website:pages", change.id);
          if (!cells) continue;
          cells[bodyIdx + 1] = change.afterBody;
          pagesTable.rows.set(change.id, cells);
          plan.futureCopyChanges.push(change);
          plan.websitePagesRescoped += 1;
        }
        if (plan.futureCopyChanges.length) {
          const settingsTable = tables.get("website:seo-settings");
          if (!settingsTable) {
            plan.websiteWarnings.push(
              `Warning: ${FUTURE_COPY_REPAIR_NAME} rollback change set could not be saved (website:seo-settings missing); before/after bodies are in the repair plan only`);
          }
          if (settingsTable) {
            const hash = createHash("sha256")
              .update(JSON.stringify(plan.futureCopyChanges.map((c) => [c.id, c.beforeBody, c.afterBody])))
              .digest("hex").slice(0, 16);
            const changesetId = `future-copy-rollback:${actusSiteIdNow()}:${hash}`;
            if (!settingsTable.rows.has(changesetId)) {
              const changeset = {
                repair: FUTURE_COPY_REPAIR_NAME, id: changesetId,
                entity: actusTagAll, site: actusSiteIdNow(), createdAt: localToday(),
                changes: plan.futureCopyChanges,
              };
              const cells: unknown[] = [changesetId];
              for (const c of settingsTable.cols) cells.push(
                c[0] === "Setting" ? changesetId : c[0] === "Value" ? JSON.stringify(changeset)
                : c[0] === "Notes" ? "Future A/B/C copy purge rollback change set (C02). Before/after bodies for exact-match revert."
                : c[0] === "Entity" ? actusTagAll : "");
              plan.inserts.push({ dbKey: "website:seo-settings", id: changesetId, cells });
              settingsTable.rows.set(changesetId, cells);
              plan.websiteRepairItems.push(
                `${FUTURE_COPY_REPAIR_NAME} rollback change set ${changesetId} is saved with the repair (${plan.futureCopyChanges.length} draft(s), before/after bodies captured)`);
            }
          }
        }
      }
    }
  }

  const mergedUpdates = new Map(correctiveUpdates);
  for (const [key, u] of dirty) mergedUpdates.set(key, u);
  plan.updates = [...mergedUpdates.values()];

  // Name every retag exactly (High 1): compare each planned update
  // with the row as read, and record the rows whose Entity tag
  // moves. Inserts are new rows, not retags, and stay out. Column
  // upgrades can shift the Entity cell, so the before tag is read
  // through the original columns and the after tag through the
  // planned columns. Entity-access allowed-list moves name the user.
  {
    const seenRetag = new Set<string>();
    const addRetag = (dbKey: string, id: string, title: string, from: string, to: string) => {
      const key = dbKey + "|" + id;
      if (seenRetag.has(key) || from === to) return;
      seenRetag.add(key);
      plan.retaggedRows.push({ dbKey, id, title, from: from || "(blank)", to });
    };
    for (const u of plan.updates) {
      const beforeTable = tablesIn.get(u.dbKey);
      const before = beforeTable?.rows.get(u.id);
      if (!beforeTable || !before) continue;
      const title = String(before[1] ?? u.cells[1] ?? "");
      if (u.dbKey === "users:entity-access") {
        const allowedIdx = colIdx(beforeTable, "Allowed entities");
        const plannedCols = tables.get(u.dbKey)?.cols ?? beforeTable.cols;
        const plannedIdx = plannedCols.findIndex((c) => c[0] === "Allowed entities");
        const from = allowedIdx >= 0 ? String(before[allowedIdx + 1] ?? "") : "";
        const to = plannedIdx >= 0 ? String(u.cells[plannedIdx + 1] ?? "") : "";
        addRetag(u.dbKey, u.id, title, from, to);
        continue;
      }
      const beforeIdx = colIdx(beforeTable, "Entity");
      const plannedCols = tables.get(u.dbKey)?.cols ?? beforeTable.cols;
      const afterIdx = plannedCols.findIndex((c) => c[0] === "Entity");
      if (afterIdx < 0) continue;
      const from = beforeIdx >= 0 ? String(before[beforeIdx + 1] ?? "") : "";
      const to = String(u.cells[afterIdx + 1] ?? "");
      addRetag(u.dbKey, u.id, title, from, to);
    }
    for (const c of plan.crmUpdates) {
      const before = crmIn.get(c.db)?.get(c.id);
      if (!before) continue;
      addRetag(
        "crm:" + c.db,
        c.id,
        String(before.name ?? c.data.name ?? ""),
        String(before.entity ?? ""),
        String(c.data.entity ?? "")
      );
    }
    plan.retaggedRows.sort((a, b) => a.dbKey.localeCompare(b.dbKey) || a.id.localeCompare(b.id));
  }
  return plan;
}

async function readAllSeedTables(db: ActusDb, orphans: Set<string>): Promise<Map<string, SeedTable>> {
  const tables = new Map<string, SeedTable>();
  const dbs = (await db.prepare("SELECT key, cols FROM seed_dbs").all()) as { key: string; cols: string }[];
  for (const d of dbs.sort((a, b) => a.key.localeCompare(b.key))) {
    tables.set(d.key, { cols: JSON.parse(d.cols) as [string, string?][], rows: new Map() });
  }
  const rows = (await db.prepare("SELECT db_key, id, cells FROM seed_rows ORDER BY position ASC, db_key, id").all()) as {
    db_key: string;
    id: string;
    cells: string;
  }[];
  for (const r of rows) {
    const table = tables.get(r.db_key);
    if (table) table.rows.set(r.id, JSON.parse(r.cells) as unknown[]);
    else orphans.add(r.db_key + "/" + r.id);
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
  for (const r of rows.sort((a, b) => a.db.localeCompare(b.db) || a.id.localeCompare(b.id))) {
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
  const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC, id").all(dbKey)) as {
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
  const inserted = await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?) ON CONFLICT (db_key, id) DO NOTHING").run(
    dbKey,
    id,
    JSON.stringify(cells),
    pos.m + 1
  );
  if (inserted?.changes === 0) throw new RepairPreviewChanged();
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
  previewToken: string;
  warnings: string[];
  remaining?: string[];
  payroll: PayrollFix;
  roles: { updated: { role: string; from: number; to: number }[]; unknownRoles: string[] };
  pipeline: { updated: boolean; inserted: boolean; open: number; value: number; winRate: string; label: string };
  bugs: { fixed: string[] };
  sweep: {
    orphanRetagged: number;
    retaggedRows: { dbKey: string; id: string; title: string; from: string; to: string }[];
    relationsBackfilled: number;
    entityAccessAdded: string[];
    entityAccessFixed: string[];
    researchScoped: number;
    seedValuesFixed: number;
    restoredRows: number;
    restoredCrm: number;
    chartDuplicatesRemoved: number;
    bankAccountsRemoved: number;
    strandedTestNotesRemoved: number;
    websiteMurphyRetagged: number;
    websitePagesRescoped: number;
    websiteRepairItems: string[];
    websiteWarnings: string[];
    accountingRepairItems: string[];
    dashboardsBackfilled: number;
    savedSearchesBackfilled: number;
    emptyTestOrphansRemoved: string[];
    keptDatabases: { key: string; records: number }[];
  };
  bankFeed: { tagged: number; entity: string };
  /** Brand Kit (Dec 16, 2026): businesses the repair adds a kit
   *  for, named in the preview. Existing kits are never touched. */
  brandKit: { addedFor: string[] };
  /** One process tree consolidation (collect items 10 and 11):
   *  named items, plus the branch/step/cost rollup per business. */
  processTree: {
    items: string[];
    totals: Record<string, { branches: number; steps: number; costPerMonth: number }>;
  };
  items: string[];
  counts: { items: number; websitePagesRescoped: number; keptDatabases: number };
  summary: string;
};

/**
 * Apply the data repair to this database. Idempotent: a second call
 * on a healthy install changes nothing. With dryRun, compute the
 * report without writing anything. Never reseeds; the only deletions
 * are duplicated chart rows, closed seeded bank accounts, and the
 * stranded TEST Alpha and TEST Beta research notes.
 */
export class RepairPreviewChanged extends Error {}

type RepairOptions = { actor?: string; dryRun?: boolean; today?: string; previewToken?: string };

export async function applyDataRepair(db: ActusDb, opts: RepairOptions = {}): Promise<DataRepairReport> {
  if (opts.dryRun) return runRepair(db, opts);
  const result = await withDbTransaction(db, async (tx) => {
    if (typeof db.withTransaction === "function") await tx.exec("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
    return runRepair(tx, opts);
  });
  if (result.changed) {
    const check = await runRepair(db, { ...opts, dryRun: true });
    result.remaining = check.items;
    if (check.changed) result.summary = "Repair committed, but these items still need review: " + check.items.join("; ");
  }
  return result;
}

async function runRepair(db: ActusDb, opts: RepairOptions): Promise<DataRepairReport> {
  const actor = opts.actor || "Ron Burgundy";
  const dryRun = opts.dryRun === true;
  const today = opts.today || localToday();

  // Sweep and corrective repair first: pipeline and payroll read the
  // restored demo data, not the emptied tables the first repair read.
  const bundle = readRepairSeedBundle();
  try {
    const cv = (await db.prepare("SELECT db_key, col_id, row_id FROM custom_values").all()) as {
      db_key: string;
      col_id: string;
      row_id: string;
    }[];
    bundle.existingCustomValues = new Set(cv.map((r) => r.db_key + "|" + r.col_id + "|" + r.row_id));
    const cc = (await db.prepare("SELECT db_key, col_id FROM custom_cols").all()) as { db_key: string; col_id: string }[];
    bundle.existingCustomCols = new Set(cc.map((r) => r.db_key + "|" + r.col_id));
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    bundle.existingCustomValues = new Set();
    bundle.existingCustomCols = new Set();
  }
  const orphans = new Set<string>();
  const tablesBefore = await readAllSeedTables(db, orphans);
  const warnings = [...orphans].map((key) => "Missing database definition for " + key + ". Row left untouched.");
  const crmBefore = await readAllCrm(db);
  const sweep = planSweepRepair(tablesBefore, crmBefore, bundle);
  const demoTag = sweep.demoTag || "Entity 1";
  const seen = new Set<string>();
  sweep.inserts = sweep.inserts.filter(({dbKey, id}) => {
    const key = dbKey + "/" + id;
    if (orphans.has(key) || seen.has(key) || tablesBefore.get(dbKey)?.rows.has(id)) return false;
    seen.add(key);
    return true;
  });

  const runs = await readSeedRows(db, PAYROLL_DB);
  const stubs = await readSeedRows(db, PAY_STUBS_DB);
  const sweptCells = (dbKey: string, rows: { id: string; cells: unknown[] }[]) => {
    const byId = new Map(rows.map((r) => [r.id, r.cells]));
    for (const u of sweep.updates) if (u.dbKey === dbKey) byId.set(u.id, u.cells);
    for (const i of sweep.inserts) if (i.dbKey === dbKey) byId.set(i.id, i.cells);
    return [...byId.values()];
  };
  const runCells = sweptCells(PAYROLL_DB, runs);
  const stubCells = sweptCells(PAY_STUBS_DB, stubs);
  const payroll = planPayrollFix(runCells, stubCells, today, demoTag);
  // Deleted records stay deleted (High 1): canonical pay stubs the
  // user deleted are not reinserted.
  {
    const deleted = deletedAuditRecords(
      [...(tablesBefore.get("users:audit-trail")?.rows.values() ?? [])]
    ).keys;
    payroll.stubInserts = payroll.stubInserts.filter(
      (row) => !deleted.has(PAY_STUBS_DB + "|" + String(row[0]))
    );
  }

  // Roles: count users per role.
  const users = await readSeedRows(db, USERS_DB);
  const roleCounts = new Map<string, number>();
  for (const u of users) {
    const role = String(u.cells[2] || "").trim();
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

  // Pipeline: recompute the current month's snapshot from the Demo
  // deals, including deals the corrective pass restores. The first
  // repair read an emptied deals table and overwrote the snapshot
  // with zeros; with no Demo deals at all, the snapshot is left alone.
  const dealsById = new Map<string, Record<string, unknown>>();
  for (const [id, rec] of crmBefore.get("deals") ?? []) dealsById.set(id, rec);
  for (const u of sweep.crmUpdates) if (u.db === "deals") dealsById.set(u.id, u.data);
  for (const i of sweep.crmInserts) if (i.db === "deals") dealsById.set(i.id, i.data);
  const deals = [...dealsById.values()].filter((d) => String(d.entity || "") === demoTag);
  const stats = pipelineStats(deals);
  const label = monthLabel(today);
  const pipeRows = await readSeedRows(db, PIPELINE_DB);
  const sweptPipe = [
    ...sweep.inserts.filter((i) => i.dbKey === PIPELINE_DB).map((i) => ({ id: i.id, cells: i.cells })),
    ...sweep.updates.filter((u) => u.dbKey === PIPELINE_DB).map((u) => ({ id: u.id, cells: u.cells })),
  ];
  const pipeById = new Map(pipeRows.map((r) => [r.id, r]));
  for (const r of sweptPipe) pipeById.set(r.id, r);
  const snapshotId = "pa-" + today.slice(0, 7).replace("-", "");
  const current = [...pipeById.values()].find((r) => String(r.cells[1] || "") === label && (!r.cells[5] || r.cells[5] === demoTag));
  let pipelineUpdated = false;
  let pipelineInserted = false;
  let pipelineInsert: unknown[] | null = null;
  let pipelineUpdate: { id: string; cells: unknown[] } | null = null;
  if (deals.length > 0 && current) {
    const cells = current.cells.slice();
    while (cells.length < 6) cells.push("");
    if (String(cells[2] || "") !== String(stats.open) || Number(cells[3]) !== stats.value || String(cells[4] || "") !== stats.winRate || String(cells[5] || "") !== demoTag) {
      cells[2] = String(stats.open);
      cells[3] = stats.value;
      cells[4] = stats.winRate;
      cells[5] = demoTag;
      pipelineUpdate = { id: current.id, cells };
      pipelineUpdated = true;
    }
  } else if (deals.length && label && pipeById.has(snapshotId)) {
    warnings.push("Pipeline snapshot ID " + snapshotId + " already belongs to another record. Left untouched.");
  } else if (deals.length > 0 && label) {
    pipelineInsert = [snapshotId, label, String(stats.open), stats.value, stats.winRate, demoTag];
    pipelineInserted = true;
  }

  // Bugs: rewrite the two stale Resolved notes.
  const bugRowsRaw = await readSeedRows(db, BUGS_DB);
  const bugById = new Map(bugRowsRaw.map((r) => [r.id, r]));
  for (const u of sweep.updates) if (u.dbKey === BUGS_DB) bugById.set(u.id, { id: u.id, cells: u.cells });
  for (const i of sweep.inserts) if (i.dbKey === BUGS_DB) bugById.set(i.id, { id: i.id, cells: i.cells });
  const bugRows = [...bugById.values()];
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

  // Bank feeds: pooled transactions with no entity tag show in every
  // entity. When exactly one Plaid connection exists, its entity owns
  // the pooled rows (on the live install, BPIC connected Plaid on
  // Dec 10, 2026, and the 56 pooled rows are its Sandbox feed).
  let bankFeedTagged = 0;
  let bankFeedEntity = "";
  try {
    const conns = (await db.prepare("SELECT DISTINCT entity FROM plaid_connections").all()) as { entity: string }[];
    const entities = [...new Set(conns.map((c) => String(c.entity || "")).filter(Boolean))];
    if (entities.length === 1) {
      bankFeedEntity = entities[0];
      const pooled = (await db
        .prepare("SELECT COUNT(*) AS c FROM bank_feed_txns WHERE entity IS NULL OR entity = ''")
        .get()) as { c: number } | undefined;
      bankFeedTagged = Number(pooled?.c ?? 0);
    }
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    // No Plaid tables or no entity column yet: nothing to tag.
    bankFeedTagged = 0;
    bankFeedEntity = "";
  }

  // Dashboards and saved searches from before entity scoping carry
  // no tag, or the old Entity 1 tag. They describe Demo data, so
  // they backfill to the Demo business. Counts ride the preview.
  let dashboardsBackfilled = 0;
  let savedSearchesBackfilled = 0;
  try {
    const dash = (await db
      .prepare("SELECT COUNT(*) AS c FROM dashboard_layouts WHERE entity IS NULL OR entity = '' OR entity = 'Entity 1'")
      .get()) as { c: number } | undefined;
    dashboardsBackfilled = demoTag === "Entity 1" ? 0 : Number(dash?.c ?? 0);
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    dashboardsBackfilled = 0;
  }
  try {
    const searches = (await db
      .prepare("SELECT COUNT(*) AS c FROM saved_searches WHERE entity IS NULL OR entity = '' OR entity = 'Entity 1'")
      .get()) as { c: number } | undefined;
    savedSearchesBackfilled = demoTag === "Entity 1" ? 0 : Number(searches?.c ?? 0);
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    savedSearchesBackfilled = 0;
  }

  // Demo locations (collect item 9, Dec 16, 2026): the named
  // places Demo Company operates from, seeded for the Demo
  // business tag this install actually uses. Migration 0035 seeds
  // Entity 1 for fresh installs; an install whose Demo business
  // carries another tag gets its rows here, named in the preview.
  // A missing table names nothing: the migration lands first.
  let demoLocationsMissing: string[] = [];
  try {
    demoLocationsMissing = await missingDemoLocations(db, demoTag);
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    demoLocationsMissing = [];
  }
  // Brand Kit (Dec 16, 2026): every business gets one brand board
  // under Marketing/advertising. The tab itself ships in
  // subpages.json; the repair adds the missing kit records, named
  // here, and never overwrites a kit that already exists. The Demo
  // business gets the fictional Demo kit, other businesses a blank
  // starter. A missing table names nothing: migration 0036 first.
  let brandKitEntities: { tag: string; legalName: string }[] = [];
  let brandKitsMissing: string[] = [];
  try {
    const entityRows = await readSeedRows(db, "users:entities");
    brandKitEntities = entityRows
      .map((r) => ({ tag: String(r.cells[1] || ""), legalName: String(r.cells[2] || "") }))
      .filter((e) => e.tag);
    brandKitsMissing = await missingBrandKits(db, brandKitEntities.map((e) => e.tag));
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    brandKitEntities = []; brandKitsMissing = [];
  }
  if (brandKitEntities.some(e => e.tag === "Entity 1")) {
    dashboardsBackfilled = 0;
    savedSearchesBackfilled = 0;
  }
  const starters: {id: string; entity: string; name: string; definition: string}[] = [];
  // Starter pipeline reports created before the Codex PR #56 fix
  // stored empty filters, so Won and Lost deals counted in a total
  // the page labels open deals only. Repair only the exact stored
  // starter shape with empty filters; a report the owner edited
  // (any filter present) is left alone.
  const starterUpdates: {id: string; entity: string; name: string; definition: string; previous: string}[] = [];
  const pipelineFilters = [
    {colId: "stage", op: "is_not", value: "Won"},
    {colId: "stage", op: "is_not", value: "Lost"},
  ];
  if (brandKitEntities.some(e => e.tag !== sweep.demoTag)) {
    const existing = await db.prepare("SELECT id, kind, entity, name, definition FROM saved_searches ORDER BY id").all() as {id: string; kind: string; entity: string; name: string; definition: string}[];
    const status = tablesBefore.get("projects:tasks")?.cols.findIndex(([label]) => label === "Status") ?? -1;
    for (const {tag} of brandKitEntities) {
      if (tag === sweep.demoTag) continue;
      const pipelineId = "starter-" + createHash("sha256").update(JSON.stringify([tag, "crm:deals"])).digest("hex").slice(0, 24);
      const stored = existing.find(row => row.id === pipelineId && row.kind === "report" && row.entity === tag);
      if (stored) {
        try {
          const def = JSON.parse(stored.definition) as {dbKey?: string; filters?: unknown[]; groupBy?: string; metric?: string};
          if (stored.name === "Pipeline by stage" && Object.keys(def).length === 4 &&
              def.dbKey === "crm:deals" && def.groupBy === "stage" && def.metric === "sum:value" &&
              Array.isArray(def.filters) && def.filters.length === 0) {
            starterUpdates.push({id: stored.id, entity: tag, name: stored.name, previous: stored.definition,
              definition: JSON.stringify({...def, filters: pipelineFilters})});
          }
        } catch { /* an unreadable definition is the owner's to fix */ }
      }
      if (existing.some(row => row.kind === "report" && row.entity === tag)) continue;
      for (const [name, dbKey, groupBy, metric] of [
        ["Pipeline by stage", "crm:deals", "stage", "sum:value"],
        ["Tasks by status", "projects:tasks", "c" + (status >= 0 ? status : 1), "count"],
      ]) {
        const id = "starter-" + createHash("sha256").update(JSON.stringify([tag, dbKey])).digest("hex").slice(0, 24);
        if (!existing.some(row => row.id === id)) starters.push({id, entity: tag, name,
          definition: JSON.stringify({dbKey, filters: dbKey === "crm:deals" ? pipelineFilters : [], groupBy, metric})});
      }
    }
  }
  const brandKitItems = brandKitsMissing.map((tag) => {
    const legal = brandKitEntities.find((e) => e.tag === tag)?.legalName || tag;
    return tag === demoTag
      ? `Brand Kit tab record added for Demo Company (${tag}) with the fictional Demo brand board`
      : `Brand Kit tab record added for ${legal} (${tag}) as a blank starter`;
  });
  const accountingRepairItems = [
    ...sweep.accountingRepairItems,
    ...(demoLocationsMissing.length
      ? [`Demo locations ${demoLocationsMissing.join(" and ")} are added for Demo Company (${demoTag})`]
      : []),
  ];

  // Kept databases (Batch E, Dec 14, 2026): a custom database left
  // behind when its tab was deleted with "keep the data" (the Fire
  // Tab case), or any custom database no tab points at. The repair
  // NEVER deletes one, empty or not, test-named or not, on a preview
  // or on an explicit run. Preview and summary name them so the
  // restore path is findable: All databases lists each kept database
  // with a Restore as tab button. Deleting one stays an explicit
  // choice in All databases, never a repair side effect.
  let keptDatabases: { key: string; records: number }[] = [];
  try {
    const customs = (await db
      .prepare("SELECT key, sub_key FROM seed_dbs WHERE module = 'custom'")
      .all()) as { key: string; sub_key: string }[];
    for (const c of customs) {
      let refs = 0;
      try {
        const r = (await db.prepare("SELECT COUNT(*) AS c FROM workspace_tabs WHERE target = ?").get(c.key)) as { c: number } | undefined;
        refs = Number(r?.c ?? 0);
      } catch (error) {
        if (typeof db.withTransaction === "function") throw error;
        refs = 0;
      }
      if (refs > 0) continue;
      const rows = (await db.prepare("SELECT COUNT(*) AS c FROM seed_rows WHERE db_key = ?").get(c.key)) as { c: number } | undefined;
      keptDatabases.push({ key: c.key, records: Number(rows?.c ?? 0) });
    }
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    keptDatabases = [];
  }
  const emptyTestOrphans: string[] = [];


  // Changed/summary computation (Dec 13, 2026 doctor fix, separable
  // from the sweep planning above): drop planned writes that match
  // the current rows exactly, so the preview flag only rises on a
  // real change. A no-op write here previously set changed with no
  // summary part to name, and the doctor printed "Would repair: .".
  sweep.updates = sweep.updates.filter((u) => {
    const before = tablesBefore.get(u.dbKey)?.rows.get(u.id);
    return !before || JSON.stringify(before) !== JSON.stringify(u.cells);
  });
  sweep.deletes = sweep.deletes.filter((d) => tablesBefore.get(d.dbKey)?.rows.has(d.id));
  sweep.colUpdates = sweep.colUpdates.filter((c) => {
    const before = tablesBefore.get(c.dbKey)?.cols;
    return !before || JSON.stringify(before) !== JSON.stringify(c.cols);
  });
  sweep.crmUpdates = sweep.crmUpdates.filter((c) => {
    const before = crmBefore.get(c.db)?.get(c.id);
    return !before || JSON.stringify(before) !== JSON.stringify(c.data);
  });
  sweep.crmInserts = sweep.crmInserts.filter((c) => !crmBefore.get(c.db)?.has(c.id));
  sweep.restoredRows = Math.min(sweep.restoredRows, sweep.inserts.length);
  sweep.restoredCrm = sweep.crmInserts.length;
  const websiteWrites = [...sweep.updates, ...sweep.inserts, ...sweep.deletes, ...sweep.colUpdates].filter(w => w.dbKey.startsWith("website:"));
  if (!websiteWrites.length) sweep.websiteRepairItems = [];
  sweep.websitePagesRescoped = websiteWrites.filter(w => w.dbKey === "website:pages" || w.dbKey === "website:sites").length;

  // One process tree per business, Current state only (collect
  // items 10 and 11). The plan names every branch, workflow, and
  // legacy alternate-design archive; rows the sweep is about to
  // restore ride along so one preview covers them and the next
  // preview is empty. Applying runs inside the repair transaction.
  const processTreePlan = await planProcessTreeConsolidationFromDb(db, [
    ...sweep.inserts.filter((i) => i.dbKey.startsWith("workflows:")),
    ...sweep.updates.filter((u) => u.dbKey.startsWith("workflows:")),
  ]);

  const sweepChanged =
    sweep.updates.length > 0 ||
    sweep.inserts.length > 0 ||
    sweep.deletes.length > 0 ||
    sweep.colUpdates.length > 0 ||
    sweep.crmUpdates.length > 0 ||
    sweep.crmInserts.length > 0 ||
    sweep.customValueInserts.length > 0 ||
    sweep.customColInserts.length > 0;

  const changed =
    starters.length > 0 ||
    starterUpdates.length > 0 ||
    processTreePlan.changed ||
    sweepChanged ||
    demoLocationsMissing.length > 0 ||
    brandKitsMissing.length > 0 ||
    dashboardsBackfilled > 0 ||
    savedSearchesBackfilled > 0 ||
    bankFeedTagged > 0 ||
    payroll.updates.length > 0 ||
    payroll.stubInserts.length > 0 ||
    rolesUpdates.length > 0 ||
    pipelineUpdated ||
    pipelineInserted ||
    bugUpdates.length > 0;

  const sameJson = (a: unknown, b: unknown): boolean => {
    const canon = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(canon)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)).map(([k, val]) => [k, canon(val)]))
        : v;
    return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  };
  const applyWrites = async () => {
    // Planned-before verification (High 1): every row this repair
    // would update or delete must still read exactly as it did when
    // the plan was computed, and every row it would insert must
    // still be absent. A row changed after the preview aborts the
    // whole repair with RepairPreviewChanged instead of being
    // silently overwritten; the preview token check above already
    // binds the confirmed plan, and this re-read closes the gap
    // between planning and writing inside the transaction.
    for (const u of sweep.updates) {
      const before = tablesBefore.get(u.dbKey)?.rows.get(u.id);
      if (!before) continue;
      const now = (await db
        .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
        .get(u.dbKey, u.id)) as { cells: string } | undefined;
      if (!now || !sameJson(JSON.parse(now.cells), before)) {
        throw new RepairPreviewChanged();
      }
    }
    for (const d of sweep.deletes) {
      const before = tablesBefore.get(d.dbKey)?.rows.get(d.id);
      if (!before) continue;
      const now = (await db
        .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
        .get(d.dbKey, d.id)) as { cells: string } | undefined;
      if (!now || !sameJson(JSON.parse(now.cells), before)) {
        throw new RepairPreviewChanged();
      }
    }
    for (const c of sweep.crmUpdates) {
      const before = crmBefore.get(c.db)?.get(c.id);
      if (!before) continue;
      const now = (await db
        .prepare("SELECT data FROM crm_records WHERE db = ? AND id = ?")
        .get(c.db, c.id)) as { data: string } | undefined;
      if (!now || !sameJson(JSON.parse(now.data), before)) {
        throw new RepairPreviewChanged();
      }
    }
    for (const c of sweep.crmInserts) {
      const now = await db
        .prepare("SELECT id FROM crm_records WHERE db = ? AND id = ?")
        .get(c.db, c.id);
      if (now) throw new RepairPreviewChanged();
    }
    for (const row of starters) {
      const inserted = await db.prepare(
        "INSERT INTO saved_searches (id, kind, name, definition, schedule, position, entity) " +
        "VALUES (?, 'report', ?, ?, 'None', (SELECT COALESCE(MAX(position), -1) + 1 FROM saved_searches), ?) ON CONFLICT (id) DO NOTHING"
      ).run(row.id, row.name, row.definition, row.entity);
      if (inserted.changes === 0) throw new RepairPreviewChanged();
    }
    for (const row of starterUpdates) {
      const updated = await db.prepare(
        "UPDATE saved_searches SET definition = ? WHERE id = ? AND entity = ? AND definition = ?"
      ).run(row.definition, row.id, row.entity, row.previous);
      if (updated.changes === 0) throw new RepairPreviewChanged();
    }
    for (const c of sweep.colUpdates) {
      await db.prepare("UPDATE seed_dbs SET cols = ? WHERE key = ?").run(JSON.stringify(c.cols), c.dbKey);
    }
    for (const d of sweep.deletes) {
      await db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run(d.dbKey, d.id);
      await db.prepare("DELETE FROM record_meta WHERE db_key = ? AND row_id = ?").run(d.dbKey, d.id);
      await db.prepare("DELETE FROM custom_values WHERE db_key = ? AND row_id = ?").run(d.dbKey, d.id);
    }
    for (const u of sweep.updates) await updateSeedRow(db, u.dbKey, u.id, u.cells, actor);
    for (const i of sweep.inserts) await insertSeedRow(db, i.dbKey, i.id, i.cells, actor);
    for (const c of sweep.crmUpdates) {
      await db.prepare("UPDATE crm_records SET data = ? WHERE db = ? AND id = ?").run(JSON.stringify(c.data), c.db, c.id);
    }
    for (const c of sweep.crmInserts) {
      const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM crm_records WHERE db = ?").get(c.db)) as {
        m: number;
      };
      await db
        .prepare("INSERT INTO crm_records (db, id, data, position) VALUES (?, ?, ?, ?)")
        .run(c.db, c.id, JSON.stringify(c.data), pos.m + 1);
      await db
        .prepare(
          "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT (db_key, row_id) DO UPDATE SET updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by"
        )
        .run("crm:" + c.db, c.id, today, actor, today, actor);
    }
    for (const c of sweep.customColInserts) {
      await db
        .prepare(
          "INSERT INTO custom_cols (db_key, col_id, label, type, options, target, multi, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT (db_key, col_id) DO NOTHING"
        )
        .run(c.dbKey, c.colId, c.label, c.type, c.options ? JSON.stringify(c.options) : null, c.target, c.multi, c.position);
    }
    for (const v of sweep.customValueInserts) {
      await db
        .prepare(
          "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT (db_key, col_id, row_id) DO NOTHING"
        )
        .run(v.dbKey, v.colId, v.rowId, JSON.stringify(v.value));
    }
    if (dashboardsBackfilled > 0) {
      await db.prepare(
        "UPDATE dashboard_layouts SET entity = ? WHERE entity IS NULL OR entity = '' OR entity = 'Entity 1'"
      ).run(demoTag);
    }
    if (savedSearchesBackfilled > 0) {
      await db.prepare(
        "UPDATE saved_searches SET entity = ? WHERE entity IS NULL OR entity = '' OR entity = 'Entity 1'"
      ).run(demoTag);
    }
    if (bankFeedTagged > 0 && bankFeedEntity) {
      await db
        .prepare("UPDATE bank_feed_txns SET entity = ? WHERE entity IS NULL OR entity = ''")
        .run(bankFeedEntity);
    }
    for (const u of payroll.updates) await updateSeedRow(db, PAYROLL_DB, u.id, u.cells, actor);
    for (const row of payroll.stubInserts) await insertSeedRow(db, PAY_STUBS_DB, String(row[0]), row, actor);
    for (const u of rolesUpdates) await updateSeedRow(db, ROLES_DB, u.id, u.cells, actor);
    if (pipelineUpdate) await updateSeedRow(db, PIPELINE_DB, pipelineUpdate.id, pipelineUpdate.cells, actor);
    if (pipelineInsert) await insertSeedRow(db, PIPELINE_DB, String(pipelineInsert[0]), pipelineInsert, actor);
    for (const u of bugUpdates) await updateSeedRow(db, BUGS_DB, u.id, u.cells, actor);
    if (demoLocationsMissing.length) await ensureDemoLocations(db, demoTag);
    if (brandKitsMissing.length) await ensureBrandKits(db, { entities: brandKitEntities, demoTag, actor });
    await applyProcessTreeConsolidation(db, processTreePlan, { actor, today });
  };

  // Kept databases are never deleted here (see keptDatabases above).
  // An explicit repair run names them in the summary and leaves
  // every record in place for the All databases restore path.

  const parts: string[] = [];
  for (const item of processTreePlan.items) parts.push(item.charAt(0).toLowerCase() + item.slice(1));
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
  // Retags name every row exactly (High 1), never a bare count.
  for (const r of sweep.retaggedRows) {
    parts.push(`retag ${r.dbKey}/${r.id} "${r.title}" from ${r.from} to ${r.to}`);
  }
  if (sweep.orphanRetagged > sweep.retaggedRows.length) {
    parts.push(`${sweep.orphanRetagged - sweep.retaggedRows.length} more demo rows retagged to the Demo entity`);
  }
  if (sweep.relationsBackfilled) parts.push(`${sweep.relationsBackfilled} relation links backfilled`);
  if (sweep.entityAccessAdded.length) parts.push(`entity access added for ${sweep.entityAccessAdded.join(", ")}`);
  if (sweep.entityAccessFixed.length) parts.push(`entity access fixed for ${sweep.entityAccessFixed.join(", ")}`);
  if (sweep.researchScoped) parts.push(`${sweep.researchScoped} research notes scoped to Entity 2`);
  if (sweep.seedValuesFixed) parts.push(`${sweep.seedValuesFixed} seeded values corrected`);
  if (sweep.restoredRows) parts.push(`${sweep.restoredRows} missing demo rows restored`);
  if (sweep.restoredCrm) parts.push(`${sweep.restoredCrm} missing CRM records restored`);
  if (sweep.chartDuplicatesRemoved) parts.push(`${sweep.chartDuplicatesRemoved} duplicated chart rows removed`);
  if (sweep.bankAccountsRemoved) parts.push(`${sweep.bankAccountsRemoved} closed seeded bank accounts removed`);
  if (sweep.strandedTestNotesRemoved)
    parts.push(
      `${sweep.strandedTestNotesRemoved} stranded test research note${sweep.strandedTestNotesRemoved === 1 ? "" : "s"} removed`
    );
  if (bankFeedTagged) parts.push(`${bankFeedTagged} pooled bank feed rows tagged ${bankFeedEntity}`);
  for (const item of accountingRepairItems) parts.push(item);
  for (const item of brandKitItems) parts.push(item);
  for (const row of starters) parts.push('Add report "' + row.name + '" for ' +
    (brandKitEntities.find(e => e.tag === row.entity)?.legalName || row.entity) + ' (' + row.entity + ')');
  for (const row of starterUpdates) parts.push('Report "' + row.name + '" for ' +
    (brandKitEntities.find(e => e.tag === row.entity)?.legalName || row.entity) + ' (' + row.entity +
    ') counts open deals only: Won and Lost are excluded');
  {
    const namedMurphy = sweep.retaggedRows.filter((r) => r.dbKey.startsWith("website:")).length;
    if (sweep.websiteMurphyRetagged > namedMurphy) {
      parts.push(`${sweep.websiteMurphyRetagged - namedMurphy} website rows scoped to Murphy Bed Plans`);
    }
  }
  if (sweep.websitePagesRescoped) parts.push(`${sweep.websitePagesRescoped} website pages scoped to their owning business`);
  if (dashboardsBackfilled) parts.push(`${dashboardsBackfilled} dashboards scoped to Demo Company`);
  if (savedSearchesBackfilled) parts.push(`${savedSearchesBackfilled} charts and reports scoped to Demo Company`);
  if (keptDatabases.length)
    parts.push(
      `${keptDatabases.length} kept database${keptDatabases.length === 1 ? "" : "s"} left in place (${keptDatabases
        .map((k) => k.key + ", " + k.records + " record" + (k.records === 1 ? "" : "s"))
        .join("; ")}). Restore one as a tab from All databases; the repair never deletes a kept database`
    );
  // Summary coverage (Dec 13, 2026 doctor fix): every planned write
  // kind names itself here, so a changed preview always lists what
  // would change. Pay-run status fixes, column upgrades, and custom
  // column restores previously set changed with no part at all.
  if (payroll.statusesFixed.length)
    parts.push(`${payroll.statusesFixed.length} pay-run status${payroll.statusesFixed.length === 1 ? "" : "es"} corrected`);
  if (sweep.colUpdates.length)
    parts.push(`${sweep.colUpdates.length} table column set${sweep.colUpdates.length === 1 ? "" : "s"} upgraded`);
  if (sweep.customColInserts.length)
    parts.push(`${sweep.customColInserts.length} custom column${sweep.customColInserts.length === 1 ? "" : "s"} restored`);
  if (sweep.customValueInserts.length)
    parts.push(`${sweep.customValueInserts.length} custom value${sweep.customValueInserts.length === 1 ? "" : "s"} restored`);
  if (changed && !parts.length) {
    const writes =
      sweep.updates.length + sweep.inserts.length + sweep.deletes.length + sweep.colUpdates.length +
      sweep.crmUpdates.length + sweep.crmInserts.length + sweep.customValueInserts.length +
      sweep.customColInserts.length + payroll.updates.length + payroll.stubInserts.length +
      rolesUpdates.length + bugUpdates.length + bankFeedTagged;
    parts.push(`${writes} row${writes === 1 ? "" : "s"} updated`);
  }
  const keptNote = keptDatabases.length && !changed
    ? " Kept databases left in place: " + keptDatabases.map((k) => k.key).join(", ") +
      ". Restore one as a tab from All databases; the repair never deletes a kept database."
    : "";
  const summary = (changed
    ? (dryRun ? "Would repair: " : "Repaired: ") + parts.join("; ") + "."
    : "Nothing to repair: pay runs, role counts, pipeline snapshot, bug notes, entity tags, and relation links already agree.") + keptNote;

  const quotes = tablesBefore.get("sales:quotes-and-proposals");
  const lines = tablesBefore.get("sales:quote-lines");
  if (quotes && lines) {
    const ref = colIdx(lines, "Quote");
    const owner = colIdx(lines, "Entity");
    const parentOwner = colIdx(quotes, "Entity");
    for (const [id, cells] of lines.rows) {
      const parent = quotes.rows.get(String(cells[ref + 1] || "").replace(/^@sb:sales:quotes-and-proposals:/, ""));
      if (!parent || (owner >= 0 && parentOwner >= 0 && cells[owner + 1] !== parent[parentOwner + 1])) {
        warnings.push("Quote line " + id + " has no matching quote in this business. Review the link in Sales.");
      }
    }
  }
  warnings.push(...sweep.websiteWarnings);
  warnings.sort();
  const items = changed ? [...new Set([...sweep.websiteRepairItems, ...parts.filter(part =>
    !part.includes("website pages scoped") && !part.includes("kept database"))])].sort() : [];
  const counts = { items: items.length, websitePagesRescoped: sweep.websitePagesRescoped, keptDatabases: keptDatabases.length };
  // Bind confirmation to the actual planned values, even when the labels
  // and counts happen to match an older preview.
  const previewToken = createHash("sha256").update(JSON.stringify({
    items, warnings, counts, sweep, payroll, rolesUpdates, pipelineUpdate, pipelineInsert,
    bugUpdates, bankFeedEntity, bankFeedTagged, dashboardsBackfilled, savedSearchesBackfilled,
    brandKitsMissing, demoLocationsMissing, starters, starterUpdates, processTreePlan,
  })).digest("hex");
  if (!dryRun) {
    if (opts.previewToken !== undefined && opts.previewToken !== previewToken) throw new RepairPreviewChanged();
    if (changed) await applyWrites();
  }
  return {
    changed,
    payroll,
    roles: { updated: rolesUpdated, unknownRoles },
    pipeline: { updated: pipelineUpdated, inserted: pipelineInserted, open: stats.open, value: stats.value, winRate: stats.winRate, label },
    bugs: { fixed: bugsFixed },
    sweep: {
      orphanRetagged: sweep.orphanRetagged,
      retaggedRows: sweep.retaggedRows,
      relationsBackfilled: sweep.relationsBackfilled,
      entityAccessAdded: sweep.entityAccessAdded,
      entityAccessFixed: sweep.entityAccessFixed,
      researchScoped: sweep.researchScoped,
      seedValuesFixed: sweep.seedValuesFixed,
      restoredRows: sweep.restoredRows,
      restoredCrm: sweep.restoredCrm,
      chartDuplicatesRemoved: sweep.chartDuplicatesRemoved,
      bankAccountsRemoved: sweep.bankAccountsRemoved,
      strandedTestNotesRemoved: sweep.strandedTestNotesRemoved,
      websiteMurphyRetagged: sweep.websiteMurphyRetagged,
      websitePagesRescoped: sweep.websitePagesRescoped,
      websiteRepairItems: sweep.websiteRepairItems,
      websiteWarnings: sweep.websiteWarnings,
      accountingRepairItems,
      dashboardsBackfilled,
      savedSearchesBackfilled,
      emptyTestOrphansRemoved: emptyTestOrphans,
      keptDatabases,
    },
    bankFeed: { tagged: bankFeedTagged, entity: bankFeedEntity },
    brandKit: { addedFor: brandKitsMissing },
    processTree: { items: processTreePlan.items, totals: processTreePlan.totals },
    previewToken, warnings, items, counts,
    summary,
  };
}
