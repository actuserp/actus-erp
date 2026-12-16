// Supply / demand / operations process categories (Dec 12, 2026).
//
// Brendan's tie-together: the growth side of a business is the demand
// side (how customers get acquired) and the fulfilment side is the
// supply side (what happens after the sale). Every workflow and
// process tree carries one category so the process tree reads at a
// glance and the constraints finder can name the processes sitting
// on the constrained side. Business operations is the third
// category: payroll, bookkeeping, hiring, and the other internal
// work that supports both sides at small-business scale.
//
// The category lives in a select custom column ("category") on the
// two workflow databases, so it is editable in the record drawer,
// the workflow builder, and the process tree canvas, and the chart
// views can group and count by it with no extra work. Fresh installs
// get the column and demo values from seed-data/custom-columns.json.
// Existing installs get them from ensureProcessCategoryColumns,
// which only inserts what is missing and never overwrites a value a
// user set. No migration: custom_cols and custom_values already
// exist on every install.

import type { ActusDb } from "./db";
import { getDbRows } from "./saved-search";

export const PROCESS_CATEGORIES = ["Demand", "Supply", "Operations"] as const;
export type ProcessCategory = (typeof PROCESS_CATEGORIES)[number];

export const CATEGORY_COL_ID = "category";
export const CATEGORY_DB_KEYS = ["workflows:workflows", "workflows:process-maps"] as const;

// Canonical columns for the two process databases, matching
// seed-data/seed.json. An older install can reach the app with the
// process trees list database missing while saved trees and workflow
// links still exist. The ensure step restores the database shell so
// the list, the category strip, and category saves have a home.
// Existing rows and columns stay untouched.
export const PROCESS_DB_COLS: Record<(typeof CATEGORY_DB_KEYS)[number], [string, string?][]> = {
  "workflows:workflows": [
    ["Workflow"],
    ["Trigger", "chip"],
    ["Runs"],
    ["Status", "chip"],
    ["Due", "date"],
    ["Role", "chip"],
    ["Entity"],
  ],
  "workflows:process-maps": [["Process tree"], ["Steps"], ["Owner"], ["Updated", "date"], ["Entity"]],
};

// Okabe and Ito colorblind-conscious hues, darkened for text on a
// light chip: blue for demand, vermillion for supply, bluish green
// for operations. The solid color is the legend dot and tree accent;
// bg and fg are the chip pair, mirrored in seed-data/stage-colors.json.
export const CATEGORY_COLORS: Record<ProcessCategory, { solid: string; bg: string; fg: string }> = {
  Demand: { solid: "#0072b2", bg: "#dcecf7", fg: "#00517f" },
  Supply: { solid: "#d55e00", bg: "#fbe7d7", fg: "#8f3f00" },
  Operations: { solid: "#009e73", bg: "#d9f0e7", fg: "#00664a" },
};

export const CATEGORY_DEFINITIONS: Record<ProcessCategory, string> = {
  Demand: "How customers get acquired: marketing, sales, quoting, and follow-up before the sale.",
  Supply: "How the work gets delivered after the sale: production, fulfilment, service delivery, and support.",
  Operations: "The internal work that supports both sides: admin, finance, hiring, and housekeeping.",
};

export function isProcessCategory(value: unknown): value is ProcessCategory {
  return value === "Demand" || value === "Supply" || value === "Operations";
}

/**
 * Some installs carry Category as a plain seed column as well as the
 * custom select column. Fill that cell too, so the table never shows
 * No value beside a category the user just picked. Returns a copy.
 */
export function applyCategoryToCells(
  cols: [string, string?][],
  cells: unknown[],
  category: unknown
): unknown[] {
  const out = cells.slice();
  if (!isProcessCategory(category)) return out;
  cols.forEach((col, i) => {
    if (col[0] === "Category") out[i + 1] = category;
  });
  return out;
}

