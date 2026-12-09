// Live-install data patch for the Dec 9, 2026 post-audit fix batch.
//
// The seed changes in this batch (admin rename, entities cleanup) only
// apply to fresh installs. A database seeded from b60c5c4 or earlier
// still has the old rows, so this script applies the same changes to a
// live database without reseeding.
//
// Run on the machine that already has Actus seeded (the b60c5c4 install),
// from the Actus folder, with the local Supabase stack running:
//
//   node scripts/patch-live-entities-2026-12-09.mjs            (applies)
//   node scripts/patch-live-entities-2026-12-09.mjs --dry-run  (preview only)
//
// It connects with DATABASE_URL from .env.local (same value as
// postgresql://postgres:postgres@localhost:54322/postgres locally).
//
// Non-destructive: only UPDATE / INSERT / DELETE on the rows listed
// below. No TRUNCATE, no reseed, no --force. Every step checks the
// current state first and skips work that is already done, so it is
// safe to re-run. Back up first if you want a rollback:
//   pg_dump "postgresql://postgres:postgres@localhost:54322/postgres" > actus-backup.sql
//
// What it does, in order:
//   1. Rename the default admin profile (users:users u1) and its
//      entity-access row (users:entity-access ea1) to Brendan Steele.
//   2. Retag every Entity 4 row to Entity 3 (seed_rows Entity column,
//      crm_records data.entity, process_maps.entity), merging the
//      restaurant demo into the single Demo entity.
//   3. Rename the Demo entity row (ent3) to "Demo Company", prefix DEMO-.
//   4. Rename the working entity row (ent1) to "My Business LLC", prefix BUS-.
//   5. Delete the Entity 4 chart-of-accounts copy and the ent4 entity row.
//   6. Add ent6 (Actus ERP, ACT-) and ent7 (Brendan Steele Paddle
//      Company, BSP-) plus their chart-of-accounts copies, copied from
//      the live Entity 1 chart with zero opening balances.
//   7. Fix entity-access lists: drop Entity 4, add Entity 6 and Entity 7
//      for the admin (ea1) and the second admin (ea2); repair any default
//      entity still pointing at Entity 4.
//   8. Rebrand the working-entity sample content: "Burgundy Workshop"
//      becomes "My Business" (and burgundyworkshop / burgundy-workshop
//      become mybusiness / my-business) in seed_rows, including the
//      website sample content and the wg1 site domain. Research notes
//      f128/f129 are rewritten to the merged Demo entity (Entity 3).
//   9. Print a verification summary; Entity 4 must read 0 everywhere.
//
// Deliberately NOT touched: record_meta.created_by / updated_by (audit
// history stays as recorded), mbp:* and bpic:* rows (no Entity column),
// the two demo companies "Northwind Creative (Demo)" and
// "Harbor & Thyme Bistro (Demo)" (they stay as sample companies inside
// the Demo entity), and the 71 sample-data "Ron Burgundy" attributions.

import pg from "pg";
import fs from "node:fs";
import path from "node:path";

const DRY_RUN = process.argv.includes("--dry-run");

const DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:54322/postgres";

const pool = new pg.Pool({ connectionString: DATABASE_URL });

const log = [];
function note(msg) {
  log.push(msg);
  console.log(msg);
}

function deepReplace(value, from, to) {
  if (typeof value === "string") return value.split(from).join(to);
  if (Array.isArray(value)) return value.map((v) => deepReplace(v, from, to));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepReplace(v, from, to);
    return out;
  }
  return value;
}

