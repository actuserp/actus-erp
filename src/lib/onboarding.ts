// Employee onboarding (rank 20, module m20): the hook that turns a hire
// into a per-hire onboarding checklist instance.
//
// The hook runs in the standard record-save path (POST /api/seed-rows/cell
// and POST /api/seed-rows/create), AFTER the save and AFTER the flow
// automation event, following the same pattern: engine errors never fail
// the save. It is deliberately not a second workflow engine: it reads the
// onboarding templates, generates instance + task rows, and recomputes the
// instance progress, all with plain seed-row writes.
//
// Flow:
//   - An applicant in hr:hiring-and-applicants saved with Stage "Hired"
//     gets one onboarding instance in hr:onboarding, generated from the
//     template whose Role matches the applicant's Role, falling back to the
//     "General" template. IDEMPOTENT: an applicant who already has an
//     instance (matched by email, else by name) never gets a second one.
//   - The instance links to the new employee record by the applicant's
//     email: when a hr:employees row carries that email, the instance's
//     Employee cell holds a @sb:hr:employees:<id> relation marker.
//   - A Done toggle on a hr:onboarding-tasks row recomputes the parent
//     instance's Progress ("X of Y steps (P%)") and Overdue counts.

import type { ActusDb } from "./db";
import { localToday } from "./crm-server";
import type { AutomationEffect } from "./automation";

export type OnboardingSaveInput = {
  dbKey: string;
  rowId: string;
  after: unknown[];
};

type SeedRow = { id: string; cells: unknown[] };

const APPLICANTS = "hr:hiring-and-applicants";
const EMPLOYEES = "hr:employees";
const ONBOARDING = "hr:onboarding";
const TEMPLATES = "hr:onboarding-templates";
const TEMPLATE_TASKS = "hr:onboarding-template-tasks";
const TASKS = "hr:onboarding-tasks";

async function colIndex(db: ActusDb, dbKey: string, label: string): Promise<number> {
  const row = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as { cols: string } | undefined;
  if (!row) return -1;
  const cols = JSON.parse(row.cols) as [string, string?][];
  return cols.findIndex((c) => c[0] === label);
}

async function readRows(db: ActusDb, dbKey: string): Promise<SeedRow[]> {
  const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(dbKey)) as {
    id: string;
    cells: string;
  }[];
  return rows.map((r) => ({ id: r.id, cells: JSON.parse(r.cells) as unknown[] }));
}

async function nextPosition(db: ActusDb, dbKey: string): Promise<number> {
  const row = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey)) as {
    m: number;
  };
  return row.m + 1;
}

async function insertSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<void> {
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    dbKey,
    id,
    JSON.stringify(cells),
    await nextPosition(db, dbKey)
  );
  await db.prepare(
    "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT (db_key, row_id) DO UPDATE SET created_at = EXCLUDED.created_at, created_by = EXCLUDED.created_by, " +
      "updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by"
  ).run(dbKey, id, localToday(), "Ron Burgundy", localToday(), "Ron Burgundy");
}

async function updateSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<void> {
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, id);
  await db.prepare("UPDATE record_meta SET updated_at = ?, updated_by = ? WHERE db_key = ? AND row_id = ?").run(
    localToday(),
    "Ron Burgundy",
    dbKey,
    id
  );
}

function addDays(iso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return localToday();
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  const p = (n: number) => (n < 10 ? "0" : "") + n;
  return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate());
}

function asText(v: unknown): string {
  return v == null ? "" : String(v);
}

function parseMarker(cell: unknown): { module: string; key: string; id: string } | null {
  if (typeof cell !== "string" || cell.charAt(0) !== "@") return null;
  const p = cell.slice(1).split(":");
  if (p[0] !== "sb" || p.length < 4) return null;
  return { module: p[1], key: p[2], id: p[3] };
}

// Role -> person, from the employee directory, so a template task owned by
// a role resolves to the person holding that role today.
async function roleToPerson(db: ActusDb): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const nameIdx = await colIndex(db, EMPLOYEES, "Employee");
  const roleIdx = await colIndex(db, EMPLOYEES, "Role");
  if (nameIdx < 0 || roleIdx < 0) return out;
  for (const row of await readRows(db, EMPLOYEES)) {
    const person = asText(row.cells[nameIdx + 1]);
    const r = asText(row.cells[roleIdx + 1]).trim();
    if (person && r && !out.has(r)) out.set(r, person);
  }
  return out;
}

