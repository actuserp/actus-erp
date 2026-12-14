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
import { assertEntityAccess, normalizeEntityTag } from "./company-access";

export type MapGraph = { nodes: unknown[]; edges: unknown[]; steps: unknown[] };

export type SaveMapInput = {
  id: string;
  title: string;
  seedKey?: string | null;
  current: MapGraph;
  afterA?: MapGraph | null;
  afterB?: MapGraph | null;
  afterC?: MapGraph | null;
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
    .prepare("SELECT entity FROM process_maps WHERE id = ?")
    .get(id)) as { entity: string | null } | undefined;
  if (!existing) return false;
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
  callerEntities: string[] | null
): Promise<{ ok: true; updatedAt: string; revision: number; entity: string }> {
  return withMapLock(() => saveMapLocked(db, input, callerEntities));
}

async function saveMapLocked(
  db: ActusDb,
  input: SaveMapInput,
  callerEntities: string[] | null
): Promise<{ ok: true; updatedAt: string; revision: number; entity: string }> {
  const entity = assertEntityAccess(callerEntities, normalizeEntityTag(input.entity));
  const today = new Date().toISOString().slice(0, 10);
  const withRevision = await hasRevisionColumn(db);
  await db.exec("BEGIN");
  try {
    const existing = (await db
      .prepare(
        withRevision
          ? "SELECT entity, revision FROM process_maps WHERE id = ? FOR UPDATE"
          : "SELECT entity FROM process_maps WHERE id = ? FOR UPDATE"
      )
      .get(input.id)) as { entity: string | null; revision?: number | null } | undefined;
    if (existing) {
      // The stored business owns the map: a caller cannot move or
      // overwrite another business's tree by naming their own.
      assertEntityAccess(callerEntities, normalizeEntityTag(existing.entity));
      const currentRevision = typeof existing.revision === "number" ? existing.revision : 1;
      if (typeof input.revision === "number" && input.revision !== currentRevision) {
        throw new MapConflictError(currentRevision);
      }
      const nextRevision = currentRevision + 1;
      if (withRevision) {
        await db
          .prepare(
            `UPDATE process_maps SET title = ?, seed_key = ?, current_json = ?, after_a_json = ?,
             after_b_json = ?, after_c_json = ?, updated_at = ?, revision = ? WHERE id = ?`
          )
          .run(
            input.title,
            input.seedKey ?? null,
            JSON.stringify(input.current),
            input.afterA ? JSON.stringify(input.afterA) : null,
            input.afterB ? JSON.stringify(input.afterB) : null,
            input.afterC ? JSON.stringify(input.afterC) : null,
            today,
            nextRevision,
            input.id
          );
      } else {
        await db
          .prepare(
            `UPDATE process_maps SET title = ?, seed_key = ?, current_json = ?, after_a_json = ?,
             after_b_json = ?, after_c_json = ?, updated_at = ? WHERE id = ?`
          )
          .run(
            input.title,
            input.seedKey ?? null,
            JSON.stringify(input.current),
            input.afterA ? JSON.stringify(input.afterA) : null,
            input.afterB ? JSON.stringify(input.afterB) : null,
            input.afterC ? JSON.stringify(input.afterC) : null,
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
    if (withRevision) {
      await db
        .prepare(
          `INSERT INTO process_maps (id, title, seed_key, current_json, after_a_json, after_b_json, after_c_json, updated_at, entity, revision)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        )
        .run(
          input.id,
          input.title,
          input.seedKey ?? null,
          JSON.stringify(input.current),
          input.afterA ? JSON.stringify(input.afterA) : null,
          input.afterB ? JSON.stringify(input.afterB) : null,
          input.afterC ? JSON.stringify(input.afterC) : null,
          today,
          entity
        );
    } else {
      await db
        .prepare(
          `INSERT INTO process_maps (id, title, seed_key, current_json, after_a_json, after_b_json, after_c_json, updated_at, entity)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.id,
          input.title,
          input.seedKey ?? null,
          JSON.stringify(input.current),
          input.afterA ? JSON.stringify(input.afterA) : null,
          input.afterB ? JSON.stringify(input.afterB) : null,
          input.afterC ? JSON.stringify(input.afterC) : null,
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
