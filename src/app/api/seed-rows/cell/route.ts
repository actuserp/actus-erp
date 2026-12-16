import type { ActusDb } from "@/lib/db";
import { getDb, withDbTransaction } from "@/lib/db";
import { getSessionUser, supabaseAuthConfigured } from "@/lib/auth";
import { baseSchema, insertMeta, jsonResponse, localToday, parseDbKey, touchMeta } from "@/lib/crm-server";
import { firstNonEditableColumn, resolveActingUser } from "@/lib/column-access";
import { AUDIT_DB_KEY, AUDIT_IMMUTABLE_ERROR, actorName, auditDbLabel, isAuditTrailDb, logAudit, seedRowEntity } from "@/lib/audit";
import { cellValueError, normalizeCellValue, relationSelfLinkError } from "@/lib/csv-import";
import { handleAutomationEvent, type AutomationEffect } from "@/lib/automation";
import { handleOnboardingSave } from "@/lib/onboarding";
import { guardSeedRowWrite, adminOnlySeedDbDenial } from "@/lib/write-guards";
import { isSecretSeedCell, setIntegrationSecret, SECRET_SAVED_PLACEHOLDER } from "@/lib/integration-secrets";
import { normalizeEntityTag } from "@/lib/company-access";
import { syncRelationAfterValueEdit } from "@/lib/relation-columns";
import { syncTemplateBindingFields, validatePuckData, validatePuckDataStrict } from "@/lib/website/puck-data";
import { detectSeedRowOutboxEvent, enqueueOutboxEvent, ensureOutboxTables, processOutbox } from "@/lib/event-outbox";

export const dynamic = "force-dynamic";

