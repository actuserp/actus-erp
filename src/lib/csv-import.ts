// CSV import safety (Dec 10, 2026, pre-public four, item 4).
//
// The import is a two-step flow: buildImportPreview parses the file
// against the target database's columns and classifies every row as
// create / duplicate / invalid before anything is written, then the
// import applies only the create rows. A snapshot of the database is
// taken first (src/lib/import-history.ts) so the import can be rolled
// back exactly.
//
// Duplicates are matched on the first base column (usually the title)
// after trimming and lowercasing. A row with an empty first column
// cannot be matched, so it is always created. Blank lines are skipped,
// not imported and not counted as errors.
//
// validateCellValue moved here from src/app/api/seed-rows/cell/route.ts
// (same rules, same messages) so the preview and the single-cell edit
// share one definition of a valid value.

import { getDbRows, parseCsv } from "./saved-search";
import type { ActusDb } from "./db";
import { insertMeta, localToday } from "./crm-server";
import { recordImportHistory, snapshotDatabase } from "./import-history";
import { logCsvImported } from "./audit";
import { scrubSecretSeedRows, redactSecretText } from "./integration-secrets";

// Check a cell value against its column type, returning an error message
// or null when the value fits. Clearing a cell (empty, null, undefined)
// is always allowed. Option membership is only enforced when options are
// stored for the column; a status column with no stored options accepts
// any string, so board drags and flows that write a new stage keep
// working.
//
// Moved here from src/app/api/seed-rows/cell/route.ts (same rules, same
// messages) so the import preview and the single-cell edit share one
// definition of a valid value.
export function cellValueError(type: string, value: unknown, options?: unknown[]): string | null {
  if (value === "" || value === null || value === undefined) return null;
  switch (type) {
    case "number":
    case "percent":
    case "money": {
      if (typeof value === "number") return Number.isFinite(value) ? null : "value must be a number";
      if (typeof value === "string") {
        const n = Number(value.replace(/[$,\s]/g, ""));
        return value.trim() !== "" && Number.isFinite(n) ? null : "value must be a number";
      }
      return "value must be a number";
    }
    case "date": {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return "value must be a YYYY-MM-DD date";
      }
      const [y, m, d] = value.split("-").map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
        ? null
        : "value must be a valid YYYY-MM-DD date";
    }
    case "checkbox": {
      if (typeof value === "boolean" || value === "true" || value === "false") return null;
      return "value must be true or false";
    }
    case "status":
    case "select":
    case "tags": {
      if (!options || !options.length) return null;
      const labels = options.map((o) => (typeof o === "string" ? o : (o as { label?: string }).label ?? ""));
      const values = Array.isArray(value)
        ? value.map((v) => String(v))
        : type === "tags" && typeof value === "string"
          ? value.split(",").map((t) => t.trim()).filter((t) => t !== "")
          : [String(value)];
      const bad = values.filter((v) => !labels.includes(v));
      return bad.length ? "value must be one of: " + labels.join(", ") : null;
    }
    case "email": {
      const v = String(value).trim();
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : "value must be a valid email address";
    }
    case "url": {
      const v = String(value).trim();
      if (/\s/.test(v)) return "value must be a valid URL";
      const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : "https://" + v;
      try {
        const u = new URL(withScheme);
        if (u.protocol !== "http:" && u.protocol !== "https:") return "value must be a valid URL";
        if (!u.hostname.includes(".") && u.hostname !== "localhost") return "value must be a valid URL";
        return null;
      } catch {
        return "value must be a valid URL";
      }
    }
    default:
      return null;
  }
}

/**
 * Normalize a validated cell value for storage (Dec 12, 2026 sweep):
 * money rounds to cents (123.44999999999999 stores as 123.45, never
 * as a float artifact), number and percent strings store as numbers.
 * Everything else passes through unchanged. Clearing stays blank.
 */
export function normalizeCellValue(type: string, value: unknown): unknown {
  if (value === "" || value === null || value === undefined) return value ?? "";
  if (type === "money" || type === "number" || type === "percent") {
    const n = typeof value === "number" ? value : Number(String(value).replace(/[$,%\s]/g, ""));
    if (!Number.isFinite(n)) return value;
    return type === "money" ? Math.round(n * 100) / 100 : n;
  }
  return value;
}

/**
 * A relation value must not link a record to itself (Dec 12, 2026
 * sweep: the relation picker offered the record being edited).
 * Relation values arrive as a marker string ("@sb:<db>:<id>",
 * "@co:<id>"), a bare id, or an array of those.
 */
