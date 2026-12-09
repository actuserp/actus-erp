// Postgres schema and seeding for the Actus app (local Supabase model,
// Dec 2026). The schema itself lives in supabase/migrations/
// 0001_initial_schema.sql and is applied by scripts/db-migrate.mjs;
// this file only inserts the seed rows.
// Seed data lives in seed-data/*.json, extracted verbatim from the Actus CRM
// mockup: fictional movie names only, never real names from the user's life.
// Exception: the bpic:* databases, and the BPIC company and contact in
// crm.json, are real Business Process Improvement Consultant data migrated
// from the user's Notion workspace in Dec 2026 at his direction.

import type { ActusDb } from "./db";
import { ensureSocialSchema } from "./social-schema";
import fs from "node:fs";
import path from "node:path";


export function seedDataDir(): string {
  return path.join(process.cwd(), "seed-data");
}

function readJson<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(seedDataDir(), name), "utf8")) as T;
}

// Compatibility shim: the schema used to be created here (SQLite
// ensureSchema). It now lives in supabase/migrations/0001_initial_schema.sql
// and is applied by scripts/db-migrate.mjs, so there is nothing to do.
// Kept so older callers keep compiling; new code must not run DDL
// through the adapter.
export async function ensureSchema(_db: ActusDb): Promise<void> {
  return;
}

export type ColDef = { id: string; label?: string; type: string };

// Base column metadata for the three CRM databases, mirroring the mockup's
// crmColMeta function exactly (id, label, type, options where they apply).
// Multi-entity tags on CRM records (Part 3): Entity is the hard boundary,
// Location and Department are analytic tags inside the entity, Project is
// the job the record belongs to. Values are seeded in crm.json; a record
// without one renders empty and takes the active entity when created.
export const ENTITY_TAGS = ["Entity 1", "Entity 2", "Entity 3", "Entity 5", "Entity 6", "Entity 7"];
export const LOCATION_TAGS = ["Fort Mill", "Remote"];
export const DEPARTMENT_TAGS = ["Sales", "Delivery/Operations", "Admin"];

export const CRM_COLS: Record<string, { id: string; label: string; type: string; options?: string[] }[]> = {
  deals: [
    { id: "name", label: "Deal", type: "title" },
    { id: "company", label: "Company", type: "relation" },
    { id: "contact", label: "Contact", type: "relation" },
    { id: "stage", label: "Stage", type: "status", options: ["New lead", "Contacted", "Qualified", "Proposal", "Negotiation", "Won", "Lost"] },
    { id: "value", label: "Value", type: "money" },
    { id: "next", label: "Next step", type: "date" },
    { id: "owner", label: "Owner", type: "person" },
    { id: "entity", label: "Entity", type: "status", options: ENTITY_TAGS },
    { id: "location", label: "Location", type: "status", options: LOCATION_TAGS },
    { id: "department", label: "Department", type: "status", options: DEPARTMENT_TAGS },
    { id: "project", label: "Project", type: "text" },
  ],
  contacts: [
    { id: "name", label: "Name", type: "title" },
    { id: "company", label: "Company", type: "relation" },
    { id: "dealsRel", label: "Deals", type: "relation" },
    { id: "status", label: "Status", type: "status", options: ["Lead", "Active", "Customer", "Dormant"] },
    { id: "email", label: "Email", type: "email" },
    { id: "follow", label: "Follow up", type: "date" },
    { id: "owner", label: "Owner", type: "person" },
    { id: "entity", label: "Entity", type: "status", options: ENTITY_TAGS },
    { id: "location", label: "Location", type: "status", options: LOCATION_TAGS },
    { id: "department", label: "Department", type: "status", options: DEPARTMENT_TAGS },
  ],
  companies: [
    { id: "name", label: "Company", type: "title" },
    { id: "contactsRel", label: "Contacts", type: "relation" },
    { id: "dealsRel", label: "Deals", type: "relation" },
    { id: "industry", label: "Industry", type: "text" },
    { id: "type", label: "Type", type: "status", options: ["Client", "Prospect", "Supplier", "Partner", "Own business"] },
    { id: "review", label: "Review on", type: "date" },
    { id: "owner", label: "Owner", type: "person" },
    { id: "entity", label: "Entity", type: "status", options: ENTITY_TAGS },
    { id: "location", label: "Location", type: "status", options: LOCATION_TAGS },
    { id: "department", label: "Department", type: "status", options: DEPARTMENT_TAGS },
  ],
};