// Set one cell on a seeded row: cells[seedIdx + 1] = value. Used by the
// seeded detail panel and by board drags on a base grouping column.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; rowId?: string; seedIdx?: number; value?: unknown; actor?: string };
  if (typeof body.dbKey !== "string" || typeof body.rowId !== "string" || typeof body.seedIdx !== "number") {
    return jsonResponse({ error: "dbKey, rowId and seedIdx required" }, 400);
  }
  if (isAuditTrailDb(body.dbKey)) return jsonResponse({ error: AUDIT_IMMUTABLE_ERROR }, 403);
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed || parsed.kind !== "seed") return jsonResponse({ error: "unknown seeded database" }, 404);
  const colsRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as { cols: string } | undefined;
  const cols = colsRow ? (JSON.parse(colsRow.cols) as [string, string?][]) : [];
  // seedIdx addresses a base column: it must be an integer inside the
  // column list. Anything else is rejected before any data changes: a
  // negative index would otherwise write cells[0], the record id, and a
  // fractional or out-of-range index would corrupt or extend the row.
  if (!Number.isInteger(body.seedIdx) || body.seedIdx < 0 || body.seedIdx >= cols.length) {
    return jsonResponse({ error: "seedIdx must be an integer from 0 to " + (cols.length - 1) }, 400);
  }
  // Per-column access (Dec 11, 2026): an identified non-admin caller may
  // not write a column they cannot edit.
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
    const denied = await firstNonEditableColumn(db, parsed.key, ["c" + body.seedIdx], caller);
    if (denied) return jsonResponse({ error: "Column \"" + denied + "\" is read-only for your role." }, 403);
  }
  // The value must fit the column's effective type (a base-column override
  // in custom_cols wins over the seed type). Clearing a cell is always
  // allowed; option membership is only enforced when options are stored.
  const colId = "c" + body.seedIdx;
  const override = (await db
    .prepare("SELECT type, options FROM custom_cols WHERE db_key = ? AND col_id = ?")
    .get(parsed.key, colId)) as { type: string; options: string | null } | undefined;
  const type = override?.type ?? (await baseSchema(db, parsed)).find((c) => c.id === colId)?.type ?? "text";
  let options: unknown[] | undefined;
  if (override?.options) {
    try {
      const parsedOptions = JSON.parse(override.options) as unknown;
      if (Array.isArray(parsedOptions)) options = parsedOptions;
    } catch {
      options = undefined;
    }
  }
  const valueError = cellValueError(type, body.value ?? "", options);
  if (valueError) return jsonResponse({ error: valueError }, 400);
  if (type === "formula") return jsonResponse({ error: "Formula columns are computed and cannot be edited directly." }, 400);
  // The title column may not be cleared to blank.
  if (body.seedIdx === 0 && String(body.value ?? "").trim() === "") {
    return jsonResponse({ error: "Title must not be blank." }, 400);
  }
  if (type === "relation") {
    const selfError = relationSelfLinkError(body.value, body.rowId);
    if (selfError) return jsonResponse({ error: selfError }, 400);
  }
  let storedValue = normalizeCellValue(type, body.value ?? "");
  // Website bodies validate strictly: unknown blocks refuse instead
  // of being silently discarded on the next read.
  if ((parsed.key === "website:pages" || parsed.key === "website:posts" || parsed.key === "website:templates") &&
      cols[body.seedIdx]?.[0] === "Body" && String(storedValue ?? "").trim()) {
    let parsedBody: unknown;
    try { parsedBody = JSON.parse(String(storedValue)); } catch {
      return jsonResponse({ error: "Body must be Puck JSON." }, 400);
    }
    const check = validatePuckDataStrict(parsedBody);
    if (check.errors.length) return jsonResponse({ error: check.errors.join(" ") }, 400);
    // W2: a saved page body is authoritative; refresh its template
    // binding snapshot from the blocks so stale copy never renders.
    if (parsed.key !== "website:templates") {
      const data = validatePuckData(parsedBody);
      if (data) storedValue = JSON.stringify(syncTemplateBindingFields(data));
    }
  }
  const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(parsed.key, body.rowId) as
    | { cells: string }
    | undefined;
  if (!row) return jsonResponse({ error: "row not found" }, 404);
  const cells = JSON.parse(row.cells) as unknown[];
  // Moving a record to another business is admin-only and audited
  // (Batch E). Normal forms hide Entity; this is the backstop for a
  // direct cell write. The entities and entity-access tables manage
  // businesses themselves and stay editable by their own rules.
  if (
    cols[body.seedIdx]?.[0] === "Entity" &&
    parsed.key !== "users:entities" &&
    parsed.key !== "users:entity-access" &&
    String(cells[body.seedIdx + 1] ?? "") !== String(storedValue ?? "") &&
    caller?.role !== "Admin"
  ) {
    return jsonResponse(
      { error: "Moving a record to another business needs an admin. The record stays in its business." },
      403
    );
  }
  const beforeCells = cells.slice();
  const beforeValue = cells[body.seedIdx + 1];
  const columnName = cols[body.seedIdx]?.[0] ?? "";
  // Secret settings cells (audit Batch 1): an Admin's value goes to
  // the encrypted store and the cell stays blank, so the secret
  // never reaches state, backups, AI/MCP, templates, or the audit
  // trail. A blank or placeholder write keeps the saved secret.
  const secretSpec = isSecretSeedCell(parsed.key, body.rowId, cells, body.seedIdx);
  let effectiveValue: unknown = storedValue;
  if (secretSpec) {
    if (!session || session.role !== "Admin") {
      return jsonResponse({ error: "Only an Admin can save integration secrets." }, 403);
    }
    const entity = normalizeEntityTag(secretSpec.entityIndex ? cells[secretSpec.entityIndex] : undefined);
    if (!session.entities.includes(entity)) {
      return jsonResponse({ error: "You do not have access to that business." }, 403);
    }
    const secretValue = String(storedValue ?? "").trim();
    if (secretValue && secretValue !== SECRET_SAVED_PLACEHOLDER) {
      await setIntegrationSecret(
        db,
        { entity, provider: secretSpec.provider, name: secretSpec.name },
        secretValue,
        session.name
      );
    }
    effectiveValue = "";
  }
  cells[body.seedIdx + 1] = effectiveValue;
  const actor = actorName(caller, body.actor);
  // R05: a quote accepted or job completed transition enqueues its
  // immutable outbox event in the same transaction as the cell.
  const outboxEvent = beforeValue !== effectiveValue
    ? detectSeedRowOutboxEvent({
        dbKey: parsed.key, rowId: body.rowId, cols,
        beforeCells, afterCells: cells,
      })
    : null;
  if (outboxEvent) await ensureOutboxTables(db);
  try {
    const cellRowId = body.rowId;
    await withDbTransaction(db, async (tx) => {
      await guardSeedRowWrite(tx, parsed.key, cols, beforeCells, cells, caller?.entities, caller?.name);
      await tx.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(
        JSON.stringify(cells),
        parsed.key,
        cellRowId
      );
      await touchMeta(tx, parsed.key, cellRowId, actor);
      if (outboxEvent) await enqueueOutboxEvent(tx, outboxEvent);
      await guardSeedRowWrite(tx, parsed.key, cols, beforeCells, cells, caller?.entities, caller?.name);
    });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    if (status !== 500) {
      return jsonResponse({ error: err instanceof Error ? err.message : "That change was refused." }, status);
    }
    throw err;
  }
  // Audit trail (bug 8): a no-op write (same value) logs nothing.
  // The before/after values ride on the entry so the audit viewer can
  // show what changed, not just that it changed.
  const auditId =
    beforeValue !== effectiveValue
      ? await logAudit(db, {
          action: "edited",
          actor,
          dbKey: body.dbKey,
          dbLabel: auditDbLabel(body.dbKey),
          rowId: body.rowId,
          title: String(cells[1] ?? ""),
          detail: columnName,
          entity: await seedRowEntity(db, body.dbKey, cells),
          before: secretSpec ? "[redacted]" : String(beforeValue ?? ""),
          after: secretSpec ? "[redacted]" : String(effectiveValue ?? ""),
        })
      : null;
  // Website builder (module 15, builder B): changing the slug of a
  // PUBLISHED page or post writes a redirect record into
  // website:redirects (old /site URL to the new one), so the old URL
  // never 404s. Drafts write no redirect: their URL was never live.
  if (
    (parsed.key === "website:pages" || parsed.key === "website:posts") &&
    columnName === "Slug" &&
    typeof beforeValue === "string" &&
    beforeValue !== "" &&
    typeof body.value === "string" &&
    body.value !== "" &&
    beforeValue !== body.value
  ) {
    const statusIdx = cols.findIndex((c) => c[0] === "Status");
    if (statusIdx >= 0 && cells[statusIdx + 1] === "Published") {
      await writeWebsiteRedirect(db, "/site/" + beforeValue, "/site/" + String(body.value), actor);
    }
  }
  // Flow automation: a cell change can complete a job, flip an approval,
  // or drop stock below reorder. Engine errors never fail the save.
  let effects: AutomationEffect[] = [];
  if (beforeValue !== effectiveValue) {
    try {
      effects = await handleAutomationEvent(db, {
        type: "seed_row.updated",
        dbKey: body.dbKey,
        rowId: body.rowId,
        changedColumn: columnName,
        changedValue: effectiveValue ?? "",
        before: beforeValue,
        after: cells,
      });
    } catch (err) {
      console.error("[automation] event failed:", err instanceof Error ? err.message : String(err));
    }
    // Employee onboarding (rank 20): a hire starts a checklist instance,
    // a task toggle recomputes its progress. Hook errors never fail the save.
    try {
      effects = effects.concat(
        await handleOnboardingSave(db, { dbKey: body.dbKey, rowId: body.rowId, after: cells })
      );
    } catch (err) {
      console.error("[onboarding] hook failed:", err instanceof Error ? err.message : String(err));
    }
  }
  if (outboxEvent) {
    await processOutbox(db, { entity: outboxEvent.entity, limit: 10 }).catch(() => []);
  }
  try {
    await syncRelationAfterValueEdit(db, parsed.key, colId);
  } catch (err) {
    console.error("[relation] reciprocal sync failed:", err instanceof Error ? err.message : String(err));
  }
  return jsonResponse({ ok: true, effects, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}

// Website builder: upsert one redirect row (from -> to). An existing row
// for the same From is updated, not duplicated. Hook errors never fail
// the slug save that triggered them.
async function writeWebsiteRedirect(db: ActusDb, from: string, to: string, actor: string): Promise<void> {
  try {
    const has = await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get("website:redirects") as
      | { key: string }
      | undefined;
    if (!has) return;
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'website:redirects'").all()) as {
      id: string;
      cells: string;
    }[];
    for (const r of rows) {
      const rc = JSON.parse(r.cells) as unknown[];
      if (String(rc[1] ?? "") === from) {
        rc[2] = to;
        await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'website:redirects' AND id = ?").run(
          JSON.stringify(rc),
          r.id
        );
        await touchMeta(db, "website:redirects", r.id, actor);
        return;
      }
    }
    const id = "wb-redirect-" + Date.now().toString(36);
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'website:redirects'").get()) as {
      m: number;
    };
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      "website:redirects",
      id,
      JSON.stringify([id, from, to]),
      pos.m + 1
    );
    await insertMeta(db, "website:redirects", id, localToday(), actor);
  } catch (err) {
    console.error("[website] redirect write failed:", err instanceof Error ? err.message : String(err));
  }
}