export function relationSelfLinkError(value: unknown, rowId: string): string | null {
  if (!rowId) return null;
  const values = Array.isArray(value) ? value : [value];
  for (const v of values) {
    const s = String(v ?? "").trim();
    if (s === rowId || s.endsWith(":" + rowId)) {
      return "A record cannot link to itself.";
    }
  }
  return null;
}

/** A short, user-facing form of a cell error for the import preview ("must be a number"). */
export function validateCellValue(type: string | undefined, value: string, options?: unknown[]): string | null {
  const err = cellValueError(type ?? "text", value, options);
  if (!err) return null;
  return err.replace(/^value must be /, "must be ");
}

export type ImportColumn = { id: string; label: string; type: string; custom: boolean; options?: unknown[] };

export type ImportValidationError = { line: number; field: string; value: string; message: string };

export type ImportPreviewRow = {
  line: number;
  cells: unknown[];
  customs: { colId: string; value: string }[];
  key: string;
  action: "create" | "duplicate" | "invalid";
  errors: ImportValidationError[];
};

export type ImportPreview = {
  dbKey: string;
  keyColumn: string;
  columns: ImportColumn[];
  rows: ImportPreviewRow[];
  createCount: number;
  duplicateCount: number;
  invalidCount: number;
  skippedBlank: number;
  /** True when at least one row would be created. */
  valid: boolean;
};

export function normalizeKey(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

/** The mapping the client sends: CSV header -> database column id. */
export type ImportMapping = Record<string, string>;

/** Columns (with stored select/status options) plus the existing first-column values for dedupe. */
export async function loadImportContext(
  db: ActusDb,
  dbKey: string
): Promise<{ columns: ImportColumn[]; existingFirstCells: unknown[] } | null> {
  const data = await getDbRows(db, dbKey);
  if (!data) return null;
  const optionRows = (await db
    .prepare("SELECT col_id, options FROM custom_cols WHERE db_key = ?")
    .all(dbKey)) as { col_id: string; options: string | null }[];
  const optionsByCol = new Map<string, unknown[]>();
  for (const r of optionRows) {
    if (!r.options) continue;
    try {
      const parsed = JSON.parse(r.options) as unknown;
      if (Array.isArray(parsed)) optionsByCol.set(r.col_id, parsed);
    } catch {
      // A malformed options value is ignored here; the cell editor
      // treats it the same way (no membership enforcement).
    }
  }
  const columns: ImportColumn[] = data.cols.map((c) => ({
    id: c.id,
    label: c.label,
    type: c.type,
    custom: !!c.custom,
    options: optionsByCol.get(c.id),
  }));
  const cells = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(dbKey)) as { cells: string }[];
  const existingFirstCells = cells.map((r) => {
    try {
      const arr = JSON.parse(r.cells) as unknown[];
      return arr[1];
    } catch {
      return "";
    }
  });
  return { columns, existingFirstCells };
}

export function buildImportPreview(
  csvText: string,
  dbKey: string,
  columns: ImportColumn[],
  existingFirstCells: unknown[],
  mapping: ImportMapping
): ImportPreview {
  const grid = parseCsv(csvText);
  const header = grid.length > 0 ? grid[0] : [];
  const byId = new Map(columns.map((c) => [c.id, c]));
  const baseCols = columns.filter((c) => !c.custom);
  const baseIdx = new Map(baseCols.map((c, i) => [c.id, i]));
  type ColTarget = { kind: "custom"; colId: string } | { kind: "base"; idx: number } | null;
  const colIdx: ColTarget[] = header.map((h) => {
    const colId = mapping[h];
    if (colId === undefined || colId === null || colId === "") return null;
    const col = byId.get(colId);
    if (!col) return null;
    return col.custom ? { kind: "custom", colId: col.id } : { kind: "base", idx: baseIdx.get(col.id)! };
  });
  const existingKeys = new Set(existingFirstCells.map(normalizeKey));
  const seenKeys = new Set<string>();
  const rows: ImportPreviewRow[] = [];
  let skippedBlank = 0;
  for (const [i, line] of grid.slice(1).entries()) {
    const lineNo = i + 2;
    if (!line.some((c) => c !== "")) {
      skippedBlank += 1;
      continue;
    }
    const cells: unknown[] = new Array(baseCols.length + 1).fill("");
    const customs: { colId: string; value: string }[] = [];
    const errors: ImportValidationError[] = [];
    line.forEach((v, j) => {
      const m = colIdx[j];
      if (!m) return;
      if (m.kind === "custom") {
        customs.push({ colId: m.colId, value: v });
        const col = byId.get(m.colId)!;
        const err = validateCellValue(col.type, v, col.options);
        if (err) errors.push({ line: lineNo, field: col.label, value: v, message: err });
      } else {
        cells[m.idx + 1] = v;
        const col = baseCols[m.idx];
        const err = validateCellValue(col.type, v, col.options);
        if (err) errors.push({ line: lineNo, field: col.label, value: v, message: err });
      }
    });
    const key = normalizeKey(cells[1]);
    let action: ImportPreviewRow["action"];
    if (errors.length > 0) action = "invalid";
    else if (key !== "" && (existingKeys.has(key) || seenKeys.has(key))) action = "duplicate";
    else action = "create";
    if (key !== "") seenKeys.add(key);
    rows.push({ line: lineNo, cells, customs, key, action, errors });
  }
  const createCount = rows.filter((r) => r.action === "create").length;
  const duplicateCount = rows.filter((r) => r.action === "duplicate").length;
  const invalidCount = rows.filter((r) => r.action === "invalid").length;
  return {
    dbKey,
    keyColumn: baseCols[0]?.label ?? "",
    columns,
    rows,
    createCount,
    duplicateCount,
    invalidCount,
    skippedBlank,
    valid: createCount > 0,
  };
}

