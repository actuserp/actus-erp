import { getDb, withDbTransaction } from "@/lib/db";
import { getSessionUser, supabaseAuthConfigured } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { insertMeta, jsonResponse, localToday, parseDbKey } from "@/lib/crm-server";
import { AUDIT_DB_KEY, AUDIT_IMMUTABLE_ERROR, actorName, auditDbLabel, isAuditTrailDb, logAudit, seedRowEntity } from "@/lib/audit";
import { normalizeCellValue } from "@/lib/csv-import";
import { handleAutomationEvent, type AutomationEffect } from "@/lib/automation";
import { handleOnboardingSave } from "@/lib/onboarding";
import {
  applyCategoryToCells,
  defaultCategoryFor,
  ensureProcessCategoryColumns,
  isProcessCategory,
} from "@/lib/process-categories";
import { guardSeedRowWrite, seedRowWriteDenial } from "@/lib/write-guards";
import { activeEntityFor, stampEntityCell } from "@/lib/active-entity";
import { detectSeedRowOutboxEvent, enqueueOutboxEvent, ensureOutboxTables, processOutbox } from "@/lib/event-outbox";

export const dynamic = "force-dynamic";

// Create one seeded row with caller-supplied cells and custom-column
// values, appended at the end of the database. Used by the quote-to-cash
// conversions (quote to order, order to invoice, record payment), where
// the new row must carry copied values instead of the blank defaults
// from POST /api/seed-rows. Mirrors that route's insert + metadata.
export async function POST(request: Request) {
  const body = (await request.json()) as {
    dbKey?: string;
    id?: string;
    cells?: unknown[];
    customValues?: Record<string, unknown>;
    actor?: string;
  };
  if (typeof body.dbKey !== "string" || typeof body.id !== "string" || !body.id) {
    return jsonResponse({ error: "dbKey and id required" }, 400);
  }
  if (!Array.isArray(body.cells) || !body.cells.length || body.cells[0] !== body.id) {
    return jsonResponse({ error: "cells must be an array starting with the row id" }, 400);
  }
  if (isAuditTrailDb(body.dbKey)) return jsonResponse({ error: AUDIT_IMMUTABLE_ERROR }, 403);
  if (String(body.cells[1] ?? "").trim() === "") return jsonResponse({ error: "Title must not be blank." }, 400);
  const db = getDb();
  // A workflow or process tree create carries its picked category in
  // customValues. Make sure the Category column and the database
  // shell exist first, or the insert below would skip the category
  // as an unknown column and the tree would read uncategorized.
  if (body.dbKey === "workflows:workflows" || body.dbKey === "workflows:process-maps") {
    const picked = body.customValues ? body.customValues.category : undefined;
    if (picked !== undefined && picked !== "" && !isProcessCategory(picked)) {
      return jsonResponse({ error: "Category must be Demand, Supply, or Operations." }, 400);
    }
    await ensureProcessCategoryColumns(db);
  }
  const session = await getSessionUser(request);
  // Same identity rule as POST /api/seed-rows (security review
  // high 3): with auth configured, no Active profile means 401 and
  // the body actor name is never trusted; local no-auth keeps the
  // actor fallback.
  if (supabaseAuthConfigured() && !session) {
    return jsonResponse({ error: "Not signed in" }, 401);
  }
  const caller = await resolveActingUser(db, session, session ? null : body.actor);
  const denial = seedRowWriteDenial(body.dbKey, caller?.role);
  if (denial) return jsonResponse({ error: denial }, 403);
  const actor = actorName(caller, body.actor);
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed || parsed.kind !== "seed") return jsonResponse({ error: "unknown seeded database" }, 404);
  const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as { cols: string } | undefined;
  if (!dbRow) return jsonResponse({ error: "unknown seeded database" }, 404);
  const cols = JSON.parse(dbRow.cols) as [string, string?][];
  if (body.cells.length !== cols.length + 1) {
    return jsonResponse({ error: "cells must have one entry per column plus the id" }, 400);
  }
  // Entity implied by the active business: a blank Entity cell is
  // stamped server-side; a copied value (quote to order) is kept.
  stampEntityCell(cols, body.cells, parsed.key, await activeEntityFor(db, caller, session));
  cols.forEach((col, i) => {
    if (col[1] === "money") body.cells![i + 1] = normalizeCellValue("money", body.cells![i + 1]);
  });
  if (body.customValues && isProcessCategory(body.customValues.category)) {
    body.cells = applyCategoryToCells(cols, body.cells, body.customValues.category);
  }
  const createCells = body.cells;
  const createId = body.id;
  const outboxEvent = detectSeedRowOutboxEvent({
    dbKey: parsed.key, rowId: createId, cols, beforeCells: null, afterCells: createCells,
  });
  if (outboxEvent) await ensureOutboxTables(db);
  let duplicate = false;
  try {
    await withDbTransaction(db, async (tx) => {
      const db = tx;
      // Guard inside the transaction: the journal period lock is
      // taken before the period read and held through commit, then
      // rechecked below (audit F10).
      await guardSeedRowWrite(db, parsed.key, cols, null, createCells, caller?.entities, caller?.name);
      const existing = await db.prepare("SELECT id FROM seed_rows WHERE db_key = ? AND id = ?").get(parsed.key, createId);
      if (existing) {
        duplicate = true;
        return;
      }
      const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(parsed.key)) as {
        m: number;
      };
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      parsed.key,
      createId,
      JSON.stringify(createCells),
      pos.m + 1
    );
    const known = (await db.prepare("SELECT col_id FROM custom_cols WHERE db_key = ?").all(parsed.key)) as { col_id: string }[];
    const knownIds = new Set(known.map((c) => c.col_id));
    const insertVal = await db.prepare("INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?)");
    for (const [colId, value] of Object.entries(body.customValues || {})) {
      if (!knownIds.has(colId)) continue;
      await insertVal.run(parsed.key, colId, createId, JSON.stringify(value ?? ""));
    }
    // A new workflow or process tree gets a starting category from its
    // title when the caller did not pick one. The user can change it
    // wherever the process is edited.
    if (
      (parsed.key === "workflows:workflows" || parsed.key === "workflows:process-maps") &&
      knownIds.has("category") &&
      !(body.customValues && "category" in body.customValues)
    ) {
      await insertVal.run(parsed.key, "category", createId, JSON.stringify(defaultCategoryFor({ title: String(createCells[1] ?? "") })));
    }
    await insertMeta(db, parsed.key, createId, localToday(), actor);
    if (outboxEvent) await enqueueOutboxEvent(db, outboxEvent);
      await guardSeedRowWrite(db, parsed.key, cols, null, createCells, caller?.entities, caller?.name);
    });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    if (status !== 500) {
      return jsonResponse({ error: err instanceof Error ? err.message : "That create was refused." }, status);
    }
    throw err;
  }
  if (duplicate) return jsonResponse({ error: "a row with that id already exists" }, 409);
  if (outboxEvent) await processOutbox(db, { entity: outboxEvent.entity, limit: 10 }).catch(() => []);
  // Audit trail (bug 8): the create is logged after the commit, so an
  // audit failure can never roll back the row itself.
  const auditId = await logAudit(db, {
    action: "created",
    actor,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    rowId: body.id,
    title: String(body.cells[1] ?? ""),
    entity: await seedRowEntity(db, body.dbKey, body.cells),
  });
  // Flow automation: a new row can be a Pending approval request or a
  // completed job. Engine errors never fail the save.
  let effects: AutomationEffect[] = [];
  try {
    effects = await handleAutomationEvent(db, { type: "seed_row.created", dbKey: body.dbKey, rowId: body.id, after: body.cells });
  } catch (err) {
    console.error("[automation] event failed:", err instanceof Error ? err.message : String(err));
  }
  // Employee onboarding (rank 20): a row created already Hired starts a
  // checklist instance; a new employee row links a waiting instance.
  // Hook errors never fail the save.
  try {
    effects = effects.concat(await handleOnboardingSave(db, { dbKey: body.dbKey, rowId: body.id, after: body.cells }));
  } catch (err) {
    console.error("[onboarding] hook failed:", err instanceof Error ? err.message : String(err));
  }
  return jsonResponse({ ok: true, id: body.id, effects, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
