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
  stubs: CanonicalStub[];
};

export const CANONICAL_PAY_STUBS: CanonicalPayStubs[] = [
  {
    runId: "pay2",
    runLabel: "PR-2026-23",
    period: "Nov 9 to Nov 22",
    seedGross: 8610,
    gross: 8610,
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
    "Paid",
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
    if (String(r[4] || "") !== "Paid" || stubRunIds.has(id)) continue;
    const canonical = CANONICAL_PAY_STUBS.find((c) => c.runId === id);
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

  const changed =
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
  const summary = changed
    ? (dryRun ? "Would repair: " : "Repaired: ") + parts.join("; ") + "."
    : "Nothing to repair: pay runs, role counts, pipeline snapshot, and bug notes already agree.";

  return {
    changed,
    payroll,
    roles: { updated: rolesUpdated, unknownRoles },
    pipeline: { updated: pipelineUpdated, inserted: pipelineInserted, open: stats.open, value: stats.value, winRate: stats.winRate, label },
    bugs: { fixed: bugsFixed },
    summary,
  };
}