// Default views for a database, mirroring the mockup's ensureViews exactly:
// always a Table, plus a Board grouped by the first Status column and a
// Calendar placed by the first Date column, when those columns exist.
export function defaultViews(schema: ColDef[]): { id: string; name: string; type: string; groupBy?: string; dateBy?: string }[] {
  const views: { id: string; name: string; type: string; groupBy?: string; dateBy?: string }[] = [
    { id: "v-table", name: "Table", type: "table" },
  ];
  const st = schema.find((c) => c.type === "status");
  const dt = schema.find((c) => c.type === "date");
  if (st) views.push({ id: "v-board", name: "Board", type: "board", groupBy: st.id });
  if (dt) views.push({ id: "v-cal", name: "Calendar", type: "calendar", dateBy: dt.id });
  return views;
}

function seedTypeOf(raw: string | undefined): string {
  if (raw === "chip") return "status";
  if (raw === "select") return "select";
  if (raw === "tags") return "tags";
  if (raw === "money") return "money";
  if (raw === "number") return "number";
  if (raw === "date") return "date";
  if (raw === "file") return "file";
  if (raw === "place") return "place";
  // Onboarding task completion (rank 20): a base checkbox column, so the
  // table renders a real checkbox that saves through the cell route.
  if (raw === "checkbox") return "checkbox";
  return "text";
}

type CrmJson = Record<string, { records: Record<string, unknown>[] } & Record<string, unknown>>;
type CustomColumnsJson = {
  columns: Record<string, { id: string; label: string; type: string; options?: string[]; target?: string; multi?: boolean; position: number }[]>;
  values: Record<string, Record<string, Record<string, string>>>;
};

// Seeded custom columns: Person and Relation columns the seed.json column
// format cannot express, with their values. Relation columns carry their
// target database here so the panel and Properties show the real target.
type SeedJson = Record<string, { cols: [string, string?][]; rows: unknown[][] }>;

// Copy Entity 1's chart of accounts to one other entity, reading the
// template rows out of the database (whatever they are at call time).
// A copied row keeps its account name, code and type, gets a new id
// (original id + "-" + entity row id), a zero opening balance, and the
// new entity's tag. Used by copyChartOfAccounts at seed time and by the
// demo-data loader at runtime, so a fresh demo entity gets a balanced,
// zero-opening book like Entity 2.
export async function copyChartOfAccountsForEntity(db: ActusDb, entityId: string, entityTag: string): Promise<number> {
  const coa = await db.prepare(
    "SELECT id, cells FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts' ORDER BY position ASC"
  ).all() as { id: string; cells: string }[];
  const cols = await db.prepare("SELECT cols FROM seed_dbs WHERE key = 'accounting:chart-of-accounts'").get() as
    | { cols: string }
    | undefined;
  if (!cols) return 0;
  const labels = JSON.parse(cols.cols) as [string, string?][];
  const colIndex = (label: string) => labels.findIndex((c) => c[0] === label);
  const entityIdx = colIndex("Entity");
  const balanceIdx = colIndex("Balance");
  if (entityIdx < 0 || balanceIdx < 0) return 0;
  const firstTag = "Entity 1";
  const firstRows = coa.filter((r) => {
    const cells = JSON.parse(r.cells) as unknown[];
    return String(cells[entityIdx + 1]) === firstTag;
  });
  if (firstRows.length === 0) return 0;
  const insertRow = db.prepare(
    "INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)"
  );
  const insertMeta = db.prepare(
    "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const maxPos = await db.prepare(
    "SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'accounting:chart-of-accounts'"
  ).get() as { m: number };
  let pos = maxPos.m;
  let copied = 0;
  for (const r of firstRows) {
    const cells = JSON.parse(r.cells) as unknown[];
    const copy = cells.slice();
    const newId = r.id + "-" + entityId;
    copy[0] = newId;
    copy[balanceIdx + 1] = 0;
    copy[entityIdx + 1] = entityTag;
    pos += 1;
    await insertRow.run("accounting:chart-of-accounts", newId, JSON.stringify(copy), pos);
    await insertMeta.run("accounting:chart-of-accounts", newId, "2026-12-05", "Ron Burgundy", "2026-12-05", "Ron Burgundy");
    copied += 1;
  }
  return copied;
}

