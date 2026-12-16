// Demo-data loader: the single reusable entry point for loading one
// vertical's demo dataset + config profile into a fresh entity.
//
//   loadVerticalDemo(db, mapsDb, slug, { entityTag?, user? })
//
// One vertical's demo data per vertical week ships after Day 100; each
// vertical's dataset lives in seed-data/verticals/<slug>.json (dataset +
// config profile: modulesOff preset, entity, CRM, seeded rows, custom
// values, process-map graphs). The Stream 4 onboarding wizard calls this
// same function; Settings > Modules (Demo accounts) and POST /api/demo
// call it too. The two proof verticals are also pre-loaded at seed time
// by seedDatabase (same files, same insertVerticalDemo, no remap).
//
// In the Postgres model mapsDb is the same handle as db (getMapsDb()
// returns getDb(); process maps live in the process_maps table in the
// same database). The two-handle signature is kept so callers do not
// change; the two transactions below run one after the other.
//
// Rules, settled Dec 8, 2026:
// - A load goes into a FRESH entity by default. Loading into an existing
//   entity is allowed only when the caller names it explicitly AND it is
//   empty; anything else is refused with a plain message, never a silent
//   wipe. Existing entities (Entity 1, Entity 2) are never touched.
// - The demo entity is a real entity in users:entities, Status "Demo",
//   legal name "<Business> (Demo)", so the entity switcher shows it as
//   demo. Its chart of accounts is a zero-opening copy of Entity 1's, so
//   its books are zero and balanced; no journal entries, invoices or
//   expenses are loaded, so the accounting anchors never move.
// - The three layers that decide what a business sees are reused, not
//   reinvented: the global Admin Modules tab is left alone (flipping it
//   would change every entity); role permissions are the ceiling and are
//   untouched; the per-vertical module preset is materialized as
//   users:sidebar-customization rows (layer 3, per user per entity) for
//   the requesting user.
// - Users who can already see both Entity 1 and Entity 2 (the
//   multi-entity users) gain access to the new demo entity, so it shows
//   in their switcher. Nobody else's access changes.
import type { ActusDb } from "./db";
import { copyChartOfAccountsForEntity, insertVerticalDemo, readVerticalDemo, listVerticalDemos } from "./seed";
import type { VerticalDemo } from "./seed";
import { ensureStarterWorkspace } from "./workspace-tabs";
import { planProcessTreeConsolidationFromDb, applyProcessTreeConsolidation } from "./process-tree";

export { readVerticalDemo, listVerticalDemos };
export type { VerticalDemo };

export type DemoLoadResult = {
  ok: true;
  vertical: string;
  entityTag: string;
  entityId: string;
  legalName: string;
  counts: { crm: number; seedRows: number; customValues: number; maps: number };
  /** What the scoped process-tree consolidation did, named. It only
   *  ever touches the demo entity just loaded. */
  consolidation: string[];
};

// Where a target entity already has data, for the refusal message.
async function entityDataSummary(db: ActusDb, tag: string): Promise<string[]> {
  const found: string[] = [];
  const crmRows = await db.prepare("SELECT data FROM crm_records").all() as { data: string }[];
  let crmCount = 0;
  for (const r of crmRows) {
    try {
      const rec = JSON.parse(r.data) as { entity?: string };
      if (rec.entity === tag) crmCount += 1;
    } catch {
      // A record that does not parse cannot be this entity's.
    }
  }
  if (crmCount > 0) found.push(`${crmCount} CRM record${crmCount === 1 ? "" : "s"}`);
  // Process maps are data too: a named target with canvases is not
  // empty, and loading a demo must never consolidate (archive and
  // clear) maps somebody already drew there.
  try {
    const maps = (await db.prepare("SELECT entity FROM process_maps").all()) as { entity: string | null }[];
    const n = maps.filter((m) => (m.entity || "Entity 1") === tag).length;
    if (n > 0) found.push(`${n} process map${n === 1 ? "" : "s"}`);
  } catch {
    // No maps table yet: no maps to protect.
  }
  const dbs = await db.prepare("SELECT key, cols FROM seed_dbs").all() as { key: string; cols: string }[];
  for (const sdb of dbs) {
    // The entity's own row in users:entities is not "data in the entity":
    // an entity with only its own row is empty.
    if (sdb.key === "users:entities") continue;
    const cols = JSON.parse(sdb.cols) as [string, string?][];
    const entityIdx = cols.findIndex((c) => c[0] === "Entity");
    if (entityIdx < 0) continue;
    const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(sdb.key) as { cells: string }[];
    const n = rows.filter((r) => {
      const cells = JSON.parse(r.cells) as unknown[];
      return String(cells[entityIdx + 1]) === tag;
    }).length;
    if (n > 0) found.push(`${n} row${n === 1 ? "" : "s"} in ${sdb.key}`);
  }
  return found;
}