async function main() {
  const client = await pool.connect();
  try {
    if (DRY_RUN) note("DRY RUN: no changes will be written.");
    note("Connected to " + DATABASE_URL.replace(/:[^:@/]+@/, ":****@"));

    // --- Read the database layout (Entity column indexes vary per database).
    // seed_dbs columns: key (the db key), module, sub_key, cols, where
    // cols is a JSON array of [label, type?] pairs.
    const dbsRes = await client.query("SELECT key, cols FROM seed_dbs");
    const colsByKey = new Map(dbsRes.rows.map((r) => [r.key, JSON.parse(r.cols)]));
    const entityIdx = (dbKey) => {
      const cols = colsByKey.get(dbKey) || [];
      return cols.findIndex((c) => c[0] === "Entity");
    };
    const entCols = colsByKey.get("users:entities") || [];
    const entNameIdx = entCols.findIndex((c) => c[0] === "Legal name") + 1;
    const entTaxIdx = entCols.findIndex((c) => c[0] === "Tax ID") + 1;
    const entPrefixIdx = entCols.findIndex((c) => c[0] === "Invoice prefix") + 1;
    const coaCols = colsByKey.get("accounting:chart-of-accounts") || [];
    const coaEntityIdx = coaCols.findIndex((c) => c[0] === "Entity") + 1;
    const coaBalanceIdx = coaCols.findIndex((c) => c[0] === "Balance") + 1;

    const getRow = async (dbKey, id) => {
      const res = await client.query("SELECT cells, position FROM seed_rows WHERE db_key = $1 AND id = $2", [dbKey, id]);
      if (res.rows.length === 0) return null;
      return { cells: JSON.parse(res.rows[0].cells), position: res.rows[0].position };
    };
    const putCells = async (dbKey, id, cells) => {
      if (DRY_RUN) return;
      await client.query("UPDATE seed_rows SET cells = $1 WHERE db_key = $2 AND id = $3", [JSON.stringify(cells), dbKey, id]);
    };

    // --- 1. Admin rename: u1 and ea1.
    const u1 = await getRow("users:users", "u1");
    if (u1 && u1.cells[1] !== "Brendan Steele") {
      u1.cells[1] = "Brendan Steele";
      await putCells("users:users", "u1", u1.cells);
      note("Renamed admin u1 to Brendan Steele.");
    } else if (u1) note("Admin u1 is already Brendan Steele; skipping.");
    else note("WARNING: users:users u1 not found; admin rename skipped.");
    const ea1 = await getRow("users:entity-access", "ea1");
    if (ea1 && ea1.cells[1] !== "Brendan Steele") {
      ea1.cells[1] = "Brendan Steele";
      await putCells("users:entity-access", "ea1", ea1.cells);
      note("Renamed entity-access ea1 to Brendan Steele.");
    } else if (ea1) note("Entity-access ea1 is already Brendan Steele; skipping.");

    // --- 2. Retag Entity 4 to Entity 3.
    let retagged = 0;
    if (DRY_RUN) {
      const c = await client.query("SELECT count(*) AS n FROM process_maps WHERE entity = 'Entity 4'");
      retagged += Number(c.rows[0].n);
    } else {
      const pm = await client.query("UPDATE process_maps SET entity = 'Entity 3' WHERE entity = 'Entity 4' RETURNING id");
      retagged += pm.rowCount;
    }
    note(`Retagged ${retagged} process map(s) from Entity 4 to Entity 3.`);
    const crmRes = await client.query("SELECT db, id, data FROM crm_records");
    let crmRetagged = 0;
    for (const row of crmRes.rows) {
      const data = JSON.parse(row.data);
      if (data.entity === "Entity 4") {
        data.entity = "Entity 3";
        if (!DRY_RUN) {
          await client.query("UPDATE crm_records SET data = $1 WHERE db = $2 AND id = $3", [JSON.stringify(data), row.db, row.id]);
        }
        crmRetagged++;
      }
    }
    note(`Retagged ${crmRetagged} CRM record(s) from Entity 4 to Entity 3.`);
    let seedRetagged = 0;
    const seedRes = await client.query("SELECT db_key, id, cells FROM seed_rows");
    for (const row of seedRes.rows) {
      const idx = entityIdx(row.db_key);
      if (idx < 0) continue;
      const cells = JSON.parse(row.cells);
      if (cells[idx + 1] === "Entity 4") {
        cells[idx + 1] = "Entity 3";
        if (!DRY_RUN) {
          await client.query("UPDATE seed_rows SET cells = $1 WHERE db_key = $2 AND id = $3", [JSON.stringify(cells), row.db_key, row.id]);
        }
        seedRetagged++;
      }
    }
    note(`Retagged ${seedRetagged} seed row(s) from Entity 4 to Entity 3.`);
    // Duplicate sidebar presets after the merge would be two rows for the
    // same user, entity, and tab. Report them; do not delete silently.
    const dupRes = await client.query(
      "SELECT db_key, id, cells FROM seed_rows WHERE db_key = 'users:sidebar-customization'"
    );
    const seen = new Map();
    for (const row of dupRes.rows) {
      const cells = JSON.parse(row.cells);
      const key = [cells[1], cells[2], cells[3]].join("|");
      if (seen.has(key)) note(`WARNING: duplicate sidebar preset after merge: ${seen.get(key)} and ${row.id} (same user/entity/tab).`);
      else seen.set(key, row.id);
    }

    // --- 3. Rename the Demo entity row (ent3).
    const ent3 = await getRow("users:entities", "ent3");
    if (ent3) {
      const before = JSON.stringify(ent3.cells);
      ent3.cells[entNameIdx] = "Demo Company";
      ent3.cells[entTaxIdx] = "";
      ent3.cells[entPrefixIdx] = "DEMO-";
      if (JSON.stringify(ent3.cells) !== before) {
        await putCells("users:entities", "ent3", ent3.cells);
        note('Renamed ent3 to "Demo Company" (prefix DEMO-, tax ID blank).');
      } else note('Demo entity ent3 is already "Demo Company"; skipping.');
    } else note("WARNING: users:entities ent3 not found; Demo rename skipped.");

    // --- 4. Rename the working entity row (ent1).
    const ent1 = await getRow("users:entities", "ent1");
    if (ent1) {
      const before = JSON.stringify(ent1.cells);
      ent1.cells[entNameIdx] = "My Business LLC";
      ent1.cells[entPrefixIdx] = "BUS-";
      if (JSON.stringify(ent1.cells) !== before) {
        await putCells("users:entities", "ent1", ent1.cells);
        note('Renamed ent1 to "My Business LLC" (prefix BUS-).');
      } else note('Working entity ent1 is already "My Business LLC"; skipping.');
    } else note("WARNING: users:entities ent1 not found; working-entity rename skipped.");

    // --- 5. Delete the Entity 4 chart copy and entity row.
    const coaDel = await client.query("SELECT count(*) AS n FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts' AND id LIKE '%-ent4'");
    const entDel = await client.query("SELECT count(*) AS n FROM seed_rows WHERE db_key = 'users:entities' AND id = 'ent4'");
    if (!DRY_RUN) {
      await client.query("DELETE FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts' AND id LIKE '%-ent4'");
      await client.query("DELETE FROM record_meta WHERE db_key = 'accounting:chart-of-accounts' AND row_id LIKE '%-ent4'");
      await client.query("DELETE FROM seed_rows WHERE db_key = 'users:entities' AND id = 'ent4'");
      await client.query("DELETE FROM record_meta WHERE db_key = 'users:entities' AND row_id = 'ent4'");
    }
    note(`Deleted ${Number(coaDel.rows[0].n)} Entity 4 chart-of-accounts copy row(s) and ${Number(entDel.rows[0].n)} ent4 entity row(s).`);

    // --- 6. Add ent6 (Actus ERP) and ent7 (Brendan Steele Paddle Company).
    const maxPosRes = await client.query("SELECT max(position) AS m FROM seed_rows WHERE db_key = 'users:entities'");
    let nextPos = Number(maxPosRes.rows[0].m ?? 0) + 1;
    const newEntities = [
      { id: "ent6", tag: "Entity 6", name: "Actus ERP", prefix: "ACT-" },
      { id: "ent7", tag: "Entity 7", name: "Brendan Steele Paddle Company", prefix: "BSP-" },
    ];
    for (const e of newEntities) {
      const existing = await getRow("users:entities", e.id);
      if (existing) {
        note(`Entity row ${e.id} already exists; skipping insert.`);
        continue;
      }
      const cells = ["", e.tag, e.name, "", "USD", "December 31", e.prefix, "", "Active"];
      if (!DRY_RUN) {
        await client.query("INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('users:entities', $1, $2, $3)", [e.id, JSON.stringify(cells), nextPos]);
      }
      nextPos++;
      note(`Added entity ${e.id} ${e.tag} "${e.name}" (prefix ${e.prefix}).`);
    }
    // Chart copies, copied from the live Entity 1 chart with zero balances.
    const coa1 = await client.query("SELECT id, cells, position FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts' AND id NOT LIKE '%-ent%' ORDER BY position");
    for (const e of newEntities) {
      let copied = 0;
      for (const row of coa1.rows) {
        const newId = row.id + "-" + e.id;
        const existing = await client.query("SELECT 1 FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts' AND id = $1", [newId]);
        if (existing.rows.length > 0) continue;
        const cells = JSON.parse(row.cells);
        cells[coaBalanceIdx] = 0;
        cells[coaEntityIdx] = e.tag;
        if (!DRY_RUN) {
          await client.query("INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('accounting:chart-of-accounts', $1, $2, $3)", [newId, JSON.stringify(cells), row.position]);
        }
        copied++;
      }
      note(`Copied ${copied} chart-of-accounts row(s) for ${e.tag} (zero opening balances).`);
    }

    // --- 7. Fix entity-access lists.
    const accessRes = await client.query("SELECT db_key, id, cells FROM seed_rows WHERE db_key = 'users:entity-access'");
    for (const row of accessRes.rows) {
      const cells = JSON.parse(row.cells);
      const allowed = String(cells[2] || "").split(",").map((s) => s.trim()).filter(Boolean);
      let changed = false;
      const without4 = allowed.filter((t) => t !== "Entity 4");
      if (without4.length !== allowed.length) changed = true;
      let next = without4;
      if (row.id === "ea1" || row.id === "ea2") {
        for (const t of ["Entity 6", "Entity 7"]) if (!next.includes(t)) { next = [...next, t]; changed = true; }
      }
      if (changed) {
        cells[2] = next.join(", ");
        if (!DRY_RUN) await client.query("UPDATE seed_rows SET cells = $1 WHERE db_key = $2 AND id = $3", [JSON.stringify(cells), row.db_key, row.id]);
        note(`Updated entity-access ${row.id} allowed list to "${cells[2]}".`);
      }
      if (cells[3] === "Entity 4") {
        cells[3] = "Entity 1";
        if (!DRY_RUN) await client.query("UPDATE seed_rows SET cells = $1 WHERE db_key = $2 AND id = $3", [JSON.stringify(cells), row.db_key, row.id]);
        note(`Repaired entity-access ${row.id} default entity (Entity 4 -> Entity 1).`);
      }
    }

    // --- 8. Rebrand the working-entity sample content.
    const site = await getRow("website:sites", "wg1");
    if (site) {
      const before = JSON.stringify(site.cells);
      if (site.cells[3] === "burgundyworkshop.example.com") site.cells[3] = "mybusiness.example.com";
      if (site.cells[5] === "https://staging.example.com/burgundy-workshop") site.cells[5] = "https://staging.example.com/my-business";
      if (JSON.stringify(site.cells) !== before) {
        await putCells("website:sites", "wg1", site.cells);
        note("Rebranded website site wg1 to mybusiness.example.com.");
      }
    }
    const allRows = await client.query("SELECT db_key, id, cells FROM seed_rows");
    let rebranded = 0;
    for (const row of allRows.rows) {
      const cells = JSON.parse(row.cells);
      let next = deepReplace(cells, "Burgundy Workshop", "My Business");
      next = deepReplace(next, "burgundyworkshop", "mybusiness");
      next = deepReplace(next, "burgundy-workshop", "my-business");
      if (JSON.stringify(next) !== JSON.stringify(cells)) {
        if (!DRY_RUN) await client.query("UPDATE seed_rows SET cells = $1 WHERE db_key = $2 AND id = $3", [JSON.stringify(next), row.db_key, row.id]);
        rebranded++;
      }
    }
    note(`Rebranded ${rebranded} seed row(s) from "Burgundy Workshop" to "My Business".`);

    // --- 8b. Research notes f128/f129 describe the demo datasets by
    // entity. Rewrite them to the merged Demo entity (Entity 3), matching
    // the fresh seed text exactly.
    const featureNotes = {
      f128: ["f128", "Demo accounts: agency demo dataset (Demo entity)", "Shipped", "Medium", "Stream 2 (Dec 8, 2026): fictional marketing agency in the Demo entity (Entity 3). CRM (4 companies, 6 contacts, 5 deals), 3 projects, 3 jobs, 6 tasks, content calendar, social, email, ads, 3 quotes, 2 retainers, 3 document templates, 3 workflows, 3 process maps with pre-drawn graphs, 2 SOPs. Module preset: Purchasing and HR off (per-user-per-entity sidebar customization for the multi-entity users)."],
      f129: ["f129", "Demo accounts: restaurant demo dataset (Demo entity)", "Shipped", "Medium", "Stream 2 (Dec 8, 2026): fictional restaurant in the Demo entity (Entity 3). CRM (5 companies incl. 3 suppliers, 5 contacts, 3 catering deals), 4 suppliers, 3 purchase orders, 6 products/stock and menu/service items, 4 bookings, 5 employees, 4 shifts, 2 catering jobs, 4 tasks, 2 catering quotes, 2 document templates, 3 workflows, 3 process maps with pre-drawn graphs, 2 SOPs. Module preset: Integrations off."],
    };
    for (const [id, cells] of Object.entries(featureNotes)) {
      const row = await getRow("research:features", id);
      if (!row) { note(`WARNING: research:features ${id} not found; note rewrite skipped.`); continue; }
      if (JSON.stringify(row.cells) !== JSON.stringify(cells)) {
        await putCells("research:features", id, cells);
        note(`Rewrote research note ${id} to the merged Demo entity.`);
      } else note(`Research note ${id} already describes the Demo entity; skipping.`);
    }

    // --- 9. Verification summary.
    note("--- Verification ---");
    const ents = await client.query("SELECT id, cells FROM seed_rows WHERE db_key = 'users:entities' ORDER BY position");
    for (const row of ents.rows) {
      const c = JSON.parse(row.cells);
      note(`Entity: ${row.id} ${c[1]} "${c[2]}" prefix ${c[6]} status ${c[8]}`);
    }
    const left4 = await client.query(
      "SELECT (SELECT count(*) FROM seed_rows WHERE cells::text LIKE '%Entity 4%') + (SELECT count(*) FROM crm_records WHERE data::text LIKE '%Entity 4%') + (SELECT count(*) FROM process_maps WHERE entity = 'Entity 4') AS n"
    );
    note(`Rows still mentioning Entity 4: ${Number(left4.rows[0].n)} (expected 0).`);
    const leftB = await client.query("SELECT count(*) AS n FROM seed_rows WHERE cells::text LIKE '%Burgundy Workshop%' OR cells::text LIKE '%burgundyworkshop%' OR cells::text LIKE '%burgundy-workshop%'");
    note(`Seed rows still mentioning Burgundy Workshop: ${Number(leftB.rows[0].n)} (expected 0).`);
    const u1After = await getRow("users:users", "u1");
    if (u1After) note(`Admin u1 name: ${u1After.cells[1]} (expected Brendan Steele).`);
    const coaCounts = await client.query(
      "SELECT substring(id from '-ent[0-9]+$') AS suffix, count(*) AS n FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts' GROUP BY suffix ORDER BY suffix"
    );
    for (const row of coaCounts.rows) note(`Chart-of-accounts copy ${row.suffix || "(base)"}: ${row.n} rows.`);
    note(DRY_RUN ? "DRY RUN complete. Re-run without --dry-run to apply." : "Patch complete.");
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Live patch failed: " + (err && err.message ? err.message : err));
  process.exit(1);
});
