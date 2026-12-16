import { getDb, withDbTransaction } from "@/lib/db";
import { getSessionUser, supabaseAuthConfigured } from "@/lib/auth";
import { insertMeta, jsonResponse, localToday, parseDbKey, seedDefaultFor } from "@/lib/crm-server";
import { canViewColumn, listColumnAccess, resolveActingUser } from "@/lib/column-access";
import { handleAutomationEvent, type AutomationEffect } from "@/lib/automation";
import { AUDIT_DB_KEY, AUDIT_IMMUTABLE_ERROR, actorName, auditDbLabel, isAuditTrailDb, logAudit, seedRowEntity } from "@/lib/audit";
import { filterAuditTrailRows, filterMultiCompanyRows, filterSeedRows, filterSeedRowsByLocation, locationGrantsByEntity } from "@/lib/company-access";
import { listLocationGrants } from "@/lib/accounting-reports";
import { guardSeedRowWrite, seedRowWriteDenial } from "@/lib/write-guards";
import { activeEntityFor } from "@/lib/active-entity";
import { detectSeedRowOutboxEvent, enqueueOutboxEvent, ensureOutboxTables, processOutbox } from "@/lib/event-outbox";

export const dynamic = "force-dynamic";

// Read one seeded database back, in the shape loadState returns it
// ({ cols, rows }), so the client can refresh a table the automation
// engine just wrote to (tasks, the notification feed, a drafted
// invoice) without reloading the whole app state.
export async function GET(request: Request) {
  const dbKey = new URL(request.url).searchParams.get("dbKey");
  if (!dbKey) return jsonResponse({ error: "dbKey required" }, 400);
  const db = getDb();
  const parsed = await parseDbKey(db, dbKey);
  if (!parsed || parsed.kind !== "seed") return jsonResponse({ error: "unknown seeded database" }, 404);
  const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as { cols: string } | undefined;
  if (!dbRow) return jsonResponse({ error: "unknown seeded database" }, 404);
  const rows = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(parsed.key)) as { cells: string }[];
  let cells = rows.map((r) => JSON.parse(r.cells) as unknown[]);
  // Per-column access (Dec 11, 2026): values in columns the caller may
  // not see are blanked in place (removing a cell would shift every
  // later column). Identity is the Supabase session when one exists,
  // else the ?asUser= name.
  const session = await getSessionUser(request);
  if (!session) return jsonResponse({ error: "Not signed in" }, 401);
  const caller = await resolveActingUser(db, session, null);
  // Location restriction: the same grant filter the boot payload
  // applies, so a location-restricted user cannot read other
  // locations' rows through this list API either.
  const locationGrants = caller && caller.role !== "Admin" && caller.role !== "Owner"
    ? locationGrantsByEntity(caller.role, await listLocationGrants(db, [caller.name, caller.email || "", caller.userId || ""]))
    : null;
  if (caller?.entities || locationGrants) {
    const cols = JSON.parse(dbRow.cols) as [string, string?][];
    if (caller?.entities) cells = filterSeedRows(parsed.key, cols, cells, caller.entities, caller.name);
    cells = filterSeedRowsByLocation(parsed.key, cols, cells, locationGrants);
    if (parsed.key === "accounting:journal-lines") {
      const entryRows = (await db
        .prepare("SELECT cells FROM seed_rows WHERE db_key = 'accounting:journal-entries'")
        .all()) as { cells: string }[];
      const entryColsRow = (await db
        .prepare("SELECT cols FROM seed_dbs WHERE key = 'accounting:journal-entries'")
        .get()) as { cols: string } | undefined;
      const entryCols = entryColsRow ? (JSON.parse(entryColsRow.cols) as [string, string?][]) : [];
      let entryCells = entryRows.map((r) => JSON.parse(r.cells) as unknown[]);
      if (caller?.entities) {
        entryCells = filterSeedRows("accounting:journal-entries", entryCols, entryCells, caller.entities, caller.name);
      }
      entryCells = filterSeedRowsByLocation("accounting:journal-entries", entryCols, entryCells, locationGrants);
      const visible = new Set(entryCells.map((r) => String(r[0])));
      cells = cells.filter((r) => visible.has(String(r[2] ?? "")));
    }
    // Tables with no Entity column that still carry another
    // business's data (security review high 5): audit rows name
    // their business in the change text, and the multi-company
    // list names companies. The boot payload filters both; this
    // list API must too, or it hands back what the payload hid.
    if (caller?.entities && parsed.key === "users:audit-trail") {
      cells = filterAuditTrailRows(cells, caller.entities);
    }
    if (caller?.entities && parsed.key === "users:multi-company") {
      const entColsRow = (await db
        .prepare("SELECT cols FROM seed_dbs WHERE key = 'users:entities'")
        .get()) as { cols: string } | undefined;
      const entCols = entColsRow ? (JSON.parse(entColsRow.cols) as [string, string?][]) : [];
      const legalIdx = entCols.findIndex((c) => c[0] === "Legal name");
      const tagIdx = entCols.findIndex((c) => c[0] === "Entity");
      const entRows = (await db
        .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'")
        .all()) as { cells: string }[];
      const names = new Set(
        entRows
          .map((r) => JSON.parse(r.cells) as unknown[])
          .filter((c) => caller.entities!.includes(String(c[(tagIdx >= 0 ? tagIdx : 0) + 1] ?? "")))
          .map((c) => String(c[(legalIdx >= 0 ? legalIdx : 1) + 1] ?? ""))
          .filter(Boolean)
      );
      cells = filterMultiCompanyRows(cells, names);
    }
  }
  if (caller && caller.role !== "Admin") {
    const rules = (await listColumnAccess(db))[parsed.key] || {};
    for (const [colId, rule] of Object.entries(rules)) {
      if (canViewColumn(rule, caller)) continue;
      // The title column (c0) is the record's name and stays visible.
      if (colId === "c0") continue;
      const m = /^c(\d+)$/.exec(colId);
      if (!m) continue;
      const idx = Number(m[1]);
      for (const row of cells) if (idx + 1 < row.length) row[idx + 1] = "";
    }
  }
  return jsonResponse({ ok: true, dbKey, cols: JSON.parse(dbRow.cols), rows: cells });
}