export async function copyChartOfAccounts(db: ActusDb, seed: SeedJson): Promise<void> {
  const entities = seed["users:entities"];
  const coa = seed["accounting:chart-of-accounts"];
  if (!entities || !coa || entities.rows.length < 2) return;
  for (let e = 1; e < entities.rows.length; e++) {
    const entityRow = entities.rows[e] as unknown[];
    await copyChartOfAccountsForEntity(db, String(entityRow[0]), String(entityRow[1]));
  }
}

// ---- DEMO ACCOUNTS (Stream 2) ----
// One vertical's demo dataset, as stored in seed-data/verticals/<slug>.json:
// the entity it ships as, the modules it turns off, CRM records, seeded
// rows (stored WITHOUT the Entity cell: the loader inserts the target
// entity tag at the Entity column), custom-column values, and process-map
// graphs. The same file feeds the seed-time load (its fixed entity) and
// the runtime loader (a fresh entity, ids remapped with a suffix), so a
// vertical ships once and loads anywhere.
export type VerticalDemo = {
  slug: string;
  name: string;
  listRows: string[];
  shipWeek: string;
  entity: {
    id: string;
    tag: string;
    legalName: string;
    taxId: string;
    currency: string;
    fiscalYearEnd: string;
    invoicePrefix: string;
    bankAccounts: string;
    status: string;
  };
  modulesOff: string[];
  presetUsers: string[];
  crm: Record<string, Record<string, unknown>[]>;
  seedRows: Record<string, unknown[][]>;
  customValues: Record<string, Record<string, Record<string, string>>>;
  maps: { id: string; title: string; current: { nodes: unknown[]; edges: unknown[]; steps: unknown[] } }[];
};

export function readVerticalDemo(slug: string): VerticalDemo {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error(`Unknown demo vertical "${slug}".`);
  const file = path.join(seedDataDir(), "verticals", slug + ".json");
  if (!fs.existsSync(file)) throw new Error(`Unknown demo vertical "${slug}".`);
  return JSON.parse(fs.readFileSync(file, "utf8")) as VerticalDemo;
}

export function listVerticalDemos(): { slug: string; name: string; listRows: string[]; shipWeek: string; modulesOff: string[]; entityTag: string }[] {
  const dir = path.join(seedDataDir(), "verticals");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => readVerticalDemo(f.slice(0, -".json".length)))
    .map((v) => ({
      slug: v.slug,
      name: v.name,
      listRows: v.listRows,
      shipWeek: v.shipWeek,
      modulesOff: v.modulesOff,
      entityTag: v.entity.tag,
    }));
}

