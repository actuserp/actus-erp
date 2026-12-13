// Delete a whole database and everything that belongs to it.
//
// One transaction, so a failure leaves the database untouched. The
// three core CRM databases cannot be deleted. Every other database
// can go, including seeded ones and databases created for a custom
// tab. A seeded database keeps its static sidebar page entry, so a
// deleted-db marker hides that page after reload. A database the
// user created in the app disappears with its user_dbs row.
//
// This lives in a library so two callers share one path: the
// All databases delete route, and deleting a custom database tab
// when the user chooses to delete its data too.

import type { ActusDb } from "./db";

export function isCoreCrmDbKey(dbKey: string): boolean {
  return dbKey === "crm:deals" || dbKey === "crm:contacts" || dbKey === "crm:companies";
}

export async function deleteDatabase(
  db: ActusDb,
  dbKey: string
): Promise<{ dbKey: string; deletedSearches: number }> {
  if (isCoreCrmDbKey(dbKey)) {
    throw new Error("The core CRM databases cannot be deleted.");
  }
  const row = await db.prepare("SELECT key, module, sub_key FROM seed_dbs WHERE key = ?").get(dbKey) as
    | { key: string; module: string; sub_key: string }
    | undefined;
  if (!row) throw new Error("unknown database");
  // Read before the delete below removes the row: a database the user
  // created in the app needs no deleted marker (its sidebar entry lives in
  // user_dbs), a seeded one does (its entry is static).
  const userCreated = await db
    .prepare("SELECT module FROM user_dbs WHERE module = ? AND sub_key = ?")
    .get(row.module, row.sub_key);
  let deletedSearches = 0;
  await db.exec("BEGIN");
  try {
    const byKey = async (table: string): Promise<void> => {
      await db.prepare(`DELETE FROM ${table} WHERE db_key = ?`).run(dbKey);
    };
    await byKey("seed_rows");
    await byKey("custom_cols");
    await byKey("custom_values");
    await byKey("col_labels");
    await byKey("hidden_cols");
    await byKey("views");
    await byKey("active_views");
    await byKey("record_meta");
    await db.prepare("DELETE FROM user_dbs WHERE module = ? AND sub_key = ?").run(row.module, row.sub_key);
    // Saved searches that query this database, and their dashboard slots.
    const searches = (await db.prepare("SELECT id, definition FROM saved_searches").all()) as {
      id: string;
      definition: string;
    }[];
    const dead: string[] = [];
    for (const s of searches) {
      try {
        const def = JSON.parse(s.definition) as { dbKey?: string };
        if (def && def.dbKey === dbKey) dead.push(s.id);
      } catch {
        // An unparsable definition is not this database's search.
      }
    }
    if (dead.length) {
      deletedSearches = dead.length;
      const del = await db.prepare("DELETE FROM saved_searches WHERE id = ?");
      for (const id of dead) await del.run(id);
      let layouts: { id: string; chart_ids: string; blocks?: string | null }[] = [];
      try {
        layouts = (await db.prepare("SELECT id, chart_ids, blocks FROM dashboard_layouts").all()) as typeof layouts;
      } catch {
        layouts = (await db.prepare("SELECT id, chart_ids FROM dashboard_layouts").all()) as typeof layouts;
      }
      for (const l of layouts) {
        try {
          const ids = JSON.parse(l.chart_ids) as string[];
          const kept = ids.filter((id) => dead.indexOf(id) === -1);
          if (kept.length === ids.length) continue;
          let blocksJson: string | null = null;
          if (l.blocks) {
            const blocks = (JSON.parse(l.blocks) as { chartId: string }[]).filter((b) => dead.indexOf(b.chartId) === -1);
            blocksJson = JSON.stringify(blocks);
          }
          try {
            await db.prepare("UPDATE dashboard_layouts SET chart_ids = ?, blocks = ? WHERE id = ?").run(JSON.stringify(kept), blocksJson, l.id);
          } catch {
            await db.prepare("UPDATE dashboard_layouts SET chart_ids = ? WHERE id = ?").run(JSON.stringify(kept), l.id);
          }
        } catch {
          // An unparsable layout is left alone.
        }
      }
    }
    await db.prepare("DELETE FROM seed_dbs WHERE key = ?").run(dbKey);
    // A seeded database keeps its sidebar page entry (that list lives in
    // the static seed-data files, not the database), so a marker hides the
    // page after the reload; without it the sidebar would keep linking to
    // a deleted database. A database the user created in the app needs no
    // marker: its entry lives in user_dbs, which is already deleted above.
    // A later database created under the same key must not inherit the
    // marker, so it is recorded only for seeded databases.
    if (!userCreated) {
      await db.prepare("INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value").run("deleted-db:" + dbKey);
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  // Tabs that pointed at this database go with it, so no sidebar
  // entry opens a database that no longer exists. After the commit,
  // and tolerant of a database that predates migration 0014.
  try {
    await db.prepare("DELETE FROM workspace_tabs WHERE target = ? AND kind IN ('database', 'link')").run(dbKey);
  } catch {
    // No workspace_tabs table yet: nothing to clean up.
  }
  return { dbKey, deletedSearches };
}