/**
 * Delete the saved canvas behind a process tree list row. The list
 * row and the canvas are two records for one tree: deleting only
 * the row left the canvas behind, and the list rebuilt the tree
 * from the canvas on the next load, with no category. Workflow
 * links to the deleted tree clear as well. Runs inside the
 * caller's transaction when there is one.
 */
export async function deleteProcessTreeCanvas(
  db: ActusDb,
  rowId: string
): Promise<{ deletedMapIds: string[] }> {
  let maps: { id: string }[] = [];
  try {
    maps = (await db
      .prepare("SELECT id FROM process_maps WHERE id = ? OR seed_key = ?")
      .all(rowId, rowId)) as { id: string }[];
  } catch {
    // An install without the maps table has no canvas to delete.
    return { deletedMapIds: [] };
  }
  const deletedMapIds = [...new Set([rowId, ...maps.map((m) => m.id)])];
  for (const mapId of deletedMapIds) {
    await db.prepare("DELETE FROM process_maps WHERE id = ?").run(mapId);
    await db
      .prepare("DELETE FROM custom_values WHERE db_key = 'workflows:process-maps' AND row_id = ?")
      .run(mapId);
    // A workflow linked to this tree keeps its other fields. Only
    // the tree link clears, so it never points at a deleted tree.
    await db
      .prepare(
        "DELETE FROM custom_values WHERE db_key = 'workflows:workflows' AND col_id = 'map' AND value = ?"
      )
      .run(JSON.stringify(mapId));
  }
  return { deletedMapIds };
}

// ---------------------------------------------------------------------------
// Department default mapping. Explicit and ordered: the first row whose
// keywords appear in the department (or, when there is no department,
// in the process title) wins. Marketing and sales bring demand in;
// fulfilment, production, and service delivery supply the work; admin,
// finance, and HR keep the business running. Anything unmatched reads
// as Operations, the safe default for internal work, and the user can
// change it wherever the process is edited.
// ---------------------------------------------------------------------------

export const DEPARTMENT_CATEGORY_MAP: { keywords: string[]; category: ProcessCategory }[] = [
  {
    keywords: ["marketing", "advertising", "sales", "lead", "quote", "proposal", "content", "seo", "social", "referral", "review request", "follow up", "follow-up"],
    category: "Demand",
  },
  {
    keywords: ["fulfilment", "fulfillment", "production", "manufacturing", "delivery", "dispatch", "field service", "service delivery", "installation", "repair", "warranty", "returns", "support", "job completion", "stock", "inventory", "supplier", "purchasing", "quality"],
    category: "Supply",
  },
  {
    keywords: ["admin", "finance", "accounting", "bookkeeping", "invoice reminder", "billing", "payroll", "hr", "human resources", "hiring", "onboarding", "month-end", "month end", "close", "compliance", "operations"],
    category: "Operations",
  },
];

export function defaultCategoryFor(input: { department?: string; title?: string }): ProcessCategory {
  const department = (input.department ?? "").toLowerCase();
  const title = (input.title ?? "").toLowerCase();
  for (const text of [department, title]) {
    if (!text) continue;
    for (const row of DEPARTMENT_CATEGORY_MAP) {
      if (row.keywords.some((k) => text.includes(k))) return row.category;
    }
  }
  return "Operations";
}

// ---------------------------------------------------------------------------
// Seeded demo categories. The demo workflows and process trees ship
// categorized so a fresh install reads correctly and an existing
// install backfills the same values where the user has set nothing.
// ---------------------------------------------------------------------------

