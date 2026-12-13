import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

// Delete a whole database and everything that belongs to it: its rows,
// views, custom columns and their values, renamed labels, hidden-column
// settings, active-view entry, record metadata, saved searches that query
// it (and their slots on dashboards), and its registry entry. One
// transaction, so a failure leaves the database untouched.
//
// The three core CRM databases (deals, contacts, companies) cannot be
// deleted: the CRM pages, relations, and accounting flows hard-code them.
// Every other database can go, including seeded ones; a seeded database
// keeps its sidebar page entry (that list lives in the static seed-data
// files, not the database), and opening it afterwards shows the empty
// "planned" placeholder. A database the user created in the app
// (user_dbs) disappears from the sidebar completely, which is how the
// stuck "Audit board test" database is removed.
export async function POST(request: Request) {
  const body = (await request.json()) as { dbKey?: string };
  if (typeof body.dbKey !== "string" || !body.dbKey.trim()) {
    return jsonResponse({ error: "dbKey required" }, 400);
  }
  const dbKey = body.dbKey.trim();
  if (dbKey === "crm:deals" || dbKey === "crm:contacts" || dbKey === "crm:companies") {
    return jsonResponse({ error: "The core CRM databases cannot be deleted." }, 400);
  }
  const db = getDb();
  const row = await db.prepare("SELECT key, module, sub_key FROM seed_dbs WHERE key = ?").get(dbKey) as
    | { key: string; module: string; sub_key: string }
    | undefined;
  if (!row) return jsonResponse({ error: "unknown database" }, 404);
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
  return jsonResponse({ ok: true, dbKey, deletedSearches });
}
