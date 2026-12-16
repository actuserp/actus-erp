// Loads the full boot payload for the CRM app from the local database:
// the three CRM databases, all seeded sub-databases, user-added columns,
// labels, hidden columns, custom values, views, and the active view per
// database, plus the static module/page/icon config from seed-data.

import type { ActusDb } from "./db";
import fs from "node:fs";
import path from "node:path";
import { readSeedJson, seedDataDir } from "./seed";
import { callerOwnsPersonal, canViewColumn, listColumnAccess, type Caller, type ColumnAccessRule } from "./column-access";
import { listColumnOrders } from "./column-order";
import { computeCombinedReports } from "./entity-reports";
import type { CoaRow, EntityInfo, JournalLine } from "./entity-reports";
import { collectEntrySources, repairBooks, type RepairEntity } from "./journal-repair";
import type { CoaRow as AcctCoaRow, EntryRow as AcctEntryRow, LineRow as AcctLineRow } from "./accounting";
import { loadDashboards, loadSavedSearches } from "./saved-search";
import { listWorkspaceModes, listWorkspaceTabs } from "./workspace-tabs";
import { listPersonalActiveViews, listPersonalLayouts, personalUserKeys } from "./personal-layout";
import { crmRecordVisible, filterSeedRows, filterSeedRowsByLocation, locationGrantsByEntity, normalizeEntityTag } from "./company-access";
import { listLocationGrants } from "./accounting-reports";
import { migrateLegacyIntegrationSecrets, scrubSecretSeedRows, integrationSecretStatus } from "./integration-secrets";

function readJson<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(seedDataDir(), name), "utf8")) as T;
}

type CrmMeta = {
  label: string;
  icon: string;
  kind: string;
  title: string;
  sub: string;
  groupProp: string;
  groupLabel: string;
  groups: string[];
  dateProp: string;
  dateLabel: string;
  records: Record<string, unknown>[];
};