export const SEEDED_PROCESS_CATEGORIES: Record<string, Record<string, ProcessCategory>> = {
  "workflows:workflows": {
    wf1: "Demand", // New lead follow up
    wf2: "Operations", // Invoice reminder ladder
    wf3: "Supply", // Job completion checklist
    wf4: "Demand", // Review request
    wf5: "Supply", // Weekly stock count
    wf6: "Operations", // New hire onboarding
    wf7: "Operations", // Month-end close
    wf8: "Demand", // Quote follow-up nudge
    "wf-tree-pm5": "Demand", // Quote to cash branch workflow
    "wf-tree-pm6": "Supply", // Supplier onboarding branch workflow
    "wf-tree-pm7": "Supply", // Warranty claim flow branch workflow
    "wf-tree-pm8": "Operations", // Month end close branch workflow
    "wf-tree-pm-e1-onboarding": "Supply", // Client onboarding branch workflow
  },
  "workflows:process-maps": {
    pm1: "Demand", // Lead to paid invoice starts on the demand side
    pm2: "Supply", // Job delivery
    pm3: "Operations", // New hire onboarding
    pm4: "Supply", // Returns handling
    pm5: "Demand", // Quote to cash starts with the quote
    pm6: "Supply", // Supplier onboarding feeds delivery
    pm7: "Supply", // Warranty claim flow
    pm8: "Operations", // Month end close
    "pm-e1-onboarding": "Supply", // Client onboarding delivers the sale
  },
};

export function categoryColumnOptions(): { label: ProcessCategory; color: string }[] {
  return PROCESS_CATEGORIES.map((label) => ({ label, color: CATEGORY_COLORS[label].solid }));
}

/**
 * Make sure both workflow databases carry the Category select column
 * and that seeded demo rows have their category where the user has
 * set nothing. Idempotent: a second run changes nothing, and a value
 * a user picked is never overwritten. Returns what changed so tests
 * and logs can see it.
 */
