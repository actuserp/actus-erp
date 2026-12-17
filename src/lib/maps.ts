// Process map saving (Batch A P0, Dec 14, 2026).
//
// A save awaits the database commit before it answers, checks the
// caller may write to the map's business, and rejects a stale edit:
// the client sends the revision it loaded, and a save whose revision
// no longer matches the stored one answers 409 instead of silently
// overwriting a newer edit. Reloading reads the committed graph and
// revision back, so what saved is what reloads.
//
// Saves and deletes serialize on an in-process queue: the app holds
// one Postgres connection per process (src/lib/db.ts), so two
// concurrent saves would otherwise share one transaction. The
// second BEGIN is a no-op warning, the first COMMIT commits both
// saves, and a rollback for one save undoes the other. The queue
// keeps each save's BEGIN..COMMIT indivisible in this process, the
// same pattern journal posting uses.

import type { ActusDb } from "./db";
import { assertEntityAccess, CompanyAccessError, normalizeEntityTag } from "./company-access";
import { PROCESS_TREE_SEED_KEY } from "./process-tree";

export type MapGraph = { nodes: unknown[]; edges: unknown[]; steps: unknown[] };

export type SaveMapInput = {
  id: string;
  title: string;
  seedKey?: string | null;
  /** The Current state graph. Actus keeps no alternate designs:
   *  legacy ones are archived by the Doctor consolidation and a
   *  save never writes or clears those columns. */
  current: MapGraph;
  entity?: string | null;
  /** Revision the editor loaded. Omit only for a brand-new map. */
  revision?: number | null;
};

export class MapConflictError extends Error {
  status = 409;
  currentRevision: number;
  constructor(currentRevision: number) {
    super(
      "This process tree changed since you opened it, so your save was not applied. " +
        "Reload the tree to see the newer version, then make your change again."
    );
    this.currentRevision = currentRevision;
  }
}

let mapQueue: Promise<unknown> = Promise.resolve();
function withMapLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = mapQueue.then(fn, fn);
  mapQueue = run.catch(() => undefined);
  return run;
}