async function findEmployeeIdByEmail(db: ActusDb, email: string): Promise<string | null> {
  if (!email) return null;
  const emailIdx = await colIndex(db, EMPLOYEES, "Email");
  if (emailIdx < 0) return null;
  for (const row of await readRows(db, EMPLOYEES)) {
    if (asText(row.cells[emailIdx + 1]).trim().toLowerCase() === email.trim().toLowerCase()) return row.id;
  }
  return null;
}

async function findInstance(db: ActusDb, name: string, email: string): Promise<SeedRow | null> {
  const nameIdx = await colIndex(db, ONBOARDING, "New hire");
  const emailIdx = await colIndex(db, ONBOARDING, "Email");
  if (nameIdx < 0) return null;
  for (const row of await readRows(db, ONBOARDING)) {
    if (email && emailIdx >= 0 && asText(row.cells[emailIdx + 1]).trim().toLowerCase() === email.trim().toLowerCase()) {
      return row;
    }
    if (name && asText(row.cells[nameIdx + 1]).trim().toLowerCase() === name.trim().toLowerCase()) return row;
  }
  return null;
}

async function recomputeInstance(db: ActusDb, instanceId: string): Promise<AutomationEffect[]> {
  const ob = (await readRows(db, ONBOARDING)).find((r) => r.id === instanceId);
  if (!ob) return [];
  const progressIdx = await colIndex(db, ONBOARDING, "Progress");
  const overdueIdx = await colIndex(db, ONBOARDING, "Overdue");
  if (progressIdx < 0) return [];
  const marker = `@sb:${ONBOARDING}:${instanceId}`;
  const dueIdx = await colIndex(db, TASKS, "Due");
  const doneIdx = await colIndex(db, TASKS, "Done");
  const onbIdx = await colIndex(db, TASKS, "Onboarding");
  if (onbIdx < 0 || doneIdx < 0) return [];
  let total = 0;
  let done = 0;
  let overdue = 0;
  const today = localToday();
  for (const task of await readRows(db, TASKS)) {
    if (asText(task.cells[onbIdx + 1]) !== marker) continue;
    total++;
    const isDone = task.cells[doneIdx + 1] === true || task.cells[doneIdx + 1] === "true";
    if (isDone) {
      done++;
    } else if (dueIdx >= 0) {
      const due = asText(task.cells[dueIdx + 1]);
      if (due && due < today) overdue++;
    }
  }
  const pct = total ? Math.round((done * 100) / total) : 0;
  ob.cells[progressIdx + 1] = `${done} of ${total} steps (${pct}%)`;
  if (overdueIdx >= 0) ob.cells[overdueIdx + 1] = `${overdue} overdue`;
  await updateSeedRow(db, ONBOARDING, ob.id, ob.cells);
  return [
    {
      kind: "record.created",
      dbKey: ONBOARDING,
      message: `Onboarding progress updated: ${done} of ${total} steps complete.`,
    },
  ];
}