export async function loadState(db: ActusDb, caller?: Caller): Promise<Record<string, unknown>> {
  // Legacy plain secret cells move to the encrypted store before any
  // payload is built, and secret cells are scrubbed below regardless.
  await migrateLegacyIntegrationSecrets(db);
  const modules = readJson("modules.json");
  // Overlay read: a private install's subpages add the bpic/mbp rail sections.
  const subpages = readSeedJson<Record<string, { label: string; icon: string; desc: string; db?: string; key?: string }[]>>(
    "subpages.json"
  );
  // Databases the user created in the app (user_dbs) join the static page
  // list, so they appear in the sidebar, the module overview, and the
  // All databases registry. The `key` field pins the sub-page slug the
  // client derives from the label.
  try {
    const userDbs = (await db.prepare("SELECT module, sub_key, label, icon, description FROM user_dbs").all()) as {
      module: string;
      sub_key: string;
      label: string;
      icon: string;
      description: string;
    }[];
    for (const u of userDbs) {
      (subpages[u.module] = subpages[u.module] || []).push({
        label: u.label,
        icon: u.icon,
        desc: u.description,
        key: u.sub_key,
      });
    }
  } catch {
    // Databases created before the user_dbs table existed: none.
  }
  // Databases deleted in the app whose sidebar entry is static (seeded
  // databases): the delete route leaves a deleted-db:<key> marker in meta,
  // and the page is hidden here, so the sidebar never links to a deleted
  // database. User-created databases need no marker: their entry lives in
  // user_dbs, which the delete already removed. The slug rule mirrors the
  // client's slugify exactly.
  try {
    const deleted = (await db.prepare("SELECT key FROM meta WHERE key LIKE 'deleted-db:%'").all()) as { key: string }[];
    if (deleted.length) {
      const dead = new Set(deleted.map((d) => d.key.slice("deleted-db:".length)));
      const slugify = (label: string) =>
        label
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "");
      for (const mod of Object.keys(subpages)) {
        subpages[mod] = subpages[mod].filter((s) => {
          // CRM database entries carry a `db` instead of a label (their
          // label comes from the CRM metadata), and the core CRM databases
          // cannot be deleted, so there is never a marker for them.
          if (s.db) return true;
          const key = s.key || (typeof s.label === "string" ? slugify(s.label) : "");
          return !dead.has(mod + ":" + key);
        });
      }
    }
  } catch {
    // Databases created before the meta table existed: none deleted.
  }
  const icons = readJson("icons.json");
  // Overlay read: a private install's owners name the private admin first.
  const owners = readSeedJson("owners.json");
  const stages = readJson("stages.json");
  const stageColors = readJson("stage-colors.json");
  const crmRel = readJson("crm-rel.json");
  const crmMeta = readJson<Record<string, CrmMeta>>("crm.json");

  // CRM databases: metadata from the seed file, records from the
  // database. One batched read for all three (audit F37): boot used
  // to run one statement per database, so a 179-database install
  // paid roughly 180 round trips before first paint.
  const dbs: Record<string, unknown> = {};
  const crmRows = (await db
    .prepare("SELECT db, data FROM crm_records ORDER BY db ASC, position ASC")
    .all()) as { db: string; data: string }[];
  const crmByDb = new Map<string, Record<string, unknown>[]>();
  for (const r of crmRows) {
    const list = crmByDb.get(r.db) ?? [];
    list.push(JSON.parse(r.data) as Record<string, unknown>);
    crmByDb.set(r.db, list);
  }
  for (const dbName of ["deals", "contacts", "companies"]) {
    const meta = crmMeta[dbName];
    const { records: _seedRecords, ...rest } = meta;
    const records = crmByDb.get(dbName) ?? [];
    dbs[dbName] = { ...rest, records: caller?.entities ? records.filter((r) => crmRecordVisible(r, caller.entities)) : records };
  }

  // Seeded sub-databases: columns and rows from the database, rows in
  // one batched read grouped in memory. Website page and post bodies
  // stay out of the boot payload: the editor fetches the one page it
  // opens through /api/seed-rows, so an unopened body never ships.
  // The Body cell reads blank in lists until that fetch, the same
  // shape a page with no body yet already has.
  const BODY_DEFERRED_DBS = new Set(["website:pages", "website:posts", "website:page-versions"]);
  // Location restriction for list views: a user narrowed to named
  // locations inside a business never receives other locations'
  // invoice, expense, bill, journal, quote, order, project, or job
  // rows in the boot payload. Admin and Owner bypass; no grant rows
  // means no narrowing, so existing users keep working.
  const locationGrants = caller && caller.role !== "Admin" && caller.role !== "Owner"
    ? locationGrantsByEntity(caller.role, await listLocationGrants(db, [caller.name, caller.email || "", caller.userId || ""]))
    : null;
  const seed: Record<string, { cols: unknown; rows: unknown[] }> = {};
  const seedDbRows = (await db.prepare("SELECT key, cols FROM seed_dbs ORDER BY key ASC").all()) as {
    key: string;
    cols: string;
  }[];
  const allSeedRows = (await db
    .prepare("SELECT db_key, cells FROM seed_rows ORDER BY db_key ASC, position ASC")
    .all()) as { db_key: string; cells: string }[];
  const seedRowsByKey = new Map<string, unknown[][]>();
  for (const r of allSeedRows) {
    const list = seedRowsByKey.get(r.db_key) ?? [];
    list.push(JSON.parse(r.cells) as unknown[]);
    seedRowsByKey.set(r.db_key, list);
  }
  for (const sdb of seedDbRows) {
    const cols = JSON.parse(sdb.cols) as [string, string?][];
    const parsedRows = seedRowsByKey.get(sdb.key) ?? [];
    if (BODY_DEFERRED_DBS.has(sdb.key)) {
      const bodyIdx = cols.findIndex((c) => c[0] === "Body");
      if (bodyIdx >= 0) {
        for (const row of parsedRows) {
          if (bodyIdx + 1 < row.length) row[bodyIdx + 1] = "";
        }
      }
    }
    seed[sdb.key] = {
      cols,
      rows: scrubSecretSeedRows(
        sdb.key,
        filterSeedRowsByLocation(
          sdb.key,
          cols,
          caller?.entities ? filterSeedRows(sdb.key, cols, parsedRows, caller.entities, caller.name) : parsedRows,
          locationGrants
        )
      ),
    };
  }

  // Tables without an Entity column that still carry another
  // business's data: journal lines belong to their entry, audit rows
  // name their business in the change text, and the multi-company
  // list names companies. Filter all three for a restricted caller.
  if (caller?.entities || locationGrants) {
    const entries = seed["accounting:journal-entries"];
    const lines = seed["accounting:journal-lines"];
    if (entries && lines) {
      const visibleEntries = new Set((entries.rows as unknown[][]).map((r) => String(r[0])));
      const entryIdx = (lines.cols as [string, string?][]).findIndex((c) => c[0] === "Entry");
      lines.rows = (lines.rows as unknown[][]).filter((r) =>
        visibleEntries.has(String(r[entryIdx + 1] ?? "").replace(/^@sb:accounting:journal-entries:/, ""))
      );
    }
    const audit = seed["users:audit-trail"];
    if (audit && caller?.entities) {
      audit.rows = (audit.rows as unknown[][]).filter((r) => {
        const text = r.map((c) => String(c ?? "")).join(" ");
        const tags = text.match(/Entity \d+/g) || [];
        return tags.every((t) => caller.entities!.includes(t));
      });
    }
    const multi = seed["users:multi-company"];
    const entDb = seed["users:entities"];
    if (multi && entDb && caller?.entities) {
      const legalIdx = (entDb.cols as [string, string?][]).findIndex((c) => c[0] === "Legal name");
      const names = new Set((entDb.rows as unknown[][]).map((r) => String(r[legalIdx + 1] ?? "")));
      multi.rows = (multi.rows as unknown[][]).filter((r) => names.has(String(r[1] ?? "")));
    }
  }

  // User-added columns.
  const customCols: Record<string, { id: string; label: string; type: string; options?: string[]; target?: string; multi?: boolean }[]> = {};
  const customColRows = (await db
    .prepare("SELECT db_key, col_id, label, type, options, target, multi FROM custom_cols ORDER BY db_key ASC, position ASC")
    .all()) as { db_key: string; col_id: string; label: string; type: string; options: string | null; target: string | null; multi: number | null }[];
  for (const c of customColRows) {
    (customCols[c.db_key] = customCols[c.db_key] || []).push({
      id: c.col_id,
      label: c.label,
      type: c.type,
      options: c.options ? (JSON.parse(c.options) as string[]) : undefined,
      target: c.target ?? undefined,
      multi: c.multi ? true : undefined,
    });
  }

  // Renamed column labels.
  const labels: Record<string, Record<string, string>> = {};
  const labelRows = (await db.prepare("SELECT db_key, col_id, label FROM col_labels").all()) as {
    db_key: string;
    col_id: string;
    label: string;
  }[];
  for (const l of labelRows) {
    (labels[l.db_key] = labels[l.db_key] || {})[l.col_id] = l.label;
  }

  // Hidden columns.
  const hiddenCols: Record<string, string[]> = {};
  const hiddenRows = (await db.prepare("SELECT db_key, col_id FROM hidden_cols").all()) as {
    db_key: string;
    col_id: string;
  }[];
  for (const h of hiddenRows) {
    (hiddenCols[h.db_key] = hiddenCols[h.db_key] || []).push(h.col_id);
  }

  // Values for user-added columns on seeded rows.
  const customValues: Record<string, Record<string, Record<string, unknown>>> = {};
  const valueRows = (await db
    .prepare(
      "SELECT db_key, col_id, row_id, value FROM custom_values " +
        "WHERE NOT (col_id = 'puck' AND db_key IN ('website:pages', 'website:posts'))"
    )
    .all()) as {
    db_key: string;
    col_id: string;
    row_id: string;
    value: string | null;
  }[];
  for (const v of valueRows) {
    ((customValues[v.db_key] = customValues[v.db_key] || {})[v.col_id] =
      customValues[v.db_key][v.col_id] || {})[v.row_id] = v.value == null ? "" : JSON.parse(v.value);
  }

  // Record metadata for the automatic Created/Last-edited columns.
  const meta: Record<string, Record<string, { createdAt: string; createdBy: string; updatedAt: string; updatedBy: string }>> = {};
  try {
    const metaRows = (await db.prepare("SELECT db_key, row_id, created_at, created_by, updated_at, updated_by FROM record_meta").all()) as {
      db_key: string;
      row_id: string;
      created_at: string;
      created_by: string;
      updated_at: string;
      updated_by: string;
    }[];
    for (const m of metaRows) {
      ((meta[m.db_key] = meta[m.db_key] || {})[m.row_id] = {
        createdAt: m.created_at,
        createdBy: m.created_by,
        updatedAt: m.updated_at,
        updatedBy: m.updated_by,
      });
    }
  } catch {
    // Databases created before record_meta existed: backfilled on boot.
  }

  // Views and the active view per database.
  const views: Record<
    string,
    { id: string; name: string; type: string; groupBy?: string; dateBy?: string; endBy?: string; coverBy?: string; addressBy?: string; settings?: Record<string, unknown> }[]
  > = {};
  const viewRows = (await db
    .prepare(
      "SELECT db_key, view_id, name, type, group_by, date_by, end_by, cover_by, address_by, settings FROM views ORDER BY db_key ASC, position ASC"
    )
    .all()) as {
    db_key: string;
    view_id: string;
    name: string;
    type: string;
    group_by: string | null;
    date_by: string | null;
    end_by: string | null;
    cover_by: string | null;
    address_by: string | null;
    settings: string | null;
  }[];
  for (const v of viewRows) {
    const view: { id: string; name: string; type: string; groupBy?: string; dateBy?: string; endBy?: string; coverBy?: string; addressBy?: string; settings?: Record<string, unknown> } = {
      id: v.view_id,
      name: v.name,
      type: v.type,
    };
    if (v.group_by) view.groupBy = v.group_by;
    if (v.date_by) view.dateBy = v.date_by;
    if (v.end_by) view.endBy = v.end_by;
    if (v.cover_by) view.coverBy = v.cover_by;
    if (v.address_by) view.addressBy = v.address_by;
    if (v.settings) {
      try {
        const parsed = JSON.parse(v.settings) as Record<string, unknown>;
        if (parsed && typeof parsed === "object") view.settings = parsed;
      } catch {
        // A view saved with unparsable settings keeps its other fields.
      }
    }
    (views[v.db_key] = views[v.db_key] || []).push(view);
  }
  const activeViews: Record<string, string> = {};
  const activeRows = (await db.prepare("SELECT db_key, view_id FROM active_views").all()) as {
    db_key: string;
    view_id: string;
  }[];
  for (const a of activeRows) activeViews[a.db_key] = a.view_id;

  // ---- MULTI-ENTITY (Part 3): combined P&L and balance sheet. ----
  // Computed server-side from the chart of accounts + journal lines, so
  // the report page and any API consumer read the same numbers. Column
  // positions resolve from the labels, not hardcoded indexes. Missing
  // accounting data (an older database) yields an empty report, never a
  // failed boot payload.
  //
  // Dec 11, 2026 third follow-up: this used to read the RAW chart and
  // RAW lines, so an install whose journal entries were lost read $0
  // for every entity even when the native reports (which run the
  // journal repair) held the anchors: the orphan lines reference the
  // deleted Entity 1's chart ids, which map to an entity with no
  // report column, so every line was skipped. The combined report now
  // reads the REPAIRED books (repairBooks): the lines re-homed to the
  // home entity's chart, the home chart synthesized when its copy was
  // never created, and the original openings carried into it.
  let entityReports: ReturnType<typeof computeCombinedReports> | null = null;
  try {
    const coaDb = seed["accounting:chart-of-accounts"];
    const linesDb = seed["accounting:journal-lines"];
    const entDb = seed["users:entities"];
    if (coaDb && linesDb && entDb) {
      const coaIdx = (label: string) => (coaDb.cols as [string, string?][]).findIndex((c) => c[0] === label);
      const lineIdx = (label: string) => (linesDb.cols as [string, string?][]).findIndex((c) => c[0] === label);
      const entIdx = (label: string) => (entDb.cols as [string, string?][]).findIndex((c) => c[0] === label);
      const rawCoa = coaDb.rows as unknown[][];
      const rawLines = linesDb.rows as unknown[][];
      const rawEntries = (seed["accounting:journal-entries"]?.rows as unknown[][]) || [];
      const repairEntities: RepairEntity[] = (entDb.rows as unknown[][]).map((r) => ({
        id: String(r[0] || ""),
        tag: String(r[entIdx("Entity") + 1] ?? ""),
        status: String(r[entIdx("Status") + 1] ?? ""),
        legalName: String(r[entIdx("Legal name") + 1] ?? ""),
      }));
      const repaired = repairBooks(
        rawEntries as unknown as AcctEntryRow[],
        rawLines as unknown as AcctLineRow[],
        collectEntrySources({
          invoices: seed["accounting:invoices-and-payments"]?.rows as unknown[][],
          payments: seed["accounting:payments"]?.rows as unknown[][],
          expenses: seed["accounting:expenses-and-receipts"]?.rows as unknown[][],
          billPayments: seed["accounting:bill-payments"]?.rows as unknown[][],
          bankTransactions: seed["accounting:bank-transactions"]?.rows as unknown[][],
          payRuns: seed["hr:payroll"]?.rows as unknown[][],
        }),
        rawCoa as unknown as AcctCoaRow[],
        { entities: repairEntities }
      );
      const coa: CoaRow[] = (repaired.coa as unknown[][]).map((r) => ({
        id: String(r[0]),
        name: String(r[coaIdx("Account") + 1] ?? ""),
        code: String(r[coaIdx("Code") + 1] ?? ""),
        type: String(r[coaIdx("Type") + 1] ?? ""),
        balance: typeof r[coaIdx("Balance") + 1] === "number" ? (r[coaIdx("Balance") + 1] as number) : 0,
        entity: String(r[coaIdx("Entity") + 1] ?? ""),
      }));
      const entryDates = new Map<string, string>();
      for (const e of repaired.entries as unknown[][]) entryDates.set(String(e[0]), String(e[2] ?? ""));
      const lines: JournalLine[] = (repaired.lines as unknown[][]).map((r) => ({
        id: String(r[0]),
        entry: String(r[lineIdx("Entry") + 1] ?? ""),
        account: String(r[lineIdx("Account") + 1] ?? ""),
        debit: typeof r[lineIdx("Debit") + 1] === "number" ? (r[lineIdx("Debit") + 1] as number) : 0,
        credit: typeof r[lineIdx("Credit") + 1] === "number" ? (r[lineIdx("Credit") + 1] as number) : 0,
        date: entryDates.get(String(r[lineIdx("Entry") + 1] ?? "")) || "",
      }));
      const entities: EntityInfo[] = (entDb.rows as unknown[][]).map((r) => ({
        tag: String(r[entIdx("Entity") + 1] ?? ""),
        legalName: String(r[entIdx("Legal name") + 1] ?? ""),
        currency: String(r[entIdx("Base currency") + 1] ?? ""),
        fiscalYearEnd: String(r[entIdx("Fiscal year-end") + 1] ?? ""),
        invoicePrefix: String(r[entIdx("Invoice prefix") + 1] ?? ""),
      }));
      // As of today, matching the page label (year to date through
      // today): future-dated entries stay out of the combined figures.
      const now = new Date();
      const pad = (n: number) => (n < 10 ? "0" : "") + n;
      const asOf = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
      entityReports = computeCombinedReports(coa, lines, entities, asOf);
    }
  } catch {
    entityReports = null;
  }

  // Saved searches (dashboard charts + runnable reports) and dashboard
  // layouts, seeded from seed-data/saved-searches.json. The client renders
  // charts and runs reports from these definitions; the API routes persist
  // edits the user makes in the chart builder.
  const allSavedSearches = await loadSavedSearches(db);
  const allDashboards = await loadDashboards(db);
  const savedSearches = caller?.entities
    ? allSavedSearches.filter((x) => !x.entity || caller.entities!.includes(x.entity))
    : allSavedSearches;
  const dashboards = caller?.entities
    ? allDashboards.filter((x) => !x.entity || caller.entities!.includes(x.entity))
    : allDashboards;

  // Custom tabs and explicit workspace modes (Dec 13, 2026). A
  // database that predates migration 0014 reads as none of either,
  // and the client default rule puts Demo entities in the starter
  // workspace and every other entity in the full workspace.
  const allWorkspaceTabs = await listWorkspaceTabs(db);
  const allWorkspaceModes = await listWorkspaceModes(db);
  // Legacy personal rows may be owned by display name. That name
  // resolves only when exactly one profile carries it (C01); a
  // shared name fails closed instead of showing one person's tab
  // or layout to the other. The roster is already in the payload
  // seed, so this costs no extra query. Email and stable profile
  // id ownership are unaffected either way.
  const callerNameKey = String(caller?.name || "").trim().toLowerCase();
  const rosterRows = (seed["users:users"]?.rows as unknown[][] | undefined) ?? [];
  const rosterCols = (seed["users:users"]?.cols as [string, string?][] | undefined) ?? [];
  const rosterNameIdx = rosterCols.findIndex((c) => c[0] === "User" || c[0] === "Name");
  const nameUnique =
    !!callerNameKey &&
    rosterRows.filter(
      (r) => String(r[(rosterNameIdx >= 0 ? rosterNameIdx : 0) + 1] ?? "").trim().toLowerCase() === callerNameKey
    ).length === 1;
  const workspaceTabs = allWorkspaceTabs.filter((t) => {
    if (caller?.entities && !caller.entities.includes(t.entity)) return false;
    const w = (t.config as { widget?: { scope?: string; ownerEmail?: string } }).widget;
    if (w?.scope === "user") return callerOwnsPersonal(w.ownerEmail, caller ?? null, { nameUnique });
    return true;
  });
  const workspaceModes = caller?.entities
    ? Object.fromEntries(Object.entries(allWorkspaceModes).filter(([tag]) => caller.entities!.includes(tag)))
    : allWorkspaceModes;
  // C1: my layout travels with my boot payload only. Team
  // defaults (activeViews, workspaceTabs) stay shared; personal
  // view choices and pins are keyed by the caller. Reads merge
  // the canonical email key with legacy name/profile-id keys so
  // a layout saved before the caller carried email survives.
  const personalKeys = personalUserKeys(caller, { nameUnique });
  const personalActiveViews = personalKeys.length ? await listPersonalActiveViews(db, personalKeys) : {};
  const personalLayouts = personalKeys.length ? await listPersonalLayouts(db, personalKeys) : {};

  // Per-column access (Dec 11, 2026) and per-database column order, both
  // shipped to the client so it can hide columns and order them without
  // another round trip. An unidentified caller (no session, no actor)
  // and an Admin see everything: canViewColumn answers true for both,
  // so the strip below is a no-op for them and the payload is unchanged.
  const columnAccess: Record<string, Record<string, ColumnAccessRule>> = await listColumnAccess(db);
  const columnOrders = await listColumnOrders(db);
  if (caller && caller.role !== "Admin") {
    // Server-side read enforcement: values in columns this caller may
    // not see never leave the server. Column definitions stay (the
    // client needs the label to explain a hidden column), but the
    // values go: CRM record fields are deleted, seeded base cells are
    // blanked in place (removing a cell would shift every later
    // column), and custom-column values are deleted. The client also
    // hides these columns, so it never writes the stripped values back;
    // the records/batch route restores hidden values from the stored
    // record before saving, so a partial edit cannot delete them.
    for (const [dbKey, rules] of Object.entries(columnAccess)) {
      for (const [colId, rule] of Object.entries(rules)) {
        if (canViewColumn(rule, caller)) continue;
        // The title column is the record's name and stays visible in
        // lists, like Notion's title property (see colCanView in
        // crm-app.js); only its edit list applies.
        if (dbKey.startsWith("crm:") ? colId === "name" : colId === "c0") continue;
        if (dbKey.startsWith("crm:")) {
          const d = dbs[dbKey.slice(4)] as { records?: Record<string, unknown>[] } | undefined;
          if (d?.records) for (const rec of d.records) delete rec[colId];
        } else if (seed[dbKey]) {
          const m = /^c(\d+)$/.exec(colId);
          if (m) {
            const idx = Number(m[1]);
            for (const row of seed[dbKey].rows as unknown[][]) {
              if (idx + 1 < row.length) row[idx + 1] = "";
            }
          } else if (customValues[dbKey]) {
            delete customValues[dbKey][colId];
          }
        }
      }
    }
  }

  // Bank feed inbox (feature f21) and its categorization rules. Older
  // databases predate these tables, so a missing table yields an empty
  // inbox instead of a failed boot payload. The posted_entry column is
  // migration 0010 (Batch 4): an unmigrated database is read without it
  // and reports every row unposted, so the inbox never vanishes there.
  let bankFeed: { txns: unknown[]; rules: unknown[] } = { txns: [], rules: [] };
  const feedCols =
    "id, bank_account, date, payee, description, amount, status, suggested_account, suggested_confidence, suggested_rule_id, suggested_source, account_id, matched_entry, matched_kind, dismissed_match, posted_entry, entity";
  try {
    let txnRows: Record<string, unknown>[];
    try {
      txnRows = (await db
        .prepare(`SELECT ${feedCols} FROM bank_feed_txns ORDER BY date ASC, id ASC`)
        .all()) as Record<string, unknown>[];
    } catch {
      // Unmigrated database: no posted_entry column yet. Read without
      // it and report every row unposted.
      txnRows = (await db
        .prepare(
          "SELECT id, bank_account, date, payee, description, amount, status, suggested_account, suggested_confidence, suggested_rule_id, suggested_source, account_id, matched_entry, matched_kind, dismissed_match FROM bank_feed_txns ORDER BY date ASC, id ASC"
        )
        .all()) as Record<string, unknown>[];
    }
    const ruleRows = (await db
      .prepare("SELECT id, keyword, account_id, position FROM bank_feed_rules ORDER BY position ASC")
      .all()) as Record<string, unknown>[];
    bankFeed = {
      txns: txnRows.map((r) => ({
        id: r.id,
        bankAccount: r.bank_account,
        date: r.date,
        payee: r.payee,
        description: r.description,
        amount: r.amount,
        status: r.status,
        entity: r.entity ?? null,
        suggestedAccount: r.suggested_account ?? null,
        suggestedConfidence: r.suggested_confidence ?? null,
        suggestedRuleId: r.suggested_rule_id ?? null,
        suggestedSource: r.suggested_source ?? null,
        accountId: r.account_id ?? null,
        matchedEntry: r.matched_entry ?? null,
        matchedKind: r.matched_kind ?? null,
        dismissedMatch: r.dismissed_match ?? null,
        postedEntry: r.posted_entry ?? null,
      })),
      rules: ruleRows.map((r) => ({ id: r.id, keyword: r.keyword, accountId: r.account_id, position: r.position })),
    };
  } catch {
    bankFeed = { txns: [], rules: [] };
  }

  // SimpleFIN connection health (Phase 2b): whether a connection exists,
  // when it last synced, and the last error. The Access URL is never
  // included: it stays encrypted in the database.
  let simplefin: { connected: boolean; lastSyncAt: string | null; lastError: string | null; lastPullCount: number } = {
    connected: false,
    lastSyncAt: null,
    lastError: null,
    lastPullCount: 0,
  };
  try {
    const sf = (await db
      .prepare("SELECT last_sync_at, last_error, last_pull_count FROM simplefin_connections ORDER BY created_at DESC LIMIT 1")
      .get()) as { last_sync_at: string | null; last_error: string | null; last_pull_count: number } | undefined;
    if (sf) {
      simplefin = {
        connected: true,
        lastSyncAt: sf.last_sync_at,
        lastError: sf.last_error,
        lastPullCount: Number(sf.last_pull_count) || 0,
      };
    }
  } catch {
    simplefin = { connected: false, lastSyncAt: null, lastError: null, lastPullCount: 0 };
  }

  // Plaid connection health (Dec 10, 2026): whether keys are saved,
  // whether a bank is connected, the bank name, and the last sync.
  // No credential is ever included: keys and access tokens stay
  // encrypted in the database.
  let plaid: { configured: boolean; connected: boolean; entity: string | null; institution: string | null; lastSyncAt: string | null; lastError: string | null; lastPullCount: number; accounts: { id: string; name: string; mask: string | null; balanceCurrent: number | null; balanceAvailable: number | null; currency: string | null }[] } = {
    configured: false,
    connected: false,
    entity: null,
    institution: null,
    lastSyncAt: null,
    lastError: null,
    lastPullCount: 0,
    accounts: [],
  };
  try {
    // Plaid keys and the bank Item belong to one entity. The payload
    // names that entity so the panel only shows the connection in
    // its own entity instead of identical in every entity.
    const plSettings = (await db
      .prepare("SELECT id, entity FROM plaid_settings ORDER BY updated_at DESC LIMIT 1")
      .get()) as { id: string; entity: string } | undefined;
    if (plSettings) { plaid.configured = true; plaid.entity = plSettings.entity; }
    const plConn = (await db
      .prepare("SELECT entity, institution_name, last_sync_at, last_error, last_pull_count FROM plaid_connections ORDER BY created_at DESC LIMIT 1")
      .get()) as { entity: string; institution_name: string | null; last_sync_at: string | null; last_error: string | null; last_pull_count: number } | undefined;
    if (plConn) {
      plaid.connected = true;
      plaid.entity = plConn.entity;
      plaid.configured = true;
      plaid.institution = plConn.institution_name;
      plaid.lastSyncAt = plConn.last_sync_at;
      plaid.lastError = plConn.last_error;
      plaid.lastPullCount = Number(plConn.last_pull_count) || 0;
      const plAccts = (await db
        .prepare("SELECT plaid_account_id, name, mask, balance_current, balance_available, currency FROM plaid_accounts WHERE entity = ? ORDER BY name ASC")
        .all(plConn.entity)) as Record<string, unknown>[];
      plaid.accounts = plAccts.map((a) => ({
        id: String(a.plaid_account_id),
        name: String(a.name),
        mask: a.mask ? String(a.mask) : null,
        balanceCurrent: typeof a.balance_current === "number" ? a.balance_current : null,
        balanceAvailable: typeof a.balance_available === "number" ? a.balance_available : null,
        currency: a.currency ? String(a.currency) : null,
      }));
    }
  } catch {
    plaid = { configured: false, connected: false, entity: null, institution: null, lastSyncAt: null, lastError: null, lastPullCount: 0, accounts: [] };
  }

  if (caller?.entities || locationGrants) {
    if (caller?.entities) bankFeed = {
      txns: (bankFeed.txns as { entity?: string | null }[]).filter(
        (t) => !t.entity || caller.entities!.includes(normalizeEntityTag(t.entity))
      ),
      rules: bankFeed.rules,
    };
    if (plaid.entity && caller?.entities && !caller.entities.includes(plaid.entity)) {
      plaid = { configured: false, connected: false, entity: null, institution: null, lastSyncAt: null, lastError: null, lastPullCount: 0, accounts: [] };
    }
    // Custom values and record meta for rows the caller cannot see
    // must not ride along either.
    const visibleIds = new Map<string, Set<string>>();
    for (const [key, entry] of Object.entries(seed)) {
      visibleIds.set(key, new Set((entry.rows as unknown[][]).map((r) => String(r[0]))));
    }
    for (const key of Object.keys(customValues)) {
      const visible = visibleIds.get(key);
      if (!visible) continue;
      for (const colId of Object.keys(customValues[key])) {
        for (const rowId of Object.keys(customValues[key][colId])) {
          if (!visible.has(rowId)) delete customValues[key][colId][rowId];
        }
      }
    }
    for (const key of Object.keys(meta)) {
      const visible = visibleIds.get(key);
      if (!visible) continue;
      for (const rowId of Object.keys(meta[key])) {
        if (!visible.has(rowId)) delete meta[key][rowId];
      }
    }
  }

  const secretEntity = caller?.entities?.[0] ?? "Entity 1";
  const integrationSecrets = {
    stripeSecret: await integrationSecretStatus(db, { entity: secretEntity, provider: "stripe", name: "secret-key" }),
    stripeWebhook: await integrationSecretStatus(db, { entity: secretEntity, provider: "stripe", name: "webhook-secret" }),
    groq: await integrationSecretStatus(db, { entity: "Entity 1", provider: "groq", name: "api-key" }),
    wireRouting: await integrationSecretStatus(db, { entity: secretEntity, provider: "wire", name: "routing-number" }),
    wireAccount: await integrationSecretStatus(db, { entity: secretEntity, provider: "wire", name: "account-number" }),
  };
  return {
    integrationSecrets,
    owners,
    stages,
    stageColors,
    modules,
    subpages,
    icons,
    crmRel,
    dbs,
    seed,
    entityReports,
    meta,
    customCols,
    labels,
    customValues,
    hiddenCols,
    columnAccess,
    columnOrders,
    views,
    activeViews,
    personalActiveViews,
    personalLayouts,
    savedSearches,
    dashboards,
    workspaceTabs,
    workspaceModes,
    bankFeed,
    simplefin,
    plaid,
  };
}

