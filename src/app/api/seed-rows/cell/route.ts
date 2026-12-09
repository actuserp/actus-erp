import type { ActusDb } from "@/lib/db";
import { getDb } from "@/lib/db";
import { baseSchema, insertMeta, jsonResponse, localToday, parseDbKey, touchMeta } from "@/lib/crm-server";
import { AUDIT_DB_KEY, auditDbLabel, logAudit, seedRowEntity } from "@/lib/audit";
import { handleAutomationEvent, type AutomationEffect } from "@/lib/automation";
import { handleOnboardingSave } from "@/lib/onboarding";

export const dynamic = "force-dynamic";

// Set one cell on a seeded row: cells[seedIdx + 1] = value. Used by the
// seeded detail panel and by board drags on a base grouping column.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string; rowId?: string; seedIdx?: number; value?: unknown };
  if (typeof body.dbKey !== "string" || typeof body.rowId !== "string" || typeof body.seedIdx !== "number") {
    return jsonResponse({ error: "dbKey, rowId and seedIdx required" }, 400);
  }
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
  const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(parsed.key, body.rowId) as
    | { cells: string }
    | undefined;
  if (!row) return jsonResponse({ error: "row not found" }, 404);
  const cells = JSON.parse(row.cells) as unknown[];
  const beforeValue = cells[body.seedIdx + 1];
  const columnName = cols[body.seedIdx]?.[0] ?? "";
  cells[body.seedIdx + 1] = body.value ?? "";
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(
    JSON.stringify(cells),
    parsed.key,
    body.rowId
  );
  await touchMeta(db, parsed.key, body.rowId, "Ron Burgundy");
  // Audit trail (bug 8): a no-op write (same value) logs nothing.
  const auditId =
    beforeValue !== body.value
      ? await logAudit(db, {
          action: "edited",
          dbKey: body.dbKey,
          dbLabel: auditDbLabel(body.dbKey),
          rowId: body.rowId,
          title: String(cells[1] ?? ""),
          detail: columnName,
          entity: await seedRowEntity(db, body.dbKey, cells),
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
      await writeWebsiteRedirect(db, "/site/" + beforeValue, "/site/" + String(body.value));
    }
  }
  // Flow automation: a cell change can complete a job, flip an approval,
  // or drop stock below reorder. Engine errors never fail the save.
  let effects: AutomationEffect[] = [];
  if (beforeValue !== body.value) {
    try {
      effects = await handleAutomationEvent(db, {
        type: "seed_row.updated",
        dbKey: body.dbKey,
        rowId: body.rowId,
        changedColumn: columnName,
        changedValue: body.value ?? "",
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
  return jsonResponse({ ok: true, effects, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}

// Website builder: upsert one redirect row (from -> to). An existing row
// for the same From is updated, not duplicated. Hook errors never fail
// the slug save that triggered them.
async function writeWebsiteRedirect(db: ActusDb, from: string, to: string): Promise<void> {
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
        await touchMeta(db, "website:redirects", r.id, "Ron Burgundy");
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
    await insertMeta(db, "website:redirects", id, localToday(), "Ron Burgundy");
  } catch (err) {
    console.error("[website] redirect write failed:", err instanceof Error ? err.message : String(err));
  }
}

// Check a cell value against its column type, returning an error message
// or null when the value fits. Clearing a cell (empty, null, undefined)
// is always allowed. Option membership is only enforced when options are
// stored for the column; a status column with no stored options accepts
// any string, so board drags and flows that write a new stage keep
// working.
function cellValueError(type: string, value: unknown, options?: unknown[]): string | null {
  if (value === "" || value === null || value === undefined) return null;
  switch (type) {
    case "number":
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
    default:
      return null;
  }
}