async function entityRow(db: ActusDb, tag: string): Promise<{ id: string; cells: unknown[] } | null> {
  const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'users:entities'").all() as {
    id: string;
    cells: string;
  }[];
  for (const r of rows) {
    const cells = JSON.parse(r.cells) as unknown[];
    if (String(cells[1]) === tag) return { id: r.id, cells };
  }
  return null;
}

export async function nextEntity(db: ActusDb): Promise<{ id: string; tag: string }> {
  const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'users:entities'").all() as {
    id: string;
    cells: string;
  }[];
  let maxTag = 0;
  const usedIds = new Set<string>();
  for (const r of rows) {
    usedIds.add(r.id);
    const cells = JSON.parse(r.cells) as unknown[];
    const m = /^Entity (\d+)$/.exec(String(cells[1] || ""));
    if (m) maxTag = Math.max(maxTag, Number(m[1]));
  }
  let n = maxTag + 1;
  while (usedIds.has("ent" + n)) n += 1;
  return { id: "ent" + n, tag: "Entity " + n };
}

// Append the new entity tag to the Allowed entities of every user who can
// already see every existing entity (the multi-entity users). The old
// rule named Entity 1 and Entity 2, which never matches on an install
// where Entity 1 was deleted and Demo is a later entity. Other users'
// access is untouched.
export async function extendMultiEntityAccess(db: ActusDb, tag: string, user: string): Promise<void> {
  const entityRows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'").all() as {
    cells: string;
  }[];
  const existingTags = entityRows
    .map((r) => String((JSON.parse(r.cells) as unknown[])[1] || ""))
    .filter((t) => t && t !== tag);
  const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'users:entity-access'").all() as {
    id: string;
    cells: string;
  }[];
  const update = db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'users:entity-access' AND id = ?");
  for (const r of rows) {
    const cells = JSON.parse(r.cells) as unknown[];
    const allowed = String(cells[2] || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    // The requesting user always gets the new entity: a public install's
    // admin only has Entity 1, so the old Entity 1 + Entity 2 rule below
    // would never match them and the demo they just loaded would be
    // invisible to them.
    if (String(cells[1] || "") === user) {
      if (!allowed.includes(tag)) {
        allowed.push(tag);
        cells[2] = allowed.join(", ");
        await update.run(JSON.stringify(cells), r.id);
      }
      continue;
    }
    if (!existingTags.every((t) => allowed.includes(t))) continue;
    if (allowed.includes(tag)) continue;
    allowed.push(tag);
    cells[2] = allowed.join(", ");
    await update.run(JSON.stringify(cells), r.id);
  }
}

export type DemoPreflight = {
  entityTag: string;
  entityId: string;
  legalName: string;
  createEntity: boolean;
  idSuffix: string;
};

// Preflight a demo load WITHOUT writing anything: resolve the demo file
// (throws "Unknown demo vertical" for a bad slug), pick the fresh entity
// (or validate a named empty one), and check the demo map ids do not
// already exist. Callers that clear data first (onboarding apply-start)
// must run this before the clear, so a bad slug can never wipe data.
export async function preflightVerticalDemo(
  db: ActusDb,
  mapsDb: ActusDb,
  slug: string,
  opts: { entityTag?: string; user?: string } = {}
): Promise<DemoPreflight> {
  const vertical = readVerticalDemo(slug);

  let entityTag: string;
  let entityId: string;
  let legalName: string;
  let createEntity = false;
  if (opts.entityTag) {
    const existing = await entityRow(db, opts.entityTag);
    if (!existing) throw new Error(`No entity "${opts.entityTag}" exists. Pick an empty entity that exists, or leave it blank for a fresh demo entity.`);
    const has = await entityDataSummary(db, opts.entityTag);
    if (has.length > 0) {
      throw new Error(
        `${opts.entityTag} already has data (${has.join("; ")}). Pick an empty entity or let Actus create a fresh demo entity.`
      );
    }
    entityTag = opts.entityTag;
    entityId = existing.id;
    legalName = String(existing.cells[2] || entityTag);
  } else {
    const next = await nextEntity(db);
    entityId = next.id;
    entityTag = next.tag;
    legalName = vertical.entity.legalName;
    const taken = new Set(
      (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'").all() as { cells: string }[]).map(
        (r) => String((JSON.parse(r.cells) as unknown[])[2] || "")
      )
    );
    let suffix = 2;
    while (taken.has(legalName)) {
      legalName = `${vertical.entity.legalName.replace(/ \(Demo\)$/, "")} (Demo ${suffix})`;
      suffix += 1;
    }
    createEntity = true;
  }
  const idSuffix = entityId === vertical.entity.id ? "" : "-" + entityId;
  // Map ids for this load must not already exist in the maps database.
  for (const m of vertical.maps) {
    const mapId = m.id + idSuffix;
    const hit = await mapsDb.prepare("SELECT id FROM process_maps WHERE id = ?").get(mapId);
    if (hit) throw new Error(`Demo map ${mapId} already exists. The demo for "${vertical.name}" is already loaded here.`);
  }
  return { entityTag, entityId, legalName, createEntity, idSuffix };
}

