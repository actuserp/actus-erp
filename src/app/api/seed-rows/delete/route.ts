import { getDb, withDbTransaction } from "@/lib/db";
import { getSessionUser, supabaseAuthConfigured } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { deleteMeta, jsonResponse, parseDbKey } from "@/lib/crm-server";
import { AUDIT_DB_KEY, AUDIT_IMMUTABLE_ERROR, actorName, auditDbLabel, isAuditTrailDb, logAudit, seedRowEntity } from "@/lib/audit";
import { deleteProcessTreeCanvas } from "@/lib/process-categories";
import { guardSeedRowWrite, seedCols, seedRowWriteDenial } from "@/lib/write-guards";

export const dynamic = "force-dynamic";

// Delete one seeded row, and drop any custom-column values stored for it.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; rowId?: string; actor?: string };
  if (typeof body.dbKey !== "string" || typeof body.rowId !== "string") {
    return jsonResponse({ error: "dbKey and rowId required" }, 400);
  }
  if (isAuditTrailDb(body.dbKey)) return jsonResponse({ error: AUDIT_IMMUTABLE_ERROR }, 403);
  const db = getDb();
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
  // Audit trail (bug 8): capture the title before the delete removes it.
  // A journal-entry header delete also drops its lines (below); the
  // trail logs the header only, not every line.
  let doomedCells: unknown[] = [];
  const cols = (await seedCols(db, parsed.key)) || [];
  try {
    const deleteRowId = body.rowId;
    await withDbTransaction(db, async (tx) => {
      const db = tx;
      const stored = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ? FOR UPDATE")
        .get(parsed.key, deleteRowId) as { cells: string } | undefined;
      if (!stored) throw Object.assign(new Error("Record no longer exists."), {status: 404});
      doomedCells = JSON.parse(stored.cells) as unknown[];
      if (!Array.isArray(doomedCells) || !doomedCells.length) throw Object.assign(new Error("Invalid record."), {status: 409});
      await guardSeedRowWrite(db, parsed.key, cols, doomedCells.length ? doomedCells : null, null, caller?.entities, caller?.name);
      if (parsed.key === "sales:quotes-and-proposals") {
        const lineCols = await seedCols(db, "sales:quote-lines");
        const index = lineCols?.findIndex(([name]) => name === "Quote") ?? -1;
        if (index >= 0) {
          const lines = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'sales:quote-lines'").all() as {cells: string}[];
          if (lines.some(line => String(JSON.parse(line.cells)[index + 1] ?? "").replace(/^@sb:sales:quotes-and-proposals:/, "") === deleteRowId)) {
            throw Object.assign(new Error("Move or remove the linked quote lines before deleting this quote."), {status: 409});
          }
        }
      }
    await db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run(parsed.key, deleteRowId);
    await db.prepare("DELETE FROM custom_values WHERE db_key = ? AND row_id = ?").run(parsed.key, deleteRowId);
    // A process tree is a list row plus a saved canvas. Deleting
    // only the row left the canvas behind and the list rebuilt the
    // tree from it on reload, so the delete never stuck.
    if (parsed.key === "website:pages") {
      const versions = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'website:page-versions'").all()) as { id: string; cells: string }[];
      for (const version of versions) {
        let cells: unknown[] = [];
        try { cells = JSON.parse(version.cells) as unknown[]; } catch { continue; }
        if (String(cells[2] ?? "") !== deleteRowId) continue;
        await db.prepare("DELETE FROM seed_rows WHERE db_key = 'website:page-versions' AND id = ?").run(version.id);
        await db.prepare("DELETE FROM custom_values WHERE db_key = 'website:page-versions' AND row_id = ?").run(version.id);
        await deleteMeta(db, "website:page-versions", version.id);
      }
    }
    if (parsed.key === "workflows:process-maps") {
      await deleteProcessTreeCanvas(db, deleteRowId);
    }
    await deleteMeta(db, parsed.key, deleteRowId);
    // Deleting a journal entry header also deletes its lines: a header
    // deleted on its own leaves orphan lines behind that keep the books
    // out of balance. Lines reference their entry by raw id in cells[2].
    if (parsed.key === "accounting:journal-entries") {
      const lines = (await db
        .prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'accounting:journal-lines'")
        .all()) as { id: string; cells: string }[];
      const delLine = await db.prepare("DELETE FROM seed_rows WHERE db_key = 'accounting:journal-lines' AND id = ?");
      const delLineVals = await db.prepare(
        "DELETE FROM custom_values WHERE db_key = 'accounting:journal-lines' AND row_id = ?"
      );
      for (const line of lines) {
        let cells: unknown[];
        try {
          cells = JSON.parse(line.cells) as unknown[];
        } catch {
          continue;
        }
        if (String(cells[2] ?? "") !== deleteRowId) continue;
        await delLine.run(line.id);
        await delLineVals.run(line.id);
        await deleteMeta(db, "accounting:journal-lines", line.id);
      }
    }
      await guardSeedRowWrite(db, parsed.key, cols, doomedCells.length ? doomedCells : null, null, caller?.entities, caller?.name);
    });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    if (status !== 500) {
      return jsonResponse({ error: err instanceof Error ? err.message : "That delete was refused." }, status);
    }
    throw err;
  }
  const auditId = await logAudit(db, {
    action: "deleted",
    actor,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    rowId: body.rowId,
    title: String(doomedCells[1] ?? ""),
    entity: await seedRowEntity(db, body.dbKey, doomedCells),
  });
  return jsonResponse({ ok: true, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
