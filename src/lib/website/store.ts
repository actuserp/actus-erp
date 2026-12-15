// Website builder (builder F): seed-row store access.
// All website content lives in the standard seed-row tables (seed_dbs /
// seed_rows / record_meta), so it shows up in the ERP database views
// exactly like any other database. This module maps positional cells to
// labelled columns and provides insert/update/delete helpers that keep
// record_meta in step.

import { getDb } from "@/lib/db";
import { insertMeta, touchMeta, deleteMeta } from "@/lib/crm-server";
import type { ActusDb } from "../db";


export interface SeedRow {
  id: string;
  cells: unknown[];
  cols: string[];
  /** Cell value by column label. */
  get: (label: string) => string;
}

export interface SeedTable {
  key: string;
  cols: string[];
  rows: SeedRow[];
}

function rowFromCells(cols: string[], cells: unknown[]): SeedRow {
  return {
    id: String(cells[0] ?? ""),
    cells,
    cols,
    // cells[0] is the row id; column i lives at cells[i + 1].
    get: (label: string) => {
      const i = cols.indexOf(label);
      return i < 0 ? "" : String(cells[i + 1] ?? "");
    },
  };
}

export async function listSeedRows(db: ActusDb, dbKey: string): Promise<SeedTable> {
  const def = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey) as
    | { cols: string }
    | undefined;
  if (!def) return { key: dbKey, cols: [], rows: [] };
  const cols = (JSON.parse(def.cols) as [string, string?][]).map((c) => c[0]);
  const rows = await db
    .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(dbKey) as { id: string; cells: string }[];
  return { key: dbKey, cols, rows: rows.map((r) => rowFromCells(cols, JSON.parse(r.cells) as unknown[])) };
}

/** Keyed single-row read (F38): one cols lookup plus one row by
 *  primary key, never a full table scan to find one record. */
export async function getSeedRow(db: ActusDb, dbKey: string, id: string): Promise<SeedRow | null> {
  const def = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey) as
    | { cols: string }
    | undefined;
  if (!def) return null;
  const cols = (JSON.parse(def.cols) as [string, string?][]).map((c) => c[0]);
  const row = await db
    .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get(dbKey, id) as { id: string; cells: string } | undefined;
  return row ? rowFromCells(cols, JSON.parse(row.cells) as unknown[]) : null;
}

/** Metadata list (F38): every row's cells except the named heavy
 *  columns (Body, Preview token), projected in SQL so page bodies
 *  never leave the database for a list, search, or sitemap read. */
export async function listSeedRowMetadata(
  db: ActusDb,
  dbKey: string,
  excludeLabels: string[] = ["Body", "Preview token", "Content", "Snapshot"]
): Promise<SeedTable> {
  const def = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey) as
    | { cols: string }
    | undefined;
  if (!def) return { key: dbKey, cols: [], rows: [] };
  const cols = (JSON.parse(def.cols) as [string, string?][]).map((c) => c[0]);
  const keep = cols.map((label, i) => (excludeLabels.includes(label) ? null : i + 1)).filter((i) => i !== null) as number[];
  const projection = [0, ...keep].map((i) => `cells::jsonb -> ${i}`).join(", ");
  const rows = await db
    .prepare(`SELECT id, jsonb_build_array(${projection})::text AS cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC`)
    .all(dbKey) as { id: string; cells: string }[];
  return {
    key: dbKey,
    cols,
    rows: rows.map((r) => {
      const picked = JSON.parse(r.cells) as unknown[];
      const cells: unknown[] = [r.id];
      cols.forEach((label, i) => {
        cells[i + 1] = excludeLabels.includes(label) ? "" : picked[keep.indexOf(i + 1) + 1] ?? "";
      });
      return rowFromCells(cols, cells);
    }),
  };
}

/** Patch only the named cells of one row (F04): every other cell,
 *  including Site and Entity ownership, keeps its stored value. */
export async function patchSeedCells(
  db: ActusDb,
  dbKey: string,
  id: string,
  patch: Record<string, unknown>,
  by = "Ron Burgundy"
): Promise<boolean> {
  const def = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey) as
    | { cols: string }
    | undefined;
  if (!def) return false;
  const cols = (JSON.parse(def.cols) as [string, string?][]).map((c) => c[0]);
  const row = await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?")
    .get(dbKey, id) as { cells: string } | undefined;
  if (!row) return false;
  const cells = JSON.parse(row.cells) as unknown[];
  for (const [label, value] of Object.entries(patch)) {
    const i = cols.indexOf(label);
    if (i >= 0) cells[i + 1] = value;
  }
  await updateSeedRow(db, dbKey, id, cells, by);
  return true;
}