// Generate one onboarding instance for a hired applicant. Returns the
// effects (client refreshes the onboarding tables) or [] when nothing was
// generated: no matching template, or the applicant already has one.
async function generateInstance(db: ActusDb, applicant: SeedRow): Promise<AutomationEffect[]> {
  const candIdx = await colIndex(db, APPLICANTS, "Candidate");
  const roleIdx = await colIndex(db, APPLICANTS, "Role");
  const emailIdx = await colIndex(db, APPLICANTS, "Email");
  if (candIdx < 0 || roleIdx < 0) return [];
  const name = asText(applicant.cells[candIdx + 1]).trim();
  const role = asText(applicant.cells[roleIdx + 1]).trim();
  const email = emailIdx >= 0 ? asText(applicant.cells[emailIdx + 1]).trim() : "";
  if (!name) return [];
  // Idempotency: never a second instance for the same applicant. A
  // pre-existing instance still gets linked to the employee record the
  // hire automation just created: automation runs before this hook, so
  // the employee row already exists by the time we get here. Without
  // this the instance's Employee cell stays blank on a re-hire of an
  // applicant who already had a seeded instance.
  const existing = await findInstance(db, name, email);
  if (existing) {
    const obEmpIdx = await colIndex(db, ONBOARDING, "Employee");
    const employeeId = await findEmployeeIdByEmail(db, email);
    if (obEmpIdx >= 0 && employeeId && !asText(existing.cells[obEmpIdx + 1])) {
      existing.cells[obEmpIdx + 1] = `@sb:${EMPLOYEES}:${employeeId}`;
      await updateSeedRow(db, ONBOARDING, existing.id, existing.cells);
      return [
        { kind: "record.created", dbKey: ONBOARDING, message: "Onboarding linked to the new employee record." },
      ];
    }
    return [];
  }

  // Template whose Role matches the posting's role, else the General
  // (default) template, else the first template.
  const templates = await readRows(db, TEMPLATES);
  const tplNameIdx = await colIndex(db, TEMPLATES, "Template");
  const tplRoleIdx = await colIndex(db, TEMPLATES, "Role");
  if (!templates.length || tplNameIdx < 0 || tplRoleIdx < 0) return [];
  const match =
    templates.find((t) => asText(t.cells[tplRoleIdx + 1]).trim().toLowerCase() === role.toLowerCase()) ??
    templates.find((t) => asText(t.cells[tplRoleIdx + 1]).trim().toLowerCase() === "general") ??
    templates[0];
  const templateName = asText(match.cells[tplNameIdx + 1]);
  const templateMarker = `@sb:${TEMPLATES}:${match.id}`;

  const starts = localToday();
  const instanceId = "ob" + Date.now().toString(36);
  const obNameIdx = await colIndex(db, ONBOARDING, "New hire");
  const obCheckIdx = await colIndex(db, ONBOARDING, "Checklist");
  const obProgIdx = await colIndex(db, ONBOARDING, "Progress");
  const obStartsIdx = await colIndex(db, ONBOARDING, "Starts");
  const obEmailIdx = await colIndex(db, ONBOARDING, "Email");
  const obTplIdx = await colIndex(db, ONBOARDING, "Template");
  const obEmpIdx = await colIndex(db, ONBOARDING, "Employee");
  const obOverIdx = await colIndex(db, ONBOARDING, "Overdue");
  if (obNameIdx < 0 || obCheckIdx < 0 || obProgIdx < 0 || obStartsIdx < 0) return [];
  const obCols = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(ONBOARDING)) as { cols: string };
  const obColCount = (JSON.parse(obCols.cols) as unknown[]).length;
  const cells: unknown[] = [instanceId];
  for (let i = 0; i < obColCount; i++) cells.push("");
  cells[obNameIdx + 1] = name;
  cells[obCheckIdx + 1] = templateName;
  cells[obStartsIdx + 1] = starts;
  if (obEmailIdx >= 0) cells[obEmailIdx + 1] = email;
  if (obTplIdx >= 0) cells[obTplIdx + 1] = templateName;
  if (obOverIdx >= 0) cells[obOverIdx + 1] = "0 overdue";
  const employeeId = await findEmployeeIdByEmail(db, email);
  if (employeeId && obEmpIdx >= 0) cells[obEmpIdx + 1] = `@sb:${EMPLOYEES}:${employeeId}`;

  // Template tasks -> instance tasks, owners resolved role -> person,
  // due dates relative to the start date.
  const ttTaskIdx = await colIndex(db, TEMPLATE_TASKS, "Task");
  const ttTplIdx = await colIndex(db, TEMPLATE_TASKS, "Template");
  const ttOwnerIdx = await colIndex(db, TEMPLATE_TASKS, "Owner role");
  const ttDueIdx = await colIndex(db, TEMPLATE_TASKS, "Due day");
  const tTaskIdx = await colIndex(db, TASKS, "Task");
  const tOnbIdx = await colIndex(db, TASKS, "Onboarding");
  const tOwnerIdx = await colIndex(db, TASKS, "Owner");
  const tDueIdx = await colIndex(db, TASKS, "Due");
  const tDoneIdx = await colIndex(db, TASKS, "Done");
  const templateTasks = (await readRows(db, TEMPLATE_TASKS)).filter(
    (t) => ttTplIdx >= 0 && asText(t.cells[ttTplIdx + 1]) === templateMarker
  );
  const people = await roleToPerson(db);
  const taskCols = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(TASKS)) as { cols: string } | undefined;
  const taskColCount = taskCols ? (JSON.parse(taskCols.cols) as unknown[]).length : 0;

  await insertSeedRow(db, ONBOARDING, instanceId, cells);
  let made = 0;
  for (let i = 0; i < templateTasks.length; i++) {
    const t = templateTasks[i];
    const taskCells: unknown[] = ["ot" + Date.now().toString(36) + i];
    for (let c = 0; c < taskColCount; c++) taskCells.push("");
    if (tTaskIdx >= 0) taskCells[tTaskIdx + 1] = asText(t.cells[ttTaskIdx + 1]);
    if (tOnbIdx >= 0) taskCells[tOnbIdx + 1] = `@sb:${ONBOARDING}:${instanceId}`;
    if (tOwnerIdx >= 0) {
      const ownerRole = ttOwnerIdx >= 0 ? asText(t.cells[ttOwnerIdx + 1]).trim() : "";
      taskCells[tOwnerIdx + 1] = people.get(ownerRole) ?? "Ron Burgundy";
    }
    if (tDueIdx >= 0) {
      const day = ttDueIdx >= 0 ? Number(asText(t.cells[ttDueIdx + 1])) || 0 : 0;
      taskCells[tDueIdx + 1] = addDays(starts, day);
    }
    if (tDoneIdx >= 0) taskCells[tDoneIdx + 1] = "false";
    await insertSeedRow(db, TASKS, String(taskCells[0]), taskCells);
    made++;
  }
  // Progress now reflects the generated tasks.
  const effects = await recomputeInstance(db, instanceId);
  return [
    {
      kind: "record.created",
      dbKey: ONBOARDING,
      rowId: instanceId,
      message: `Onboarding started for ${name}: ${made} tasks from the ${templateName} template.`,
    },
    { kind: "record.created", dbKey: TASKS, message: `${made} onboarding tasks created for ${name}.` },
    ...effects,
  ];
}