// Insert one vertical's CRM records, seeded rows and custom values into
// the database for the target entity. The entity row itself, its chart of
// accounts copy and its entity-access rows are the caller's job (seed.json
// carries the shipped demo entities; the runtime loader creates a fresh
// one). idSuffix remaps every id in the file ("" at seed time, "-ent5" for
// a runtime load), including @co/@ct/@dl/@sb relation markers and custom
// values, so two loads of one vertical never collide. Rows for a database
// with an Entity column get the target tag inserted at that column;
// rows that already carry their Entity cell (users:sidebar-customization,
// where Entity is a data column) get the tag remapped instead.
// presetUsers limits which users get the sidebar-customization preset
// rows; pass the vertical's presetUsers at seed time, the requesting user
// at runtime. Demo accounting is deliberately empty: no journal entries,
// invoices or expenses, so the new entity's book is zero and balanced
// (its chart of accounts copy is zero-opening by construction).
export async function insertVerticalDemo(
  db: ActusDb,
  vertical: VerticalDemo,
  opts: { entityTag: string; entityId: string; idSuffix: string; presetUsers: string[] }
): Promise<{ crm: number; seedRows: number; customValues: number }> {
  const { entityTag, idSuffix } = opts;
  const owners = readJson<{ name: string }[]>("owners.json");
  const ownerName = (i: number) => owners[i]?.name ?? owners[0]?.name ?? "Ron Burgundy";

  // Every id in the file, longest first, so remapping never matches a
  // prefix of a longer id.
  const baseIds = new Set<string>();
  for (const recs of Object.values(vertical.crm)) for (const r of recs) baseIds.add(String(r.id));
  for (const rows of Object.values(vertical.seedRows)) for (const r of rows) baseIds.add(String(r[0]));
  for (const m of vertical.maps) baseIds.add(m.id);
  const sortedIds = [...baseIds].sort((a, b) => b.length - a.length);
  const remap = (value: unknown): unknown => {
    if (typeof value !== "string" || !idSuffix) return value;
    if (value === vertical.entity.tag) return entityTag;
    let out = value;
    for (const id of sortedIds) out = out.split(id).join(id + idSuffix);
    return out;
  };
  const remapId = (id: string) => (idSuffix ? id + idSuffix : id);

  const insertCrm = db.prepare("INSERT INTO crm_records (db, id, data, position) VALUES (?, ?, ?, ?)");
  const insertSeedRow = db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)");
  const insertCustomVal = db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?)"
  );
  const insertMeta = db.prepare(
    "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const dateProps: Record<string, string> = { deals: "next", contacts: "follow", companies: "review" };

  let crmCount = 0;
  for (const dbName of ["companies", "contacts", "deals"]) {
    const recs = vertical.crm[dbName] || [];
    const maxPos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM crm_records WHERE db = ?").get(dbName) as {
      m: number;
    };
    let pos = maxPos.m;
    for (const rec of recs) {
      const copy = { ...rec } as Record<string, unknown>;
      copy.id = remapId(String(rec.id));
      if (typeof copy.companyId === "string") copy.companyId = remapId(copy.companyId);
      if (typeof copy.contactId === "string") copy.contactId = remapId(copy.contactId);
      copy.entity = entityTag;
      pos += 1;
      await insertCrm.run(dbName, String(copy.id), JSON.stringify(copy), pos);
      const d =
        typeof copy[dateProps[dbName]] === "string" && copy[dateProps[dbName]]
          ? String(copy[dateProps[dbName]])
          : "2026-12-08";
      const by = ownerName(typeof copy.owner === "number" ? copy.owner : 0);
      await insertMeta.run("crm:" + dbName, String(copy.id), d, by, d, by);
      crmCount += 1;
    }
  }

  let seedCount = 0;
  for (const [dbKey, rows] of Object.entries(vertical.seedRows)) {
    // The sidebar preset applies per user: only the listed users get it.
    const useRows =
      dbKey === "users:sidebar-customization"
        ? rows.filter((r) => opts.presetUsers.includes(String(r[1])))
        : rows;
    if (useRows.length === 0) continue;
    const dbRow = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey) as { cols: string } | undefined;
    if (!dbRow) throw new Error(`Demo vertical "${vertical.slug}" names unknown database ${dbKey}.`);
    const cols = JSON.parse(dbRow.cols) as [string, string?][];
    const entityIdx = cols.findIndex((c) => c[0] === "Entity");
    const maxPos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey) as {
      m: number;
    };
    let pos = maxPos.m;
    for (const row of useRows) {
      const cells = (row as unknown[]).map((c) => remap(c));
      if (cells.length === cols.length + 1) {
        // Already carries its Entity cell: remap above handled the tag.
      } else if (cells.length === cols.length && entityIdx >= 0) {
        cells.splice(entityIdx + 1, 0, entityTag);
      } else if (cells.length === cols.length) {
        // No Entity column: use the row as-is.
      } else {
        throw new Error(
          `Demo row ${String(row[0])} in ${dbKey} has ${cells.length} cells for ${cols.length} columns.`
        );
      }
      const id = remapId(String(row[0]));
      cells[0] = id;
      pos += 1;
      await insertSeedRow.run(dbKey, id, JSON.stringify(cells), pos);
      let d = "2026-12-08";
      for (const cell of cells) {
        if (typeof cell === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cell)) { d = cell; break; }
      }
      await insertMeta.run(dbKey, id, d, "Ron Burgundy", d, "Ron Burgundy");
      seedCount += 1;
    }
  }

  let customCount = 0;
  for (const [dbKey, byCol] of Object.entries(vertical.customValues)) {
    for (const [colId, byRow] of Object.entries(byCol)) {
      for (const [rowId, value] of Object.entries(byRow)) {
        await insertCustomVal.run(dbKey, colId, remapId(rowId), JSON.stringify(remap(value)));
        customCount += 1;
      }
    }
  }
  return { crm: crmCount, seedRows: seedCount, customValues: customCount };
}