async function hasRevisionColumn(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT revision FROM process_maps LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

export async function deleteMap(
  db: ActusDb,
  id: string,
  callerEntities: string[] | null
): Promise<boolean> {
  return withMapLock(() => deleteMapLocked(db, id, callerEntities));
}

async function deleteMapLocked(
  db: ActusDb,
  id: string,
  callerEntities: string[] | null
): Promise<boolean> {
  const existing = (await db
    .prepare("SELECT entity, seed_key FROM process_maps WHERE id = ?")
    .get(id)) as { entity: string | null; seed_key?: string | null } | undefined;
  if (!existing) return false;
  // The one process tree is the spine of the business. Branches come
  // and go; the tree itself is never deleted through this route.
  if (existing.seed_key === PROCESS_TREE_SEED_KEY) return false;
  assertEntityAccess(callerEntities, normalizeEntityTag(existing.entity));
  await db.prepare("DELETE FROM process_maps WHERE id = ?").run(id);
  // The seed-row mirror, when present, goes with the tree so lists
  // and search stop offering a deleted tree.
  try {
    await db.prepare("DELETE FROM seed_rows WHERE db_key = 'workflows:process-maps' AND id = ?").run(id);
    await db.prepare("DELETE FROM record_meta WHERE db_key = 'workflows:process-maps' AND row_id = ?").run(id);
  } catch {
    /* mirror cleanup is best effort */
  }
  return true;
}

export async function saveMap(
  db: ActusDb,
  input: SaveMapInput,
  callerEntities: string[] | null,
  callerRole?: string | null
): Promise<{ ok: true; updatedAt: string; revision: number; entity: string }> {
  return withMapLock(() => saveMapLocked(db, input, callerEntities, callerRole));
}

async function saveMapLocked(
  db: ActusDb,
  input: SaveMapInput,
  callerEntities: string[] | null,
  callerRole?: string | null
): Promise<{ ok: true; updatedAt: string; revision: number; entity: string }> {
  // Security review high 8: Viewer and Contractor are read-only
  // roles; they never overwrite a process map.
  if (callerRole === "Viewer" || callerRole === "Contractor" || callerRole === "") {
    throw new CompanyAccessError("Your role is read only.");
  }
  const entity = assertEntityAccess(callerEntities, normalizeEntityTag(input.entity));
  const today = new Date().toISOString().slice(0, 10);
  const withRevision = await hasRevisionColumn(db);
  await db.exec("BEGIN");
  try {
    const existing = (await db
      .prepare(
        withRevision
          ? "SELECT entity, revision, seed_key FROM process_maps WHERE id = ? FOR UPDATE"
          : "SELECT entity, seed_key FROM process_maps WHERE id = ? FOR UPDATE"
      )
      .get(input.id)) as
      | { entity: string | null; revision?: number | null; seed_key?: string | null }
      | undefined;
    if (existing) {
      // The stored business owns the map: a caller cannot move or
      // overwrite another business's tree by naming their own.
      assertEntityAccess(callerEntities, normalizeEntityTag(existing.entity));
      if (entity !== normalizeEntityTag(existing.entity)) {
        throw new CompanyAccessError("A process map cannot move to another business.");
      }
      const currentRevision = typeof existing.revision === "number" ? existing.revision : 1;
      // The revision the editor loaded is required on update:
      // omitting it used to bypass stale-edit rejection entirely.
      if (typeof input.revision !== "number" || input.revision !== currentRevision) {
        throw new MapConflictError(currentRevision);
      }
      // The one-tree spine marker is protected on update too, not
      // only on insert: the spine cannot lose its marker (that
      // stripped its delete protection), and a branch cannot take
      // the marker while a spine already exists (that made two).
      const existingSeedKey = existing.seed_key ?? null;
      const nextSeedKey = input.seedKey ?? null;
      if (existingSeedKey === PROCESS_TREE_SEED_KEY && nextSeedKey !== PROCESS_TREE_SEED_KEY) {
        throw new CompanyAccessError(
          "The one process tree keeps its spine marker. Edit its branches instead of unmarking the tree."
        );
      }
      if (existingSeedKey && existingSeedKey !== PROCESS_TREE_SEED_KEY && nextSeedKey !== existingSeedKey) {
        throw new CompanyAccessError("A process map keeps the seed key it was created with.");
      }
      if (nextSeedKey === PROCESS_TREE_SEED_KEY && existingSeedKey !== PROCESS_TREE_SEED_KEY) {
        const spine = (await db
          .prepare("SELECT id FROM process_maps WHERE seed_key = ? AND entity = ?")
          .get(PROCESS_TREE_SEED_KEY, entity)) as { id: string } | undefined;
        if (spine && spine.id !== input.id) throw new MapConflictError(currentRevision);
      }
      if (nextSeedKey && nextSeedKey !== existingSeedKey) {
        // Seed keys are unique per business, not globally: another
        // business holding the same key (its own spine) is no clash.
        const clash = (await db
          .prepare("SELECT id FROM process_maps WHERE seed_key = ? AND entity = ? AND id <> ?")
          .get(nextSeedKey, entity, input.id)) as { id: string } | undefined;
        if (clash?.id && clash.id !== input.id) throw new MapConflictError(currentRevision);
      }
      const nextRevision = currentRevision + 1;
      if (withRevision) {
        await db
          .prepare(
            `UPDATE process_maps SET title = ?, seed_key = ?, current_json = ?,
             updated_at = ?, revision = ? WHERE id = ?`
          )
          .run(
            input.title,
            input.seedKey ?? null,
            JSON.stringify(input.current),
            today,
            nextRevision,
            input.id
          );
      } else {
        await db
          .prepare(
            `UPDATE process_maps SET title = ?, seed_key = ?, current_json = ?,
             updated_at = ? WHERE id = ?`
          )
          .run(
            input.title,
            input.seedKey ?? null,
            JSON.stringify(input.current),
            today,
            input.id
          );
      }
      await db.exec("COMMIT");
      return { ok: true, updatedAt: today, revision: nextRevision, entity: normalizeEntityTag(existing.entity) };
    }
    if (typeof input.revision === "number" && input.revision > 0) {
      throw new MapConflictError(0);
    }
    if (input.seedKey === PROCESS_TREE_SEED_KEY) {
      // One process tree per business, enforced at the write path.
      const spine = (await db
        .prepare("SELECT id FROM process_maps WHERE seed_key = ? AND entity = ?")
        .get(PROCESS_TREE_SEED_KEY, entity)) as { id: string } | undefined;
      if (spine && spine.id !== input.id) throw new MapConflictError(0);
    }
    if (input.seedKey) {
      // Per business, as on update: a second business creates its
      // own spine with the same seed key.
      const clash = (await db
        .prepare("SELECT id FROM process_maps WHERE seed_key = ? AND entity = ? AND id <> ?")
        .get(input.seedKey, entity, input.id)) as { id: string } | undefined;
      if (clash?.id && clash.id !== input.id) throw new MapConflictError(0);
    }
    if (withRevision) {
      await db
        .prepare(
          `INSERT INTO process_maps (id, title, seed_key, current_json, updated_at, entity, revision)
           VALUES (?, ?, ?, ?, ?, ?, 1)`
        )
        .run(
          input.id,
          input.title,
          input.seedKey ?? null,
          JSON.stringify(input.current),
          today,
          entity
        );
    } else {
      await db
        .prepare(
          `INSERT INTO process_maps (id, title, seed_key, current_json, updated_at, entity)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.id,
          input.title,
          input.seedKey ?? null,
          JSON.stringify(input.current),
          today,
          entity
        );
    }
    await db.exec("COMMIT");
    return { ok: true, updatedAt: today, revision: 1, entity };
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
}
