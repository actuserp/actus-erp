import { getDb, withDbTransaction } from "@/lib/db";
import { getSessionUser, supabaseAuthConfigured } from "@/lib/auth";
import { jsonResponse, parseDbKey, touchMeta } from "@/lib/crm-server";
import { firstNonEditableColumn, resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, AUDIT_IMMUTABLE_ERROR, actorName, auditDbLabel, isAuditTrailDb, logAudit, seedRowEntity } from "@/lib/audit";
import { cellValueError, normalizeCellValue, relationSelfLinkError } from "@/lib/csv-import";
import {
  applyCategoryToCells,
  ensureProcessCategoryColumns,
  isProcessCategory,
} from "@/lib/process-categories";
import { guardSeedRowWrite, seedCols, seedRowCells, adminOnlySeedDbDenial } from "@/lib/write-guards";
import { syncRelationAfterValueEdit } from "@/lib/relation-columns";

export const dynamic = "force-dynamic";

// Set the value of a user-added column on one seeded row. Seeded rows are
// plain arrays, so custom-column values live in custom_values, not in the
// row itself. The value is validated against the column type on the
// server (Dec 12, 2026 sweep: "abc" in a Number column used to clear
// the value silently), money rounds to cents, a relation may not link
// a record to itself, and the change is audited under the real actor.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; colId?: string; rowId?: string; value?: unknown; actor?: string };
  if (typeof body.dbKey !== "string" || typeof body.colId !== "string" || typeof body.rowId !== "string") {
    return jsonResponse({ error: "dbKey, colId and rowId required" }, 400);
  }
  if (isAuditTrailDb(body.dbKey)) return jsonResponse({ error: AUDIT_IMMUTABLE_ERROR }, 403);
  const db = getDb();
  // Category saves for a workflow or process tree need the Category
  // column and the database shell in place first. Without them the
  // save below stored a value no list could read, or failed against
  // a missing database, and the tree read uncategorized on reload.
  const isProcessCategorySave =
    (body.dbKey === "workflows:workflows" || body.dbKey === "workflows:process-maps") &&
    body.colId === "category";
  if (isProcessCategorySave) {
    if (body.value !== undefined && body.value !== "" && body.value !== null && !isProcessCategory(body.value)) {
      return jsonResponse({ error: "Category must be Demand, Supply, or Operations." }, 400);
    }
    await ensureProcessCategoryColumns(db);
  }
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed || parsed.kind !== "seed") return jsonResponse({ error: "unknown seeded database" }, 404);
  const session = await getSessionUser(request);
  // Same identity rule as POST /api/seed-rows (security review
  // high 3): with auth configured, no Active profile means 401 and
  // the body actor name is never trusted; local no-auth keeps the
  // actor fallback.
  if (supabaseAuthConfigured() && !session) {
    return jsonResponse({ error: "Not signed in" }, 401);
  }
  const caller = await resolveActingUser(db, session, session ? null : body.actor);
  const denial = adminOnlySeedDbDenial(body.dbKey, caller?.role);
  if (denial) return jsonResponse({ error: denial }, 403);
  if (caller && caller.role !== "Admin") {
    const checkedCols = [body.colId];
    if (parsed.key === "projects:tasks" && body.colId === "assignee") {
      const taskCols = (await seedCols(db, parsed.key)) || [];
      const assignedIdx = taskCols.findIndex((c) => c[0] === "Assigned to");
      if (assignedIdx >= 0) checkedCols.push("c" + assignedIdx);
    }
    const denied = await firstNonEditableColumn(db, parsed.key, checkedCols, caller);
    if (denied) return jsonResponse({ error: "Column \"" + denied + "\" is read-only for your role." }, 403);
  }
  const col = (await db
    .prepare("SELECT label, type, options FROM custom_cols WHERE db_key = ? AND col_id = ?")
    .get(parsed.key, body.colId)) as { label: string; type: string; options: string | null } | undefined;
  const type = col?.type ?? "text";
  if (type === "formula") {
    return jsonResponse({ error: "Formula columns are computed and cannot be edited directly." }, 400);
  }
  let options: unknown[] | undefined;
  if (col?.options) {
    try {
      const parsedOptions = JSON.parse(col.options) as unknown;
      if (Array.isArray(parsedOptions)) options = parsedOptions;
    } catch {
      options = undefined;
    }
  }
  const valueError = cellValueError(type, body.value ?? "", options);
  if (valueError) return jsonResponse({ error: valueError }, 400);
  if (type === "relation") {
    const selfError = relationSelfLinkError(body.value, body.rowId);
    if (selfError) return jsonResponse({ error: selfError }, 400);
  }
  const storedValue = normalizeCellValue(type, body.value ?? "");
  let beforeValue: unknown = "";
  try {
    const customRowId = body.rowId;
    const customColId = body.colId;
    await withDbTransaction(db, async (tx) => {
      const db = tx;
    const cols = (await seedCols(db, parsed.key)) || [];
    const rowCells = await seedRowCells(db, parsed.key, customRowId);
    await guardSeedRowWrite(db, parsed.key, cols, rowCells, rowCells, caller?.entities, caller?.name);
  const beforeRow = (await db
    .prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = ? AND row_id = ?")
    .get(parsed.key, customColId, customRowId)) as { value: string } | undefined;
  if (beforeRow) {
    try {
      beforeValue = JSON.parse(beforeRow.value) as unknown;
    } catch {
      beforeValue = beforeRow.value;
    }
  }
  await db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
  ).run(parsed.key, customColId, customRowId, JSON.stringify(storedValue));
  if (parsed.key === "projects:tasks" && customColId === "assignee") {
    const assignedIdx = cols.findIndex((c) => c[0] === "Assigned to");
    if (assignedIdx >= 0 && rowCells) {
      const cells = [...rowCells];
      cells[assignedIdx + 1] = storedValue;
      await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
        .run(JSON.stringify(cells), parsed.key, customRowId);
    }
  }
  if (isProcessCategorySave && isProcessCategory(storedValue)) {
    const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as
      | { cols: string }
      | undefined;
    const rowCells = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
      .get(parsed.key, customRowId)) as { cells: string } | undefined;
    if (dbRow && rowCells) {
      const cols = JSON.parse(dbRow.cols) as [string, string?][];
      if (cols.some((c) => c[0] === "Category")) {
        const cells = applyCategoryToCells(cols, JSON.parse(rowCells.cells) as unknown[], storedValue);
        await db
          .prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
          .run(JSON.stringify(cells), parsed.key, customRowId);
      }
    }
  }
  const actor = actorName(caller, body.actor);
  await touchMeta(db, parsed.key, customRowId, actor);
      const cols2 = (await seedCols(db, parsed.key)) || [];
      const rowCells2 = await seedRowCells(db, parsed.key, customRowId);
      await guardSeedRowWrite(db, parsed.key, cols2, rowCells2, rowCells2, caller?.entities, caller?.name);
    });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    if (status !== 500) {
      return jsonResponse({ error: err instanceof Error ? err.message : "That change was refused." }, status);
    }
    throw err;
  }
  const actor = actorName(caller, body.actor);
  let auditId: string | null = null;
  if (JSON.stringify(beforeValue) !== JSON.stringify(storedValue)) {
    const row = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(parsed.key, body.rowId)) as
      | { cells: string }
      | undefined;
    const cells = row ? (JSON.parse(row.cells) as unknown[]) : [];
    auditId = await logAudit(db, {
      action: "edited",
      actor,
      dbKey: body.dbKey,
      dbLabel: auditDbLabel(body.dbKey),
      rowId: body.rowId,
      title: String(cells[1] ?? ""),
      detail: col?.label ?? body.colId,
      entity: await seedRowEntity(db, body.dbKey, cells),
      before: String(beforeValue ?? ""),
      after: String(storedValue ?? ""),
    });
  }
  try {
    await syncRelationAfterValueEdit(db, parsed.key, body.colId);
  } catch (err) {
    console.error("[relation] reciprocal sync failed:", err instanceof Error ? err.message : String(err));
  }
  return jsonResponse({ ok: true, value: storedValue, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