// Process maps, loaded from the separate maps database (see
// getMapsDb): one record per saved map, keyed by id. Only the
// Current state graph leaves the server. Legacy alternate designs
// stay in their columns until the Doctor consolidation archives
// them, and never reach the client.
export async function loadMaps(
  db: ActusDb,
  entities?: string[] | null
): Promise<Record<string, unknown>> {
  let rows: {
    id: string;
    title: string;
    seed_key: string | null;
    current_json: string;
    updated_at: string;
    entity: string | null;
    revision?: number | null;
  }[];
  try {
    rows = (await db
      .prepare(
        "SELECT id, title, seed_key, current_json, updated_at, entity, revision FROM process_maps ORDER BY updated_at DESC"
      )
      .all()) as typeof rows;
  } catch {
    // A database that predates migration 0020 has no revision yet.
    rows = (await db
      .prepare(
        "SELECT id, title, seed_key, current_json, updated_at, entity FROM process_maps ORDER BY updated_at DESC"
      )
      .all()) as typeof rows;
  }
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    if (entities && !entities.includes(normalizeEntityTag(r.entity))) continue;
    out[r.id] = {
      id: r.id,
      title: r.title,
      seedKey: r.seed_key,
      current: JSON.parse(r.current_json) as unknown,
      updatedAt: r.updated_at,
      // ENTITY SCOPING (Stream 3): a map saved before the entity
      // column existed belongs to Entity 1 by default.
      entity: r.entity || "Entity 1",
      revision: typeof r.revision === "number" ? r.revision : 1,
    };
  }
  return out;
}