export async function loadVerticalDemo(
  db: ActusDb,
  mapsDb: ActusDb,
  slug: string,
  opts: { entityTag?: string; user?: string } = {}
): Promise<DemoLoadResult> {
  const vertical = readVerticalDemo(slug);
  const user = opts.user || "Demo Admin";

  // ---- Preflight: refuse before writing anything. ----
  const { entityTag, entityId, legalName, createEntity, idSuffix } = await preflightVerticalDemo(db, mapsDb, slug, opts);

  // ---- Main database: entity, access, chart, dataset. One transaction. ----
  await db.exec("BEGIN");
  try {
    if (createEntity) {
      const e = vertical.entity;
      const cells = [
        entityId, entityTag, legalName, e.taxId, e.currency, e.fiscalYearEnd,
        e.invoicePrefix, e.bankAccounts, e.status,
      ];
      const maxPos = await db.prepare(
        "SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'users:entities'"
      ).get() as { m: number };
      await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
        "users:entities", entityId, JSON.stringify(cells), maxPos.m + 1
      );
      await db.prepare(
        "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
      ).run("users:entities", entityId, "2026-12-08", "Ron Burgundy", "2026-12-08", "Ron Burgundy");
    } else {
      // Loading into a picked empty entity: mark it as demo so the
      // switcher and the Entities table label it. Its legal name is
      // left alone: the user chose this entity, renaming it would be a
      // surprise.
      const row = await entityRow(db, entityTag);
      if (row) {
        const cells = row.cells.slice();
        cells[8] = "Demo";
        await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'users:entities' AND id = ?").run(
          JSON.stringify(cells), row.id
        );
      }
    }
    await extendMultiEntityAccess(db, entityTag, user);
    await copyChartOfAccountsForEntity(db, entityId, entityTag);
    const counts = await insertVerticalDemo(db, vertical, {
      entityTag,
      entityId,
      idSuffix,
      presetUsers: [user],
    });
    await db.exec("COMMIT");

    // A demo entity is a starter account (Dec 13, 2026): standard
    // tabs first, everything else added as the user goes. An
    // existing choice for this entity is never overwritten.
    await ensureStarterWorkspace(db, entityTag);

    // ---- Maps database: pre-drawn graphs for the demo process maps. ----
    // Same database, separate transaction; the ids were preflighted above.
    await mapsDb.exec("BEGIN");
    try {
      const insertMap = mapsDb.prepare(
        `INSERT INTO process_maps (id, title, seed_key, current_json, after_a_json, after_b_json, after_c_json, updated_at, entity)
         VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`
      );
      for (const m of vertical.maps) {
        const mapId = m.id + idSuffix;
        await insertMap.run(mapId, m.title, mapId, JSON.stringify(m.current), "2026-12-08", entityTag);
      }
      await mapsDb.exec("COMMIT");
      // One process tree: the demo entity ships consolidated too, so
      // its branches sit on the single tree from the first open.
      // Scoped to the demo entity only (security review high 2):
      // loading a demo never archives, clears, or rewrites another
      // business's tree. Other businesses consolidate through the
      // Doctor preview, where every change is named first.
      const treePlan = await planProcessTreeConsolidationFromDb(db, [], { entities: [entityTag] });
      if (treePlan.changed) {
        await db.exec("BEGIN");
        try {
          await applyProcessTreeConsolidation(db, treePlan, { actor: user });
          await db.exec("COMMIT");
        } catch (err) {
          await db.exec("ROLLBACK");
          throw err;
        }
      }
      return {
        ok: true,
        vertical: vertical.slug,
        entityTag,
        entityId,
        legalName,
        counts: { ...counts, maps: vertical.maps.length },
        consolidation: treePlan.items,
      };
    } catch (err) {
      await mapsDb.exec("ROLLBACK");
      throw err;
    }
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Already committed or never begun: nothing to roll back.
    }
    throw err;
  }
}