/** Insert only the preview's create rows, with fresh ids continuing the existing sequence. */
export async function applyImportPreview(
  db: ActusDb,
  dbKey: string,
  preview: ImportPreview,
  actor: string
): Promise<{ imported: number; historyId: string }> {
  const createRows = preview.rows.filter((r) => r.action === "create");
  const snapshot = await snapshotDatabase(db, dbKey);
  const existing = (await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(dbKey)) as { id: string }[];
  const prefix = existing.length ? existing[0].id.replace(/\d+$/, "") : "r";
  let maxNum = 0;
  for (const e of existing) {
    const m = /(\d+)$/.exec(e.id);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  const today = localToday();
  const insert = await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)");
  const insertCustom = await db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
  );
  const maxPos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey)) as {
    m: number;
  };
  let imported = 0;
  // The history row is written inside the same transaction as the rows:
  // an import is never committed without its snapshot and its history.
  let historyId = "";
  await db.exec("BEGIN");
  try {
    for (const row of createRows) {
      const rowId = prefix + String(maxNum + imported + 1);
      const cells = [...row.cells];
      cells[0] = rowId;
      // Audit Batch 1: an import never plants a plaintext secret cell.
      scrubSecretSeedRows(dbKey, [cells as unknown[]]);
      await insert.run(dbKey, rowId, JSON.stringify(cells), maxPos.m + 1 + imported);
      for (const cv of row.customs) await insertCustom.run(dbKey, cv.colId, rowId, JSON.stringify(typeof cv.value === "string" ? redactSecretText(cv.value) : cv.value));
      await insertMeta(db, dbKey, rowId, today, actor);
      imported += 1;
    }
    // Log the import as a job row in databases:data-import-and-export,
    // the same log the old direct import kept. The job number continues
    // from the highest IMP number already logged.
    const jobCells = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'databases:data-import-and-export'").all()) as {
      cells: string;
    }[];
    let impMax = 208;
    for (const j of jobCells) {
      const m = /IMP-(\d+)/.exec(j.cells);
      if (m) impMax = Math.max(impMax, Number(m[1]));
    }
    const jobPos = (await db
      .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'databases:data-import-and-export'")
      .get()) as { m: number };
    const label = preview.columns[0] ? preview.columns[0].label : dbKey;
    const jobId = "die" + String(jobCells.length + 1);
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      "databases:data-import-and-export",
      jobId,
      JSON.stringify([jobId, "IMP-" + (impMax + 1) + " " + label.toLowerCase() + " from CSV", "Import", String(imported), today]),
      jobPos.m + 1
    );
    historyId = await recordImportHistory(db, {
      dbKey,
      kind: "import",
      label: "CSV import into " + dbKey,
      createdBy: actor,
      status: "completed",
      rowsCreated: imported,
      rowsSkipped: preview.duplicateCount,
      rowsInvalid: preview.invalidCount,
      duplicates: preview.duplicateCount,
      snapshot,
      detail: `${imported} created, ${preview.duplicateCount} duplicates skipped, ${preview.invalidCount} invalid rows skipped`,
    });
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  // The import is logged in the audit trail after the commit (Dec 10,
  // 2026, item 7). Best-effort: a failed entry never fails the import.
  await logCsvImported(db, actor, dbKey, imported);
  return { imported, historyId };
}