export async function ensureProcessCategoryColumns(
  db: ActusDb
): Promise<{ columnsAdded: number; valuesBackfilled: number }> {
  let columnsAdded = 0;
  let valuesBackfilled = 0;
  for (const dbKey of CATEGORY_DB_KEYS) {
    const dbRow = (await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get(dbKey)) as
      | { key: string }
      | undefined;
    if (!dbRow) {
      const colon = dbKey.indexOf(":");
      await db
        .prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)")
        .run(dbKey, dbKey.slice(0, colon), dbKey.slice(colon + 1), JSON.stringify(PROCESS_DB_COLS[dbKey]));
    }
    const existing = (await db
      .prepare("SELECT col_id FROM custom_cols WHERE db_key = ? AND col_id = ?")
      .get(dbKey, CATEGORY_COL_ID)) as { col_id: string } | undefined;
    if (!existing) {
      const maxPos = (await db
        .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM custom_cols WHERE db_key = ?")
        .get(dbKey)) as { m: number };
      await db
        .prepare(
          "INSERT INTO custom_cols (db_key, col_id, label, type, options, target, multi, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .run(dbKey, CATEGORY_COL_ID, "Category", "select", JSON.stringify(categoryColumnOptions()), null, null, maxPos.m + 1);
      columnsAdded += 1;
    }
    for (const [rowId, category] of Object.entries(SEEDED_PROCESS_CATEGORIES[dbKey])) {
      const row = (await db.prepare("SELECT id FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, rowId)) as
        | { id: string }
        | undefined;
      if (!row) continue;
      const value = (await db
        .prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = ? AND row_id = ?")
        .get(dbKey, CATEGORY_COL_ID, rowId)) as { value: string | null } | undefined;
      if (value) continue; // A stored value, even blank, is the user's call.
      await db
        .prepare("INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?)")
        .run(dbKey, CATEGORY_COL_ID, rowId, JSON.stringify(category));
      valuesBackfilled += 1;
    }
  }
  return { columnsAdded, valuesBackfilled };
}

// ---------------------------------------------------------------------------
// Reading processes for the constraints finder and the tree summary.
// A process is a workflow record or a process tree record. Pain is
// the closest existing signal: workflow runs for workflows, recorded
// steps for process trees. Higher pain ranks first on the
// constrained side, because that is where the jam costs the most.
// ---------------------------------------------------------------------------

export type CategorizedProcess = {
  id: string;
  title: string;
  kind: "workflow" | "process tree";
  category: ProcessCategory | "";
  pain: number;
  painLabel: string;
  href: string;
  // Batch B (ID 28): queue behind the process, when the record
  // carries hours or a due date, so the limiting step ranks by
  // queued hours and missed dates instead of pain alone.
  queuedHours?: number;
  overdueCount?: number;
  due?: string;
};

export type CategoryCounts = Record<ProcessCategory, number> & { uncategorized: number; total: number };

export function countCategories(processes: CategorizedProcess[]): CategoryCounts {
  const counts: CategoryCounts = { Demand: 0, Supply: 0, Operations: 0, uncategorized: 0, total: processes.length };
  for (const p of processes) {
    if (isProcessCategory(p.category)) counts[p.category] += 1;
    else counts.uncategorized += 1;
  }
  return counts;
}

export function categoryShare(counts: CategoryCounts): Record<ProcessCategory, number> {
  const categorized = counts.Demand + counts.Supply + counts.Operations;
  const share = (n: number) => (categorized === 0 ? 0 : Math.round((n / categorized) * 100));
  return { Demand: share(counts.Demand), Supply: share(counts.Supply), Operations: share(counts.Operations) };
}

/** Processes on one side, most painful first, title as the tiebreak. */
export function processesOnSide(processes: CategorizedProcess[], side: ProcessCategory): CategorizedProcess[] {
  return processes
    .filter((p) => p.category === side)
    .sort((a, b) => b.pain - a.pain || a.title.localeCompare(b.title));
}

function str(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[$,]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

/**
 * Load workflows and process trees for one entity, with categories.
 * Rows for another entity are left out when the database carries an
 * Entity column, the same rule the constraints loader follows.
 */
export async function loadCategorizedProcesses(
  db: ActusDb,
  entityLabel: string | null = null
): Promise<CategorizedProcess[]> {
  const out: CategorizedProcess[] = [];
  const sources: { dbKey: string; kind: CategorizedProcess["kind"]; painLabel: string; hrefBase: string }[] = [
    { dbKey: "workflows:workflows", kind: "workflow", painLabel: "runs", hrefBase: "/erp#/workflows/workflows/" },
    { dbKey: "workflows:process-maps", kind: "process tree", painLabel: "steps", hrefBase: "/erp#/workflows/process-maps/" },
  ];
  for (const source of sources) {
    let data: Awaited<ReturnType<typeof getDbRows>>;
    try {
      data = await getDbRows(db, source.dbKey);
    } catch {
      continue;
    }
    if (!data) continue;
    const byLabel = new Map(data.cols.map((c) => [c.label, c.id]));
    const titleId = data.cols[0]?.id;
    const entityId = byLabel.get("Entity");
    const painId = byLabel.get(source.kind === "workflow" ? "Runs" : "Steps");
    const hoursId = byLabel.get("Queued hours") ?? byLabel.get("Booked hours") ?? byLabel.get("Hours");
    const dueId = byLabel.get("Due");
    for (const row of data.rows) {
      if (entityLabel && entityId) {
        const ent = str(row.values[entityId]);
        if (ent !== "" && ent !== entityLabel) continue;
      }
      // The custom select column is the home for the category. A
      // plain Category seed column, or a Category column a user
      // added under another id, still counts when it holds a value,
      // so a picked category never reads back as uncategorized.
      const categoryId = byLabel.get("Category");
      const category = isProcessCategory(row.values[CATEGORY_COL_ID])
        ? row.values[CATEGORY_COL_ID]
        : categoryId
          ? row.values[categoryId]
          : "";
      const pain = painId ? num(row.values[painId]) : 0;
      const due = dueId ? str(row.values[dueId]) : "";
      const today = new Date().toISOString().slice(0, 10);
      out.push({
        id: row.id,
        title: titleId ? str(row.values[titleId]) || row.id : row.id,
        kind: source.kind,
        category: isProcessCategory(category) ? category : "",
        pain,
        painLabel: `${pain} ${source.painLabel}`,
        queuedHours: hoursId ? num(row.values[hoursId]) : 0,
        overdueCount: due !== "" && due < today ? 1 : 0,
        due,
        href: source.hrefBase + row.id,
      });
    }
  }
  return out;
}