export async function insertSeedRow(db: ActusDb, dbKey: string, cells: unknown[], by = "Ron Burgundy"): Promise<void> {
  const max = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey) as { m: number };
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    dbKey,
    String(cells[0]),
    JSON.stringify(cells),
    max.m + 1
  );
  await insertMeta(db, dbKey, String(cells[0]), new Date().toISOString().slice(0, 10), by);
}

export async function updateSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[], by = "Ron Burgundy"): Promise<void> {
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, id);
  await touchMeta(db, dbKey, id, by);
}

export async function deleteSeedRow(db: ActusDb, dbKey: string, id: string): Promise<void> {
  await db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run(dbKey, id);
  await deleteMeta(db, dbKey, id);
}

/** Set one labelled column on a row, keeping the other cells untouched. */
export async function setSeedCell(db: ActusDb, dbKey: string, id: string, label: string, value: unknown, by = "Ron Burgundy"): Promise<boolean> {
  return patchSeedCells(db, dbKey, id, { [label]: value }, by);
}

// ---- Draft preview tokens (feature 3) ----
// Tokens live in their own small table in data/actus.db (not a seed DB:
// a token is a credential-like secret, not content, and must not be wiped
// or exported with a reseed of content). Builder B owns the editor-side
// preview token; this table is the shared store both sides use, see
// src/lib/website/INTERFACES.md.

