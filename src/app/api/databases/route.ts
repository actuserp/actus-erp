import { getDb } from "@/lib/db";
import { defaultViews, seedDataDir } from "@/lib/seed";
import { jsonResponse } from "@/lib/crm-server";
import fs from "node:fs";
import path from "node:path";

export const dynamic = "force-dynamic";

// Create a blank database under a module: one Title column, no rows, a
// Table view, and a registry entry so it appears in the sidebar, the module
// overview, and All databases. The sub-page slug is derived from the label
// the same way the client derives it, so navigation matches.
function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export async function POST(request: Request) {
  const body = (await request.json()) as { module?: string; label?: string };
  if (typeof body.module !== "string" || typeof body.label !== "string" || !body.label.trim()) {
    return jsonResponse({ error: "module and label required" }, 400);
  }
  const label = body.label.trim();
  const db = getDb();
  let modules: { id: string }[];
  try {
    modules = JSON.parse(fs.readFileSync(path.join(seedDataDir(), "modules.json"), "utf8")) as { id: string }[];
  } catch {
    return jsonResponse({ error: "module list unavailable" }, 500);
  }
  // The rail lists the 12 top-level modules; Research, BPIC and
  // Meetings are virtual groups (see crm-app.js VIRTUAL_MODULES) whose
  // pages still live in subpages.json, so a database can still be
  // created under them from their overview page.
  const VIRTUAL_MODULES = ["bpic", "research", "meetings"];
  if (!modules.some((m) => m.id === body.module) && !VIRTUAL_MODULES.includes(body.module))
    return jsonResponse({ error: "unknown module" }, 404);
  let subKey = slugify(label);
  if (!subKey) return jsonResponse({ error: "label must contain a letter or number" }, 400);
  let key = body.module + ":" + subKey;
  let n = 2;
  while (await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get(key)) {
    subKey = slugify(label) + "-" + n;
    key = body.module + ":" + subKey;
    n++;
  }
  await db.exec("BEGIN");
  try {
    await db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)").run(
      key,
      body.module,
      subKey,
      JSON.stringify([["Title"]])
    );
    await db.prepare("INSERT INTO user_dbs (module, sub_key, label, icon, description) VALUES (?, ?, ?, ?, ?)").run(
      body.module,
      subKey,
      label,
      "databases",
      "Created in Actus"
    );
    const views = defaultViews([{ id: "c0", type: "title" }]);
    const insertView = await db.prepare(
      "INSERT INTO views (db_key, view_id, name, type, group_by, date_by, position) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    for (let i = 0; i < views.length; i++) {
      const v = views[i];
      await insertView.run(key, v.id, v.name, v.type, v.groupBy ?? null, v.dateBy ?? null, i);
    }
    await db.prepare(
      "INSERT INTO active_views (db_key, view_id) VALUES (?, 'v-table') " +
        "ON CONFLICT(db_key) DO UPDATE SET view_id = excluded.view_id"
    ).run(key);
    // A database recreated under a key that was deleted before (same label
    // as a deleted seeded database) must not inherit the deleted marker.
    await db.prepare("DELETE FROM meta WHERE key = ?").run("deleted-db:" + key);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  return jsonResponse({ ok: true, key, subKey, label });
}