export async function seedDatabase(db: ActusDb): Promise<void> {
  const crm = readJson<CrmJson>("crm.json");
  const seed = readJson<SeedJson>("seed.json");

  // Native accounting (module 8): refuse to seed an unbalanced book.
  // A bad journal entry fails loudly here instead of shipping bad books.
  // This check is intentionally local, not imported from
  // src/lib/accounting.ts: the seed script runs seed.ts through Node's
  // type-stripping, whose ESM resolution cannot resolve the extensionless
  // imports the Next bundle uses, and a ".ts" extension breaks tsc
  // (TS5097). src/lib/accounting.ts and scripts/check-accounting.mjs
  // mirror this same rule; the check script is the tie-breaker.
  {
    const entries = (seed["accounting:journal-entries"]?.rows || []) as unknown[][];
    const lines = (seed["accounting:journal-lines"]?.rows || []) as unknown[][];
    const known = new Set(entries.map((e) => String(e[0])));
    const totals = new Map<string, [number, number]>();
    for (const l of lines) {
      if (!known.has(String(l[2]))) throw new Error(`Journal line ${l[0]} points at unknown entry ${l[2]}.`);
      const t = totals.get(String(l[2])) || [0, 0];
      t[0] += Number(l[4]) || 0;
      t[1] += Number(l[5]) || 0;
      totals.set(String(l[2]), t);
    }
    for (const e of entries) {
      const t = totals.get(String(e[0])) || [0, 0];
      if (Math.abs(t[0] - t[1]) > 0.005) {
        throw new Error(
          `Unbalanced journal entry ${e[1]} (${e[0]}): debits ${t[0]} != credits ${t[1]}. ` +
            `Seed refused: fix the lines in seed-data/seed.json before seeding.`
        );
      }
    }
  }

  const insertCrm = db.prepare("INSERT INTO crm_records (db, id, data, position) VALUES (?, ?, ?, ?)");
  const insertSeedDb = db.prepare("INSERT INTO seed_dbs (key, module, sub_key, cols) VALUES (?, ?, ?, ?)");
  const insertSeedRow = db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)");
  const insertView = db.prepare(
    "INSERT INTO views (db_key, view_id, name, type, group_by, date_by, position) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  const insertActive = db.prepare("INSERT INTO active_views (db_key, view_id) VALUES (?, ?)");

  const seedViews = async (dbKey: string, schema: ColDef[]) => {
    const views = defaultViews(schema);
    for (let i = 0; i < views.length; i++) {
      const v = views[i];
      await insertView.run(dbKey, v.id, v.name, v.type, v.groupBy ?? null, v.dateBy ?? null, i);
    }
    await insertActive.run(dbKey, "v-table");
  };

  await db.exec("BEGIN");
  try {
    // CRM databases: deals, contacts, companies.
    for (const dbName of ["deals", "contacts", "companies"]) {
      const entry = crm[dbName];
      for (let i = 0; i < entry.records.length; i++) {
        const rec = entry.records[i];
        await insertCrm.run(dbName, String((rec as { id: string }).id), JSON.stringify(rec), i);
      }
      const schema: ColDef[] = CRM_COLS[dbName].map((c) => ({ id: c.id, type: c.type }));
      await seedViews("crm:" + dbName, schema);
    }

    // Seeded sub-databases: 196 databases, 2458 seeded rows.
    for (const [key, entry] of Object.entries(seed)) {
      const colon = key.indexOf(":");
      const moduleId = key.slice(0, colon);
      const subKey = key.slice(colon + 1);
      await insertSeedDb.run(key, moduleId, subKey, JSON.stringify(entry.cols));
      for (let i = 0; i < entry.rows.length; i++) {
        const row = entry.rows[i];
        await insertSeedRow.run(key, String((row as unknown[])[0]), JSON.stringify(row), i);
      }
      const schema: ColDef[] = entry.cols.map((c, i) => ({
        id: "c" + i,
        type: i === 0 ? "title" : seedTypeOf(c[1]),
      }));
      await seedViews(key, schema);
    }

    // ---- MULTI-ENTITY (Part 3): per-entity chart of accounts. ----
    // Each entity beyond the first gets its own copy of the first entity's
    // chart of accounts, copied here in code from whatever the Entity 1
    // rows are at seed time. The account list is NEVER hardcoded here:
    // adding an account to Entity 1's chart automatically copies it to
    // every other entity on the next reseed. Copied rows start at a zero
    // balance (opening balances belong to Entity 1's books) and take the
    // new entity's tag. Entity order and tags come from users:entities.
    await copyChartOfAccounts(db, seed);

    // ---- DEMO ACCOUNTS (Stream 2): the proof verticals ship pre-loaded
    // in their fixed entity (agency and restaurants both in the Demo
    // entity, Entity 3), from seed-data/verticals/<slug>.json, so a fresh
    // reseed has working demos with nothing to click. The same files feed the runtime loader
    // (loadVerticalDemo), which remaps ids into a fresh entity. Process-map
    // graphs live in the process_maps table in the same database and are
    // seeded by scripts/seed.mjs, not here: this function only touches
    // the seed tables.
    {
      const dir = path.join(seedDataDir(), "verticals");
      if (fs.existsSync(dir)) {
        for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
          const vertical = readVerticalDemo(f.slice(0, -".json".length));
          await insertVerticalDemo(db, vertical, {
            entityTag: vertical.entity.tag,
            entityId: vertical.entity.id,
            idSuffix: "",
            presetUsers: vertical.presetUsers,
          });
        }
      }
    }

    // Seeded custom columns and their values (Tasks assignees and links,
    // Workflows owners, links and map wiring). Values are relation markers
    // like @dl:d2 or @sb:projects:jobs:j5, so both sides can find them.
    const custom = readJson<CustomColumnsJson>("custom-columns.json");
    const insertCustomCol = db.prepare(
      "INSERT INTO custom_cols (db_key, col_id, label, type, options, target, multi, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const insertCustomVal = db.prepare(
      "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?)"
    );
    for (const [dbKey, cols] of Object.entries(custom.columns)) {
      for (const c of cols) {
        await insertCustomCol.run(dbKey, c.id, c.label, c.type, c.options ? JSON.stringify(c.options) : null, c.target ?? null, c.multi ? 1 : null, c.position);
      }
    }
    for (const [dbKey, byCol] of Object.entries(custom.values)) {
      for (const [colId, byRow] of Object.entries(byCol)) {
        for (const [rowId, value] of Object.entries(byRow)) {
          await insertCustomVal.run(dbKey, colId, rowId, JSON.stringify(value));
        }
      }
    }

    // Record metadata for the automatic Created/Last-edited columns.
    const owners = readJson<{ name: string }[]>("owners.json");
    const ownerName = (i: number) => owners[i]?.name ?? owners[0]?.name ?? "Ron Burgundy";
    const insertMeta = db.prepare(
      "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
    );    const dateProps: Record<string, string> = { deals: "next", contacts: "follow", companies: "review" };
    for (const dbName of ["deals", "contacts", "companies"]) {
      for (const rec of crm[dbName].records) {
        const r = rec as Record<string, unknown>;
        const d = typeof r[dateProps[dbName]] === "string" && r[dateProps[dbName]] ? String(r[dateProps[dbName]]) : "2026-12-05";
        const by = ownerName(typeof r.owner === "number" ? r.owner : 0);
        await insertMeta.run("crm:" + dbName, String(r.id), d, by, d, by);
      }
    }
    for (const [key, entry] of Object.entries(seed)) {
      for (const row of entry.rows) {
        const cells = row as unknown[];
        let d = "2026-12-05";
        for (const cell of cells) {
          if (typeof cell === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cell)) { d = cell; break; }
        }
        await insertMeta.run(key, String(cells[0]), d, "Ron Burgundy", d, "Ron Burgundy");
      }
    }

    // Saved searches (dashboard charts + runnable reports) and dashboard
    // layouts, from seed-data/saved-searches.json. Charts and reports share
    // one definition shape; a dashboard is an ordered list of chart ids.
    // The reporting:reports rows (rp1..rp4) carry the same ids, so the
    // table and the runnable report are the same record.
    type SavedSearchesJson = {
      charts: { id: string; name: string; dbKey: string; filters: unknown[]; groupBy?: string | null; metric?: string | null; chartType?: string; sortBy?: string; sortDir?: string }[];
      reports: { id: string; name: string; dbKey: string; filters: unknown[]; groupBy?: string | null; metric?: string | null; sortBy?: string; sortDir?: string; schedule?: string }[];
      dashboards: { id: string; name: string; owner: string; chartIds: string[] }[];
    };
    const saved = readJson<SavedSearchesJson>("saved-searches.json");
    const insertSearch = db.prepare(
      "INSERT INTO saved_searches (id, kind, name, definition, schedule, last_run, position) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    const reportLastRun: Record<string, string> = { rp1: "2026-12-01", rp2: "2026-12-04", rp3: "2026-12-02", rp4: "2026-12-05" };
    for (let i = 0; i < saved.charts.length; i++) {
      const c = saved.charts[i];
      await insertSearch.run(c.id, "chart", c.name, JSON.stringify({ dbKey: c.dbKey, filters: c.filters, groupBy: c.groupBy ?? null, metric: c.metric ?? null, chartType: c.chartType ?? "bar" }), "None", null, i);
    }
    for (let i = 0; i < saved.reports.length; i++) {
      const r = saved.reports[i];
      await insertSearch.run(r.id, "report", r.name, JSON.stringify({ dbKey: r.dbKey, filters: r.filters, groupBy: r.groupBy ?? null, metric: r.metric ?? null, sortBy: r.sortBy ?? null, sortDir: r.sortDir ?? "asc" }), r.schedule ?? "None", reportLastRun[r.id] ?? null, saved.charts.length + i);
    }
    const insertLayout = db.prepare(
      "INSERT INTO dashboard_layouts (id, name, owner, chart_ids, position) VALUES (?, ?, ?, ?, ?)"
    );
    for (let i = 0; i < saved.dashboards.length; i++) {
      const d = saved.dashboards[i];
      await insertLayout.run(d.id, d.name, d.owner, JSON.stringify(d.chartIds), i);
    }

    // Per-view configuration (item 5): a database with two date columns
    // gets a second calendar view, one per date column. Jobs has Scheduled
    // and Ends, so it ships with both calendars side by side, proving two
    // views of the same type with different configuration coexist.
    await insertView.run("projects:jobs", "v-cal-end", "Calendar by end date", "calendar", null, "c4", 3);

    // ---- BANK FEEDS (feature f21) ----
    // A statement-import inbox, not a live Plaid feed: this local-first app
    // has no API keys and no cloud connection. The rows stay Inbox
    // (unposted) on purpose, so the shipped accounting anchors never move:
    // no journal entry is written for a feed transaction in v1. One
    // Accepted row (bf0, Lowe's to Materials) is the learning source: a
    // later Lowe's transaction (bf8) is suggested from it, not from a rule.
    // Suggestions below are the precomputed values the rule engine
    // (src/lib/bank-feed.ts) produces for these rows; the engine cannot be
    // imported here because the seed script runs this file through Node's
    // type-stripping, which cannot resolve extensionless imports.
    const insertRule = db.prepare(
      "INSERT INTO bank_feed_rules (id, keyword, account_id, position) VALUES (?, ?, ?, ?)"
    );
    const feedRules: [string, string, string, number][] = [
      ["bfr1", "office depot", "ac26", 0],
      ["bfr2", "staples", "ac26", 1],
      ["bfr3", "duke energy", "ac22", 2],
      ["bfr4", "tiger lily", "ac21", 3],
      ["bfr5", "bank fee", "ac31", 4],
    ];
    for (const r of feedRules) await insertRule.run(r[0], r[1], r[2], r[3]);
    const insertFeedTxn = db.prepare(
      "INSERT INTO bank_feed_txns (id, bank_account, date, payee, description, amount, status, suggested_account, suggested_confidence, suggested_rule_id, suggested_source, account_id, matched_entry, matched_kind, dismissed_match, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const feedTxns: [string, string, string, string, string, number, string, string | null, number | null, string | null, string | null, string | null][] = [
      // id, bank account, date, payee, description, amount, status, suggested account, confidence, rule id, source, accepted account
      ["bf0", "Business checking", "2026-11-15", "Lowe's", "Lowe's, pine boards", -210, "Accepted", null, null, null, null, "ac5"],
      ["bf1", "Business checking", "2026-12-08", "Office Depot", "Office Depot, printer paper", -86.4, "Inbox", "ac26", 0.9, "bfr1", "rule", null],
      ["bf2", "Business checking", "2026-12-09", "Duke Energy", "Duke Energy, December electric", -320, "Inbox", "ac22", 0.9, "bfr3", "rule", null],
      ["bf3", "Business checking", "2026-12-01", "Initech", "Payment from Initech, INV-2214", 2500, "Inbox", null, null, null, null, null],
      ["bf4", "Business checking", "2026-11-30", "Gringotts Bank", "Gringotts Bank fee, monthly service", -2100, "Inbox", "ac31", 0.9, "bfr5", "rule", null],
      ["bf5", "Business checking", "2026-12-03", "Staples", "Staples, job folders", -142, "Inbox", "ac26", 0.9, "bfr2", "rule", null],
      ["bf6", "Business checking", "2026-12-05", "Tiger Lily Properties", "December rent, Tiger Lily Drive", -1250, "Inbox", "ac21", 0.9, "bfr4", "rule", null],
      ["bf7", "Business checking", "2026-12-10", "Gringotts Bank", "Interest credited, savings sweep", 45.2, "Inbox", null, null, null, null, null],
      ["bf8", "Business checking", "2026-12-11", "Lowe's", "Lowe's, plywood sheets", -185, "Inbox", "ac5", 0.8, null, "learned", null],
    ];
    for (const t of feedTxns)
      await insertFeedTxn.run(t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], t[8], t[9], t[10], t[11], null, null, null, t[2]);

    // Social publishing columns: a fresh seed already ships the new
    // layout from seed.json, so this is a no-op here; it runs inside
    // the same transaction so a reseed of an older layout is migrated
    // in place instead of failing on the column count.
    // NOTE: social-schema.ts is being converted to async ActusDb by
    // another group in this same migration; the cast below keeps this
    // call compiling (and working) whether that conversion has landed
    // yet or not.
    await ensureSocialSchema(db as unknown as Parameters<typeof ensureSocialSchema>[0]);

    await db.prepare("INSERT INTO meta (key, value) VALUES ('seeded', '1')").run();
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
}