// Append one row to a seeded database, with a default cell per column and
// a default value for every user-added column, mirroring the mockup's
// "+ New record" on seeded tables. Returns the new row id and cells so the
// client can open the record right away.
export async function POST(request: Request) {
  const body = (await request.json()) as {
    dbKey?: string;
    actor?: string;
    title?: string;
    entity?: string;
    fields?: Record<string, string>;
  };
  if (typeof body.dbKey !== "string") return jsonResponse({ error: "dbKey required" }, 400);
  if (isAuditTrailDb(body.dbKey)) return jsonResponse({ error: AUDIT_IMMUTABLE_ERROR }, 403);
  const db = getDb();
  const session = await getSessionUser(request);
  // Security review high 3: when Supabase Auth is configured the
  // session profile is the only identity. A Supabase user with no
  // (or a deactivated) profile gets 401, and the body actor name is
  // never trusted, so nobody can impersonate an existing user to
  // mint an Admin profile in users:users. With no auth configured
  // (local development) the actor-name fallback stays, as before.
  if (supabaseAuthConfigured() && !session) {
    return jsonResponse({ error: "Not signed in" }, 401);
  }
  const caller = await resolveActingUser(db, session, session ? null : body.actor);
  const actor = actorName(caller, session ? null : body.actor);
  const denial = seedRowWriteDenial(body.dbKey, caller?.role);
  if (denial) return jsonResponse({ error: denial }, 403);
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed || parsed.kind !== "seed") return jsonResponse({ error: "unknown seeded database" }, 404);
  const dbRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(parsed.key)) as { cols: string } | undefined;
  if (!dbRow) return jsonResponse({ error: "unknown seeded database" }, 404);
  let cols = JSON.parse(dbRow.cols) as [string, string?][];
  // Research notes ship without an Entity column, and the client
  // scopes the untagged table to Entity 2. A note created in Demo
  // then had nowhere to store its entity and stranded. Add the
  // column on first creation through this route, backfilling the
  // existing research to Entity 2 when that entity exists, the same
  // scope the data repair applies. Idempotent: later creates see
  // the column and skip this.
  if (parsed.key === "projects:research-notes" && !cols.some((c) => c[0] === "Entity")) {
    cols = [...cols, ["Entity", "chip"]];
    await db.prepare("UPDATE seed_dbs SET cols = ? WHERE key = ?").run(JSON.stringify(cols), parsed.key);
    const entityRows = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'")
      .all()) as { cells: string }[];
    const tags = entityRows.map((r) => String((JSON.parse(r.cells) as unknown[])[1] || ""));
    const backfill = tags.includes("Entity 2") ? "Entity 2" : "";
    const existing = (await db
      .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?")
      .all(parsed.key)) as { id: string; cells: string }[];
    for (const row of existing) {
      const rowCells = JSON.parse(row.cells) as unknown[];
      while (rowCells.length < cols.length + 1) rowCells.push("");
      if (String(rowCells[cols.length] || "") === "") rowCells[cols.length] = backfill;
      await db
        .prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
        .run(JSON.stringify(rowCells), parsed.key, row.id);
    }
  }
  const id = "r" + Date.now().toString(36);
  const cells: unknown[] = [id];
  for (let i = 0; i < cols.length; i++) cells.push(cols[i][1] === "money" ? 0 : "");
  // Title, entity, and named fields land in the first insert. Setting
  // them with separate cell saves after creation raced: each cell save
  // rewrites the whole row, so the title save could overwrite the
  // entity save and strand the record in Entity 1 (blank tag).
  if (typeof body.title === "string" && body.title.trim() !== "" && cols.length > 0) {
    cells[1] = body.title.trim();
  }
  // Entity is implied by the active business (Batch E): when the
  // caller sends none, stamp the stored active business server-side
  // so a hidden Entity field can never strand the record.
  const entity = typeof body.entity === "string" && body.entity.trim() !== ""
    ? body.entity.trim()
    : await activeEntityFor(db, caller, session);
  if (entity !== "") {
    if (!/^Entity \d+$/.test(entity)) return jsonResponse({ error: "That business is not recognized." }, 400);
    if (session && session.entities.length > 0 && !session.entities.includes(entity)) {
      return jsonResponse({ error: "You do not have access to that business." }, 403);
    }
    const entityIdx = cols.findIndex((c) => c[0] === "Entity");
    if (entityIdx >= 0 && parsed.key !== "users:entities" && parsed.key !== "users:entity-access") {
      cells[entityIdx + 1] = entity;
    }
  }
  if (body.fields && typeof body.fields === "object") {
    for (const [label, value] of Object.entries(body.fields)) {
      if (typeof value !== "string") continue;
      if (label === "Entity") continue; // implied by the active business, stamped above
      const idx = cols.findIndex((c) => c[0] === label);
      if (idx >= 0) cells[idx + 1] = value;
    }
  }
  // A website page or post slug stays unique: a taken slug gains a
  // numeric suffix instead of colliding with the live page.
  if (parsed.key === "website:pages" || parsed.key === "website:posts") {
    const slugIdx = cols.findIndex((c) => c[0] === "Slug");
    if (slugIdx >= 0 && String(cells[slugIdx + 1] || "") !== "") {
      const entityIdx = cols.findIndex((c) => c[0] === "Entity");
      const siteIdx = cols.findIndex((c) => c[0] === "Site");
      const myEntity = entityIdx >= 0 ? String(cells[entityIdx + 1] || "Entity 1") : "Entity 1";
      const mySite = siteIdx >= 0 ? String(cells[siteIdx + 1] || "") : "";
      const taken = new Set(
        ((await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(parsed.key)) as { cells: string }[])
          .map((r) => JSON.parse(r.cells) as unknown[])
          .filter((c) => {
            const otherEntity = entityIdx >= 0 ? String(c[entityIdx + 1] || "Entity 1") : "Entity 1";
            const otherSite = siteIdx >= 0 ? String(c[siteIdx + 1] || "") : "";
            return otherEntity === myEntity && otherSite === mySite;
          })
          .map((c) => String(c[slugIdx + 1] || ""))
      );
      const base = String(cells[slugIdx + 1]);
      let slug = base;
      let n = 2;
      while (taken.has(slug)) {
        slug = base + "-" + n;
        n += 1;
      }
      cells[slugIdx + 1] = slug;
    }
  }
  const outboxEvent = detectSeedRowOutboxEvent({
    dbKey: parsed.key, rowId: id, cols, beforeCells: null, afterCells: cells,
    entityFallback: entity,
  });
  if (outboxEvent) await ensureOutboxTables(db);
  try {
    await withDbTransaction(db, async (tx) => {
      const db = tx;
      await guardSeedRowWrite(db, parsed.key, cols, null, cells, caller?.entities, caller?.name);
      const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(parsed.key)) as {
        m: number;
      };
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      parsed.key,
      id,
      JSON.stringify(cells),
      pos.m + 1
    );
    const custom = (await db.prepare("SELECT col_id, type, options FROM custom_cols WHERE db_key = ?").all(parsed.key)) as {
      col_id: string;
      type: string;
      options: string | null;
    }[];
    const insertVal = await db.prepare("INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?)");
    for (const c of custom) {
      // Automatic Created/Last-edited columns read from record_meta, so
      // they store no per-row value.
      if (c.type === "created_time" || c.type === "created_by" || c.type === "updated_time" || c.type === "updated_by") continue;
      const opts = c.options ? (JSON.parse(c.options) as unknown[]) : undefined;
      const labels = Array.isArray(opts) ? opts.map((o) => (typeof o === "string" ? o : (o as { label: string }).label)) : undefined;
      const isCategory = c.col_id === "category" && (parsed.key === "workflows:workflows" || parsed.key === "workflows:process-maps");
      await insertVal.run(parsed.key, c.col_id, id, JSON.stringify(isCategory ? "" : seedDefaultFor(c.type, labels)));
    }
    await insertMeta(db, parsed.key, id, localToday(), actor);
    if (outboxEvent) await enqueueOutboxEvent(db, outboxEvent);
      await guardSeedRowWrite(db, parsed.key, cols, null, cells, caller?.entities, caller?.name);
    });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    if (status !== 500) {
      return jsonResponse({ error: err instanceof Error ? err.message : "That create was refused." }, status);
    }
    throw err;
  }
  if (outboxEvent) await processOutbox(db, { entity: outboxEvent.entity, limit: 10 }).catch(() => []);
  // Flow automation: a blank new row can be a Pending approval request.
  // Engine errors never fail the save.
  let effects: AutomationEffect[] = [];
  try {
    effects = await handleAutomationEvent(db, { type: "seed_row.created", dbKey: body.dbKey, rowId: id, after: cells });
  } catch (err) {
    console.error("[automation] event failed:", err instanceof Error ? err.message : String(err));
  }
  const auditId = await logAudit(db, {
    action: "created",
    actor,
    dbKey: body.dbKey,
    dbLabel: auditDbLabel(body.dbKey),
    rowId: id,
    title: String(cells[1] ?? "") || "Untitled",
    entity: (await seedRowEntity(db, parsed.key, cells)) ?? (entity || undefined),
  });
  return jsonResponse({ ok: true, id, cells, cols, effects, ...(auditId ? { auditDbKey: AUDIT_DB_KEY } : {}) });
}
