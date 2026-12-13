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
// All databases delete route, and deleting a custom tab when the
// user chooses to delete its data too. That choice must remove the
// database itself, its records, its views including chart views,
// and the saved charts and reports that query it. Keeping the data
// never calls this path.
//
// Optional tables are checked before the transaction starts. A
// delete against a table an older install does not have yet would
// abort the whole transaction in Postgres, roll every delete back,
// and leave the database behind after its tab was already gone.

import type { ActusDb } from "./db";

export function isCoreCrmDbKey(dbKey: string): boolean {
  return dbKey === "crm:deals" || dbKey === "crm:contacts" || dbKey === "crm:companies";
}

/** True when a saved search or chart definition queries dbKey. */
export function savedSearchTargetsDb(definition: unknown, dbKey: string): boolean {
  if (!definition || typeof definition !== "object") return false;
  if (Array.isArray(definition)) {
    return definition.some((item) => savedSearchTargetsDb(item, dbKey));
  }
  for (const [key, value] of Object.entries(definition as Record<string, unknown>)) {
    if (key === "dbKey" && value === dbKey) return true;
    if (value && typeof value === "object" && savedSearchTargetsDb(value, dbKey)) return true;
  }
  return false;
}

async function tableExists(db: ActusDb, table: string): Promise<boolean> {
  try {
    const row = (await db
      .prepare("SELECT to_regclass(?) AS t")
      .get("public." + table)) as { t: string | null } | undefined;
    return !!row?.t;
  } catch {
    // A database handle without to_regclass keeps the old behavior:
    // try the delete and let a real error surface.
    return true;
  }
}

async function columnExists(db: ActusDb, table: string, column: string): Promise<boolean> {
  try {
    const row = (await db
      .prepare(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ? AND column_name = ?"
      )
      .get(table, column)) as { column_name: string } | undefined;
    return !!row;
  } catch {
    return true;
  }
}

const OPTIONAL_BY_KEY_TABLES = [
  "custom_cols",
  "custom_values",
  "col_labels",
  "hidden_cols",
  "views",
  "active_views",
  "record_meta",
  "column_access",
  "column_orders",
] as const;

export async function deleteDatabase(
  db: ActusDb,
  dbKey: string
): Promise<{ dbKey: string; deletedSearches: number }> {
  if (isCoreCrmDbKey(dbKey)) {
    throw new Error("The core CRM databases cannot be deleted.");
  }
  const row = (await db.prepare("SELECT key, module, sub_key FROM seed_dbs WHERE key = ?").get(dbKey)) as
    | { key: string; module: string; sub_key: string }
    | undefined;
  if (!row) throw new Error("unknown database");

  const present = new Set<string>();
  for (const table of [
    ...OPTIONAL_BY_KEY_TABLES,
    "user_dbs",
    "saved_searches",
    "dashboard_layouts",
    "meta",
    "workspace_tabs",
  ]) {
    if (await tableExists(db, table)) present.add(table);
  }
  const layoutsHaveBlocks = present.has("dashboard_layouts")
    ? await columnExists(db, "dashboard_layouts", "blocks")
    : false;

  // Read before the delete below removes the row: a database the user
  // created in the app needs no deleted marker (its sidebar entry lives in
  // user_dbs), a seeded one does (its entry is static). A tab database
  // has no user_dbs row, so it takes the marker, which also keeps a
  // static page with the same key hidden after the delete.
  const userCreated = present.has("user_dbs")
    ? await db
        .prepare("SELECT module FROM user_dbs WHERE module = ? AND sub_key = ?")
        .get(row.module, row.sub_key)
    : undefined;
  let deletedSearches = 0;
  await db.exec("BEGIN");
  try {
    const byKey = async (table: string): Promise<void> => {
      await db.prepare(`DELETE FROM ${table} WHERE db_key = ?`).run(dbKey);
    };
    await byKey("seed_rows");
    for (const table of OPTIONAL_BY_KEY_TABLES) {
      if (present.has(table)) await byKey(table);
    }
    if (present.has("user_dbs")) {
      await db.prepare("DELETE FROM user_dbs WHERE module = ? AND sub_key = ?").run(row.module, row.sub_key);
    }
    // Saved searches and charts that query this database, and their
    // dashboard slots. Chart views in the views table went above.
    if (present.has("saved_searches")) {
      const searches = (await db.prepare("SELECT id, definition FROM saved_searches").all()) as {
        id: string;
        definition: string;
      }[];
      const dead: string[] = [];
      for (const s of searches) {
        try {
          if (savedSearchTargetsDb(JSON.parse(s.definition) as unknown, dbKey)) dead.push(s.id);
        } catch {
          // An unparsable definition is not this database's search.
        }
      }
      if (dead.length) {
        deletedSearches = dead.length;
        const del = await db.prepare("DELETE FROM saved_searches WHERE id = ?");
        for (const id of dead) await del.run(id);
        if (present.has("dashboard_layouts")) {
          const layouts = (await db
            .prepare(
              layoutsHaveBlocks
                ? "SELECT id, chart_ids, blocks FROM dashboard_layouts"
                : "SELECT id, chart_ids FROM dashboard_layouts"
            )
            .all()) as { id: string; chart_ids: string; blocks?: string | null }[];
          for (const l of layouts) {
            try {
              const ids = JSON.parse(l.chart_ids) as string[];
              const kept = ids.filter((id) => dead.indexOf(id) === -1);
              const parsedBlocks = l.blocks
                ? (JSON.parse(l.blocks) as { chartId: string }[])
                : null;
              const blocks = parsedBlocks
                ? parsedBlocks.filter((b) => dead.indexOf(b.chartId) === -1)
                : null;
              const blocksChanged =
                blocks !== null && parsedBlocks !== null && blocks.length !== parsedBlocks.length;
              if (kept.length === ids.length && !blocksChanged) continue;
              if (layoutsHaveBlocks) {
                await db
                  .prepare("UPDATE dashboard_layouts SET chart_ids = ?, blocks = ? WHERE id = ?")
                  .run(JSON.stringify(kept), blocks ? JSON.stringify(blocks) : l.blocks ?? null, l.id);
              } else {
                await db
                  .prepare("UPDATE dashboard_layouts SET chart_ids = ? WHERE id = ?")
                  .run(JSON.stringify(kept), l.id);
              }
            } catch {
              // An unparsable layout is left alone.
            }
          }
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
    if (!userCreated && present.has("meta")) {
      await db
        .prepare(
          "INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
        )
        .run("deleted-db:" + dbKey);
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  // Tabs that pointed at this database go with it, so no sidebar
  // entry opens a database that no longer exists. After the commit,
  // and tolerant of a database that predates migration 0014.
  if (present.has("workspace_tabs")) {
    try {
      await db
        .prepare("DELETE FROM workspace_tabs WHERE target = ? AND kind IN ('database', 'link')")
        .run(dbKey);
    } catch {
      // No workspace_tabs table yet: nothing to clean up.
    }
  }
  return { dbKey, deletedSearches };
}