export async function ensureWebsiteTables(db: ActusDb): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS website_preview_tokens (
      token TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      item_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      site_id TEXT NOT NULL DEFAULT '',
      entity TEXT NOT NULL DEFAULT ''
    );
  `);
  await db.exec("ALTER TABLE website_preview_tokens ADD COLUMN IF NOT EXISTS site_id TEXT NOT NULL DEFAULT ''");
  await db.exec("ALTER TABLE website_preview_tokens ADD COLUMN IF NOT EXISTS entity TEXT NOT NULL DEFAULT ''");
}

export async function websiteDb(): Promise<ActusDb> {
  const db = getDb();
  await ensureWebsiteTables(db);
  return db;
}

// ---- from g ----
// Website builder: seed-row store helpers. Every website table is a
// seeded database (website:*) whose rows live in seed_rows; columns are
// positional (cells[0] is the row id). These helpers map rows to objects
// by column label so routes never hardcode indexes.

import { localToday, parseDbKey } from "@/lib/crm-server";
import type { PageRow, PostRow, SiteRow } from "./types";

export const DB = {
  sites: "website:sites",
  pages: "website:pages",
  posts: "website:posts",
  comments: "website:comments",
  analytics: "website:analytics-events",
  search: "website:search-queries",
  activity: "website:activity-log",
  bookings: "website:bookings",
  products: "website:store-products",
  seoSettings: "website:seo-settings",
  roles: "website:site-roles",
  portal: "website:portal-access",
} as const;

export type RowMap = Record<string, unknown>;

async function colsOf(dbKey: string): Promise<string[]> {
  const db = getDb();
  const row = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey) as { cols: string } | undefined;
  if (!row) return [];
  return (JSON.parse(row.cols) as [string, string?][]).map((c) => c[0]);
}

export async function listRows(dbKey: string): Promise<RowMap[]> {
  const db = getDb();
  const cols = await colsOf(dbKey);
  const rows = await db
    .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(dbKey) as { id: string; cells: string }[];
  return rows.map((r) => {
    const cells = JSON.parse(r.cells) as unknown[];
    const out: RowMap = { id: r.id };
    cols.forEach((label, i) => {
      out[label] = cells[i + 1] ?? "";
    });
    return out;
  });
}

export async function getRow(dbKey: string, id: string): Promise<RowMap | null> {
  const db = getDb();
  const cols = await colsOf(dbKey);
  const row = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, id) as
    | { id: string; cells: string }
    | undefined;
  if (!row) return null;
  const cells = JSON.parse(row.cells) as unknown[];
  const out: RowMap = { id: row.id };
  cols.forEach((label, i) => {
    out[label] = cells[i + 1] ?? "";
  });
  return out;
}

export async function insertRow(dbKey: string, values: Record<string, unknown>): Promise<string> {
  const db = getDb();
  const parsed = await parseDbKey(db, dbKey);
  if (!parsed || parsed.kind !== "seed") throw new Error("unknown seeded database: " + dbKey);
  const cols = await colsOf(dbKey);
  const id = "wg" + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
  const cells: unknown[] = [id, ...cols.map((label) => values[label] ?? "")];
  const pos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey) as {
    m: number;
  };
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    dbKey,
    id,
    JSON.stringify(cells),
    pos.m + 1
  );
  await insertMeta(db, dbKey, id, localToday(), "Ron Burgundy");
  return id;
}

export async function updateRow(dbKey: string, id: string, values: Record<string, unknown>): Promise<boolean> {
  const db = getDb();
  const cols = await colsOf(dbKey);
  const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(dbKey, id) as
    | { cells: string }
    | undefined;
  if (!row) return false;
  const cells = JSON.parse(row.cells) as unknown[];
  cols.forEach((label, i) => {
    if (label in values) cells[i + 1] = values[label];
  });
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, id);
  return true;
}

export async function deleteRow(dbKey: string, id: string): Promise<boolean> {
  const db = getDb();
  const res = await db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run(dbKey, id);
  return res.changes > 0;
}

// ---- Typed readers -------------------------------------------------------

export async function listSites(): Promise<SiteRow[]> {
  return (await listRows(DB.sites)).map((r) => ({
    id: String(r.id),
    name: String(r.Site ?? ""),
    entity: String(r.Entity ?? ""),
    domain: String(r.Domain ?? ""),
    status: String(r.Status ?? ""),
    stagingUrl: String(r["Staging URL"] ?? ""),
  }));
}

export async function listPages(): Promise<PageRow[]> {
  const db = getDb();
  const table = await listSeedRowMetadata(db, DB.pages);
  return table.rows.map((row) => {
    const r: RowMap = { id: row.id };
    for (const col of table.cols) r[col] = row.get(col);
    return ({
    id: String(r.id),
    title: String(r.Page ?? ""),
    slug: String(r.Slug ?? ""),
    site: String(r.Site ?? ""),
    status: String(r.Status ?? ""),
    type: String(r.Type ?? ""),
    updated: String(r.Updated ?? ""),
    publishAt: String(r["Publish at"] ?? ""),
    unpublishAt: String(r["Unpublish at"] ?? ""),
    entity: String(r.Entity ?? ""),
    });
  });
}

export async function listPosts(): Promise<PostRow[]> {
  const db = getDb();
  const table = await listSeedRowMetadata(db, DB.posts);
  return table.rows.map((row) => {
    const r: RowMap = { id: row.id };
    for (const col of table.cols) r[col] = row.get(col);
    return ({
    id: String(r.id),
    title: String(r.Post ?? ""),
    slug: String(r.Slug ?? ""),
    site: String(r.Site ?? ""),
    category: String(r.Category ?? ""),
    author: String(r.Author ?? ""),
    status: String(r.Status ?? ""),
    publishDate: String(r["Publish date"] ?? ""),
    publishAt: String(r["Publish at"] ?? ""),
    unpublishAt: String(r["Unpublish at"] ?? ""),
    entity: String(r.Entity ?? ""),
    });
  });
}

// ---- Puck data (custom_values, col id "puck") ----------------------------
// The editor (builder A) owns the Puck schema; this is the agreed storage:
// custom_values row (db_key = website:pages, col_id = "puck", row_id =
// page id, value = JSON string of the Puck data).

export async function getPuck(pageId: string): Promise<unknown | null> {
  const db = getDb();
  // The Body cell is the one source of truth the editor and public
  // site read. The custom_values copy is a legacy mirror from
  // template import, read only when Body is empty.
  const page = await getSeedRow(db, DB.pages, pageId);
  const body = page?.get("Body") ?? "";
  if (body) {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  }
  const row = await db
    .prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = 'puck' AND row_id = ?")
    .get(DB.pages, pageId) as { value: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

export async function setPuck(pageId: string, data: unknown): Promise<void> {
  const db = getDb();
  // Write Body first so the editor opens exactly what was imported,
  // then mirror to the legacy custom_values slot.
  await setSeedCell(db, DB.pages, pageId, "Body", JSON.stringify(data));
  await db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, 'puck', ?, ?) " +
      "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
  ).run(DB.pages, pageId, JSON.stringify(data));
}

// ---- SEO settings key/value store (website:seo-settings) -----------------

export async function getSetting(name: string): Promise<string> {
  const row = (await listRows(DB.seoSettings)).find((r) => String(r.Setting) === name);
  return row ? String(row.Value ?? "") : "";
}

export async function setSetting(name: string, value: string): Promise<void> {
  const row = (await listRows(DB.seoSettings)).find((r) => String(r.Setting) === name);
  if (row) await updateRow(DB.seoSettings, String(row.id), { Value: value });
  else await insertRow(DB.seoSettings, { Setting: name, Value: value });
}

// ---- Activity log (feature 71) and notifications (feature 72) ------------

export async function logActivity(action: string, actor: string, target: string): Promise<void> {
  try {
    await insertRow(DB.activity, { Action: action, Actor: actor, Target: target, When: localToday() });
  } catch {
    // Logging must never break the action it records.
  }
}

// Form-submission notifications reuse the existing notification feed
// (users:notification-feed): Notification, When, Status, Record.
export async function notifyFormSubmission(message: string, recordRef: string): Promise<void> {
  try {
    await insertRow("users:notification-feed", {
      Notification: message,
      When: localToday(),
      Status: "Unread",
      Record: recordRef,
    });
  } catch {
    // Same rule: never fail the submission because the feed write failed.
  }
}