// A new employee row links any existing onboarding instance that carries
// the same email (the hire may have been recorded before the employee row).
async function linkEmployee(db: ActusDb, employee: SeedRow): Promise<AutomationEffect[]> {
  const emailIdx = await colIndex(db, EMPLOYEES, "Email");
  if (emailIdx < 0) return [];
  const email = asText(employee.cells[emailIdx + 1]).trim();
  if (!email) return [];
  const obEmailIdx = await colIndex(db, ONBOARDING, "Email");
  const obEmpIdx = await colIndex(db, ONBOARDING, "Employee");
  if (obEmailIdx < 0 || obEmpIdx < 0) return [];
  const marker = `@sb:${EMPLOYEES}:${employee.id}`;
  let linked = false;
  for (const inst of await readRows(db, ONBOARDING)) {
    if (asText(inst.cells[obEmailIdx + 1]).trim().toLowerCase() !== email.toLowerCase()) continue;
    if (asText(inst.cells[obEmpIdx + 1])) continue;
    inst.cells[obEmpIdx + 1] = marker;
    await updateSeedRow(db, ONBOARDING, inst.id, inst.cells);
    linked = true;
  }
  return linked
    ? [{ kind: "record.created", dbKey: ONBOARDING, message: "Onboarding linked to the new employee record." }]
    : [];
}

// The onboarding hook for the record-save path. Call after the save (and
// after the automation event); errors never fail the save, so callers wrap
// this in try/catch. Returns client effects for the tables it touched.
export async function handleOnboardingSave(db: ActusDb, input: OnboardingSaveInput): Promise<AutomationEffect[]> {
  if (input.dbKey === APPLICANTS) {
    const stageIdx = await colIndex(db, APPLICANTS, "Stage");
    if (stageIdx < 0) return [];
    if (asText(input.after[stageIdx + 1]).trim().toLowerCase() !== "hired") return [];
    return await generateInstance(db, { id: input.rowId, cells: input.after });
  }
  if (input.dbKey === EMPLOYEES) {
    return await linkEmployee(db, { id: input.rowId, cells: input.after });
  }
  if (input.dbKey === TASKS) {
    const onbIdx = await colIndex(db, TASKS, "Onboarding");
    if (onbIdx < 0) return [];
    const marker = parseMarker(input.after[onbIdx + 1]);
    if (!marker || marker.module !== "hr" || marker.key !== "onboarding") return [];
    return await recomputeInstance(db, marker.id);
  }
  return [];
}
