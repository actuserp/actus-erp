// First-run company onboarding wizard (Stream 4, Dec 8, 2026).
//
// When a customer downloads the zip and opens Actus for the first time,
// /erp redirects them to /onboarding, a nine-step wizard that turns the
// seeded My Business sample into their business: business info,
// vertical, clean start or demo data, team, modules, branding,
// integrations, first process map, finish on their process map.
//
// FIRST-RUN DETECTION (the tricky part). The marker (completed flag,
// deferred flag, step, draft) lives in the database, in the meta table
// under the company-onboarding key, so it survives redeploys on Vercel
// where each running copy gets a fresh disk. The older local marker
// file, data/onboarding.json, is still read once and migrated into the
// database, and writes still mirror to it best-effort on a local
// install:
//   - `npm run seed -- --force` truncates the app tables, meta included,
//     but never touches data/onboarding.json, so a local completed
//     install re-migrates its file marker and never sees the wizard
//     again. On a deployed copy with no file, a force reseed is a true
//     fresh start and the wizard shows again, by design.
//   - With no marker anywhere, a database holding only the seeded
//     Demo Company (Entity 1, nothing renamed, nothing added) is a
//     fresh public install, local or deployed: the wizard shows. That
//     shape check is what lets a stranger who migrated and seeded
//     before the first visit still get the wizard.
//   - Any other shape with no marker (extra entities, a renamed
//     company, a data/uploads directory from an earlier install) is an
//     install that predates the wizard: it is grandfathered as
//     completed and the marker is written silently.
// A mid-wizard user can defer ("Finish later"): the draft and step are
// saved in the same marker, /erp stops redirecting, and Settings >
// Company setup reopens the wizard at the saved step.
//
// HOW THE CUSTOMER'S BUSINESS BECOMES THE WORKING ENTITY. Entity 1 is
// renamed to their business (legal name + derived invoice prefix). A fresh
// entity is NOT created: Entity 1 carries the seeded chart of accounts
// and the balanced books, and renaming keeps the accounting anchors
// (trial balance $241,138.50, Dec P&L net $73,199) intact. Demo data, when
// chosen, goes into a FRESH entity via the Stream 2 loader
// (loadVerticalDemo), never into Entity 1.
//
// WHAT "START CLEAN" CLEARS (first-run only, before the profile is marked
// done; the API refuses it afterwards). Entity 1's operational sample
// rows: CRM records tagged Entity 1, seed rows in Entity-column databases
// tagged Entity 1, the Demo Company bank-feed inbox, the seeded Demo
// Company process-map graphs (pm1-pm8), and a curated list of untagged
// transactional databases (invoices, orders, tickets, website content and
// the like, which carry no Entity column to attribute them by). NEVER
// cleared: the chart of accounts, journal entries/lines, bank accounts
// (the books stay balanced), users/roles/access, research and reporting
// definitions, bpic:* (Entity 2's real business data), integration
// settings, or the verticals list. Pre-loaded demo entities, if any, are
// left as examples unless the user ticks "remove the demo companies",
// which deletes their rows, maps, chart copies and entity rows too.
// Finishing setup removes any demo entities still there, so only the
// customer's own data stays.
//
// LAYERS REUSED, NOT REBUILT. Module presets are users:sidebar-customization
// rows (module:<id> Off) for the local admin in Entity 1, the same layer
// Stream 2 uses for demo presets; the global Admin Modules tab and role
// permissions are untouched. Branding writes the marketing:white-labeling
// rows (Logo + Colors per surface). Stripe keys write
// integrations:stripe-settings, the Groq key writes
// meetings:transcription-settings (ts5). Team members become hr:employees
// + users:users + users:entity-access rows in Entity 1. Starter maps are
// real process_maps rows plus workflows:process-maps rows.
// Secrets are never returned by the API and never stored in the draft.

import type { ActusDb } from "./db";
import fs from "node:fs";
import path from "node:path";
import { assertDbMigrated, getDb } from "./db";
import { insertMeta, localToday } from "./crm-server";
import { ensureUsersEmailColumn, getEntityAccess } from "./auth";
import { extendMultiEntityAccess, listVerticalDemos, loadVerticalDemo, nextEntity } from "./demo-loader";
import { copyChartOfAccountsForEntity, seedDataDir } from "./seed";
import { describeSettings } from "./stripe";
import { integrationSecretStatus, migrateLegacyIntegrationSecrets, setIntegrationSecret } from "./integration-secrets";
import { ensureStarterWorkspace } from "./workspace-tabs";

export const ONBOARDING_USER = "Demo Admin"; // Seeded admin, same default as the demo loader.

// The admin who owns onboarding side effects (module presets, default
// entity, record meta). The constant above is only the fallback: a
// private install's admin is Brendan Steele, so resolve the real admin
// from users:users instead of assuming the constant. First row with
// Role Admin, else the first user row, else the constant. setDefaultEntity
// throws when no entity-access row matches the user, so the constant
// alone would break onboarding on a private install.
export async function getOnboardingUser(db: ActusDb): Promise<string> {
  try {
    const rows = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:users' ORDER BY position ASC")
      .all()) as { cells: string }[];
    const users = rows.map((r) => JSON.parse(r.cells) as unknown[]);
    // users:users row: [id, name, Role, Last active, Status, Cost rate, Email].
    const admin = users.find((u) => String(u[2] ?? "") === "Admin");
    if (admin) return String(admin[1]);
    if (users.length > 0) return String(users[0][1]);
  } catch {
    // users:users unreadable (older database): fall through to the constant.
  }
  return ONBOARDING_USER;
}
export const WORKING_ENTITY = "Entity 1";

/**
 * The working entity for the onboarding recap (Batch 5). WORKING_ENTITY
 * ("Entity 1") is the first-run entity, but it can be deleted later
 * (the live install did): the recap then claimed the working entity
 * was a deleted one. Resolve to the entity that actually exists:
 * Entity 1 when it is there, else the onboarding user's default entity
 * when that tag still exists, else the first of their allowed entities
 * that exists, else the first entity in the switcher. POST actions stay
 * on WORKING_ENTITY (first-run contract); only the recap reads this.
 */
export async function resolveWorkingEntity(db: ActusDb, user: string): Promise<string> {
  const entities = await listEntities(db);
  const tags = entities.map((e) => e.tag);
  if (tags.includes(WORKING_ENTITY)) return WORKING_ENTITY;
  const access = await getEntityAccess(db, user);
  if (access.defaultEntity && tags.includes(access.defaultEntity)) return access.defaultEntity;
  for (const tag of access.entities) {
    if (tags.includes(tag)) return tag;
  }
  return tags[0] || WORKING_ENTITY;
}

export type OnboardingDraft = {
  businessName: string;
  businessApplied: boolean;
  verticalId: string;
  verticalName: string;
  demoSlug: string | null;
  presetApplied: boolean;
  location: string;
  logo: string;
  primaryColor: string;
  accentColor: string;
  startChoice: "" | "clean" | "demo";
  removeDemos: boolean;
  startApplied: boolean;
  demoEntityTag: string;
  demoEntityId: string;
  mapId: string;
  mapTitle: string;
  teamAdded: string[];
  modulesOff: string[];
  stripeSaved: boolean;
  groqSaved: boolean;
  // Typed but not yet applied, saved on Skip, Back, and Finish later
  // so resuming setup shows the fields as they were left.
  mapPick: string;
  pendingTeamName: string;
  pendingTeamEmail: string;
  pendingTeamRole: string;
  pendingTeamTitle: string;
};

export type OnboardingState = {
  completed: boolean;
  grandfathered: boolean;
  deferred: boolean;
  completedAt: string | null;
  step: number;
  draft: OnboardingDraft;
};

export function defaultDraft(): OnboardingDraft {
  return {
    businessName: "",
    businessApplied: false,
    verticalId: "",
    verticalName: "",
    demoSlug: null,
    presetApplied: false,
    location: "",
    logo: "",
    primaryColor: "#2e6b4f",
    accentColor: "#2e6b4f",
    startChoice: "",
    removeDemos: true,
    startApplied: false,
    demoEntityTag: "",
    demoEntityId: "",
    mapId: "",
    mapTitle: "",
    teamAdded: [],
    modulesOff: [],
    stripeSaved: false,
    groqSaved: false,
    mapPick: "",
    pendingTeamName: "",
    pendingTeamEmail: "",
    pendingTeamRole: "",
    pendingTeamTitle: "",
  };
}

export function onboardingFilePath(): string {
  return path.join(process.cwd(), "data", "onboarding.json");
}

// The database home of the marker: one meta row holding the state JSON.
// The draft never carries secrets (see the header), so the row is safe
// to keep beside the seeded flag.
export const ONBOARDING_META_KEY = "company-onboarding";

export function parseOnboardingState(raw: unknown): OnboardingState | null {
  let parsed: Partial<OnboardingState> | null = null;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw) as Partial<OnboardingState>;
    } catch {
      return null;
    }
  } else if (raw && typeof raw === "object") {
    parsed = raw as Partial<OnboardingState>;
  }
  if (!parsed || typeof parsed !== "object") return null;
  return {
    completed: parsed.completed === true,
    grandfathered: parsed.grandfathered === true,
    deferred: parsed.deferred === true,
    completedAt: typeof parsed.completedAt === "string" ? parsed.completedAt : null,
    step: typeof parsed.step === "number" && parsed.step >= 1 && parsed.step <= 9 ? parsed.step : 1,
    draft: { ...defaultDraft(), ...(parsed.draft || {}) },
  };
}

export function readOnboardingFile(): OnboardingState | null {
  try {
    return parseOnboardingState(fs.readFileSync(onboardingFilePath(), "utf8"));
  } catch {
    return null;
  }
}

// Best-effort mirror for local installs. A deployed copy may have a
// read-only disk, so a failed file write never fails the request: the
// database row is the marker that counts.
export function writeOnboardingFile(state: OnboardingState): void {
  try {
    const file = onboardingFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", "utf8");
  } catch {
    // Read-only or ephemeral disk (Vercel): the database marker stands.
  }
}

export async function readOnboardingDb(db: ActusDb): Promise<OnboardingState | null> {
  const row = (await db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .get(ONBOARDING_META_KEY)) as { value: string } | undefined;
  return row ? parseOnboardingState(row.value) : null;
}

export async function writeOnboardingDb(db: ActusDb, state: OnboardingState): Promise<void> {
  await db
    .prepare(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
    )
    .run(ONBOARDING_META_KEY, JSON.stringify(state));
}

// Save the marker to the database (the durable home) and mirror it to
// the local file. When the database is unreachable the file mirror is
// the only write, matching the pre-database behavior on a local install
// whose database is down.
export async function writeOnboardingState(state: OnboardingState): Promise<void> {
  writeOnboardingFile(state);
  try {
    await writeOnboardingDb(getDb(), state);
  } catch {
    // Database not migrated or unreachable: the file mirror stands, and
    // the next successful read migrates it into the database.
  }
}

function freshState(): OnboardingState {
  return { completed: false, grandfathered: false, deferred: false, completedAt: null, step: 1, draft: defaultDraft() };
}

// The fresh public install shape: exactly the seeded Demo Company and
// nothing else. Entity rows are seed_rows cells for users:entities:
// [id, tag, legal name, ...]. An empty list means migrated and not yet
// seeded, which is also a fresh install. Anything else (a second
// entity, a renamed company) is an install with history.
export function isFreshPublicInstall(entityCells: unknown[][]): boolean {
  if (entityCells.length === 0) return true;
  if (entityCells.length !== 1) return false;
  const row = entityCells[0];
  return String(row[1] ?? "") === WORKING_ENTITY && String(row[2] ?? "") === "Demo Company";
}

// The single first-run check. The database marker wins, then the local
// file marker (migrated into the database on read). With no marker, the
// install shape decides: fresh public shape shows the wizard, any
// other shape is grandfathered as completed. Seeding itself is not
// done here: the database must be migrated and seeded first (npm run
// db:migrate && npm run seed), and getDb() fails loudly until it is.
export async function getOnboardingStatus(): Promise<OnboardingState & { firstRun: boolean }> {
  let db: ActusDb | null = null;
  try {
    await assertDbMigrated();
    db = getDb();
  } catch {
    db = null;
  }
  if (db) {
    try {
      const fromDb = await readOnboardingDb(db);
      if (fromDb) return { ...fromDb, firstRun: !fromDb.completed };
    } catch {
      // meta unreadable: fall through to the file and shape checks.
    }
  }
  const fromFile = readOnboardingFile();
  if (fromFile) {
    if (db) {
      try {
        await writeOnboardingDb(db, fromFile);
      } catch {
        // Migration of the marker is best-effort; the file still reads.
      }
    }
    return { ...fromFile, firstRun: !fromFile.completed };
  }
  let fresh = !db;
  if (db) {
    try {
      const rows = (await db
        .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities' ORDER BY position ASC")
        .all()) as { cells: string }[];
      fresh = isFreshPublicInstall(rows.map((r) => JSON.parse(r.cells) as unknown[]));
    } catch {
      fresh = false;
    }
  }
  if (fs.existsSync(path.join(process.cwd(), "data", "uploads"))) fresh = false;
  const state: OnboardingState = fresh
    ? freshState()
    : { ...freshState(), completed: true, grandfathered: true, completedAt: localToday(), step: 9 };
  // With the database unreachable the shape check never ran, so the
  // fresh guess is returned without persisting it. A marker written
  // during a database outage would stick after the database returns
  // and could show the wizard on an install with history.
  if (db) await writeOnboardingState(state);
  return { ...state, firstRun: fresh };
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export type OnboardingVertical = {
  id: string;
  name: string;
  group: string;
  demoStatus: string;
  shipWeek: string;
  demoSlug: string | null;
  modulesOff: string[];
};

// The 100-category verticals list (databases:verticals) joined to the
// loadable demo files: a list row names a demo when its name appears in
// that demo file's listRows (agency covers the four agency rows,
// restaurants covers Full-service restaurants).
export async function listOnboardingVerticals(db: ActusDb): Promise<OnboardingVertical[]> {
  const demoByName = new Map<string, { slug: string; modulesOff: string[] }>();
  for (const demo of listVerticalDemos()) {
    for (const name of demo.listRows) demoByName.set(name, { slug: demo.slug, modulesOff: demo.modulesOff });
  }
  const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'databases:verticals' ORDER BY position ASC").all() as {
    cells: string;
  }[];
  return rows.map((r) => {
    const cells = JSON.parse(r.cells) as unknown[];
    const name = String(cells[1] || "");
    const demo = demoByName.get(name);
    return {
      id: String(cells[0] || ""),
      name,
      group: String(cells[2] || ""),
      demoStatus: String(cells[3] || ""),
      shipWeek: String(cells[4] || ""),
      demoSlug: demo ? demo.slug : null,
      modulesOff: demo ? demo.modulesOff : [],
    };
  });
}

export async function verticalDemoSlug(db: ActusDb, verticalId: string): Promise<string | null> {
  const found = (await listOnboardingVerticals(db)).find((v) => v.id === verticalId);
  return found ? found.demoSlug : null;
}

// The module ids a vertical's demo preset switches off ([] for a
// list-only vertical with no demo). Shared by apply-business (the
// vertical is chosen in step 1) and apply-vertical, so skipping step 2
// can never lose the preset.
export async function verticalPresetModules(db: ActusDb, verticalId: string): Promise<string[]> {
  const vertical = (await listOnboardingVerticals(db)).find((v) => v.id === verticalId);
  if (!vertical || !vertical.demoSlug) return [];
  const demo = listVerticalDemos().find((d) => d.slug === vertical.demoSlug);
  return demo ? demo.modulesOff : [];
}

// Make an entity the user's Default Entity (users:entity-access, Default
// Entity column) and make sure it is in their Allowed list, so the entity
// switcher offers it. This is the only persisted entity preference the
// app reads: the active entity itself lives only in the /erp page's
// memory and always boots as Entity 1, so setting the default does NOT
// by itself switch an open /erp session; the user still picks the entity
// in the switcher, or a future crm-app.js change reads the
// "actus-active-entity" localStorage key the wizard also writes.
export async function setDefaultEntity(db: ActusDb, user: string, entityTag: string): Promise<{ tag: string; legalName: string }> {
  const ent = (await listEntities(db)).find((e) => e.tag === entityTag);
  if (!ent) throw new Error(`No entity "${entityTag}".`);
  const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'users:entity-access'").all() as {
    id: string;
    cells: string;
  }[];
  const row = rows.find((r) => String((JSON.parse(r.cells) as unknown[])[1] || "") === user);
  if (!row) throw new Error(`No entity-access row for "${user}"; cannot set a default entity.`);
  const cells = JSON.parse(row.cells) as unknown[];
  const allowed = String(cells[2] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!allowed.includes(entityTag)) allowed.push(entityTag);
  cells[2] = allowed.join(", ");
  cells[3] = entityTag;
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'users:entity-access' AND id = ?").run(JSON.stringify(cells), row.id);
  return { tag: entityTag, legalName: ent.legalName };
}

export async function listEntities(db: ActusDb): Promise<{ tag: string; legalName: string; status: string }[]> {
  const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities' ORDER BY position ASC").all() as {
    cells: string;
  }[];
  return rows.map((r) => {
    const cells = JSON.parse(r.cells) as unknown[];
    return { tag: String(cells[1] || ""), legalName: String(cells[2] || ""), status: String(cells[8] || "") };
  });
}

export async function listRoles(db: ActusDb): Promise<string[]> {
  const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:roles-and-permissions' ORDER BY position ASC").all() as {
    cells: string;
  }[];
  return rows.map((r) => String((JSON.parse(r.cells) as unknown[])[1] || "")).filter(Boolean);
}

export type OnboardingModule = { id: string; label: string; desc: string };

export function listOnboardingModules(): OnboardingModule[] {
  try {
    const modules = JSON.parse(
      fs.readFileSync(path.join(seedDataDir(), "modules.json"), "utf8")
    ) as { id: string; label: string; desc: string }[];
    return modules.map((m) => ({ id: m.id, label: m.label, desc: m.desc }));
  } catch {
    return [];
  }
}

// Module ids switched off for the local admin in the working entity
// (users:sidebar-customization rows, module:<id> Off).
export async function modulesOffForEntity(db: ActusDb, user: string, entityTag: string): Promise<string[]> {
  const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:sidebar-customization'").all() as {
    cells: string;
  }[];
  const off: string[] = [];
  for (const r of rows) {
    const cells = JSON.parse(r.cells) as unknown[];
    if (String(cells[1]) === user && String(cells[2]) === entityTag && String(cells[4]) === "Off") {
      const tab = String(cells[3] || "");
      if (tab.startsWith("module:")) off.push(tab.slice("module:".length));
    }
  }
  return off;
}

// Replace the module:<id> Off rows for one user in one entity with exactly
// the given off list. Idempotent; the global Admin Modules tab is untouched.
async function applyModulesOffScoped(db: ActusDb, user: string, entityTag: string, modulesOff: string[]): Promise<void> {
  const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'users:sidebar-customization'").all() as {
    id: string;
    cells: string;
  }[];
  const del = db.prepare("DELETE FROM seed_rows WHERE db_key = 'users:sidebar-customization' AND id = ?");
  const delMeta = db.prepare("DELETE FROM record_meta WHERE db_key = 'users:sidebar-customization' AND row_id = ?");
  for (const r of rows) {
    const cells = JSON.parse(r.cells) as unknown[];
    if (String(cells[1]) === user && String(cells[2]) === entityTag && String(cells[3] || "").startsWith("module:")) {
      await del.run(r.id);
      await delMeta.run(r.id);
    }
  }
  const maxPos = await db.prepare(
    "SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'users:sidebar-customization'"
  ).get() as { m: number };
  let pos = maxPos.m;
  const insert = db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)");
  for (const mod of modulesOff) {
    const tabKey = "module:" + mod;
    const id = "sc-" + slugify(user) + "-" + slugify(entityTag) + "-" + slugify(tabKey);
    pos += 1;
    await insert.run("users:sidebar-customization", id, JSON.stringify([id, user, entityTag, tabKey, "Off"]), pos);
    await insertMeta(db, "users:sidebar-customization", id, localToday(), user);
  }
}

export async function setModulesOff(db: ActusDb, user: string, entityTag: string, modulesOff: string[]): Promise<void> {
  await db.exec("BEGIN");
  try {
    await applyModulesOffScoped(db, user, entityTag, modulesOff);
    await db.exec("COMMIT");
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
}

// Rename Entity 1 to the customer's business. The invoice prefix derives
// from the name (first letters of the first two words, uppercased, + "-").
// The entity row, its books and its access stay exactly as seeded, except
// the status becomes Active: Entity 1 ships as the Demo Company, and a
// renamed business must never read as a demo again. Before this fix the
// status stayed Demo, so the demo removal below would have deleted the
// customer's own business entity.
export async function renameWorkingEntity(db: ActusDb, legalName: string): Promise<{ tag: string; legalName: string; invoicePrefix: string }> {
  const words = legalName.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
  const prefix = (words.slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "CO") + "-";
  const row = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'users:entities' AND id = 'ent1'").get() as
    | { id: string; cells: string }
    | undefined;
  if (!row) throw new Error("Entity 1 is missing; cannot rename the working entity.");
  const cells = JSON.parse(row.cells) as unknown[];
  cells[2] = legalName;
  cells[6] = prefix;
  cells[8] = "Active";
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'users:entities' AND id = 'ent1'").run(JSON.stringify(cells));
  // Starter workspace (Dec 13, 2026): a business set up through
  // onboarding starts with the standard tabs and adds more as it
  // goes. The insert never overwrites an existing choice, so
  // walking through setup again keeps a full workspace full.
  await ensureStarterWorkspace(db, WORKING_ENTITY);
  return { tag: WORKING_ENTITY, legalName, invoicePrefix: prefix };
}

// ---- Start clean / demo data -------------------------------------------
//
// Entity-column databases whose rows are NEVER cleared for Entity 1:
// the books (chart of accounts, journal entries, bank accounts) and the
// entity row itself. Everything else with an Entity column loses its
// Entity 1 rows.
const CLEAR_PRESERVE_ENTITY_DBS = new Set([
  "accounting:chart-of-accounts",
  "accounting:journal-entries",
  "accounting:bank-accounts",
  "users:entities",
]);

// Untagged transactional databases whose seeded rows are all Burgundy
// sample data: with no Entity column there is nothing to attribute them
// by, so a clean start clears them whole. Deliberately NOT in this list:
// bpic:* (Entity 2's real business), research:* and reporting definitions,
// users/roles/access, integration settings, white-labeling, verticals,
// accounting cash-flow/budgets/tax/multi-currency, website SEO settings
// and MCP tokens, HR onboarding templates and leave types.
const CLEAR_ALL_DBS = [
  "accounting:invoices-and-payments",
  "accounting:invoice-lines",
  "accounting:payments",
  "accounting:vendor-bills",
  "accounting:vendor-bill-lines",
  "accounting:bill-payments",
  "accounting:bank-transactions",
  "sales:sales-orders",
  "sales:order-lines",
  "sales:quote-lines",
  "sales:e-commerce-orders",
  "sales:point-of-sale",
  "sales:e-signatures-and-contracts",
  "crm:support-tickets",
  "crm:messages",
  "crm:customer-chat",
  "crm:client-portal",
  "crm:lead-capture-forms",
  "crm:loyalty-and-rewards",
  "crm:pipeline-analytics",
  "crm:referrals-and-reviews",
  "crm:service-contracts-and-slas",
  "crm:surveys-and-feedback",
  "crm:warranty-and-returns",
  "projects:time-tracking",
  "projects:scheduling-and-dispatch",
  "projects:field-service",
  "projects:mobile-field-app",
  "projects:maintenance-scheduling",
  "projects:bugs",
  "projects:research-notes",
  "purchasing:assets-and-equipment",
  "purchasing:bill-of-materials",
  "purchasing:fleet",
  "purchasing:locations",
  "purchasing:manufacturing-and-production",
  "purchasing:quality-control",
  "purchasing:warehouses",
  "purchasing:vendor-portal",
  "hr:hiring-and-applicants",
  "hr:job-postings",
  "hr:pay-stubs",
  "hr:payroll",
  "hr:leave-balances",
  "hr:time-off-and-leave",
  "hr:performance-reviews",
  "hr:expense-lines",
  "hr:expense-reports",
  "meetings:meetings",
  "workflows:automations",
  "workflows:approval-workflows",
  "workflows:ai-document-drafting",
  "databases:document-management",
  "databases:file-storage-and-media",
  "databases:custom-fields-and-forms",
  "databases:data-import-and-export",
  "databases:backup-and-retention",
  "databases:global-search",
  "databases:offline-mode",
  "databases:voice-notes",
  "marketing:events",
  "marketing:marketing-analytics",
  "marketing:ai-content-generation",
  "marketing:appointment-booking",
  "marketing:community-forum",
  "marketing:seo-tools",
  "marketing:website-pages",
  "website:activity-log",
  "website:analytics-events",
  "website:case-studies",
  "website:comments",
  "website:faqs",
  "website:field-groups",
  "website:form-submissions",
  "website:forms",
  "website:locations",
  "website:media",
  "website:menus",
  "website:offers",
  "website:page-versions",
  "website:pages",
  "website:portal-access",
  "website:portfolio",
  "website:post-seo",
  "website:post-types",
  "website:posts",
  "website:redirects",
  "website:search-queries",
  "website:seo",
  "website:store-products",
  "website:tags",
  "website:templates",
  "website:testimonials",
  "users:audit-trail",
  "users:notification-feed",
  "users:notifications",
];

export type ClearCounts = { crm: number; seedRows: number; feed: number; maps: number };

async function deleteRowsForIds(db: ActusDb, deleted: { dbKey: string; id: string }[]): Promise<void> {
  if (!deleted.length) return;
  const ids = [...new Set(deleted.map((d) => d.id))];
  const delVal = db.prepare("DELETE FROM custom_values WHERE row_id = ?");
  const delMeta = db.prepare("DELETE FROM record_meta WHERE row_id = ?");
  for (const id of ids) {
    await delVal.run(id);
    await delMeta.run(id);
  }
}

// Delete one entity's operational sample rows. Only ever called at
// first-run time (the API refuses it once the profile is done or the
// start step already applied). The books are preserved by the
// CLEAR_PRESERVE_ENTITY_DBS list above.
export async function clearEntitySample(db: ActusDb, mapsDb: ActusDb, entityTag: string): Promise<ClearCounts> {
  const deleted: { dbKey: string; id: string }[] = [];
  let crm = 0;
  let feed = 0;
  await db.exec("BEGIN");
  try {
    // CRM records tagged with this entity.
    const crmRows = await db.prepare("SELECT db, id, data FROM crm_records").all() as { db: string; id: string; data: string }[];
    const delCrm = db.prepare("DELETE FROM crm_records WHERE db = ? AND id = ?");
    for (const r of crmRows) {
      try {
        if ((JSON.parse(r.data) as { entity?: string }).entity === entityTag) {
          await delCrm.run(r.db, r.id);
          deleted.push({ dbKey: "crm:" + r.db, id: r.id });
          crm += 1;
        }
      } catch {
        // An unparsable record is not this entity's.
      }
    }
    // Seed rows in Entity-column databases tagged with this entity.
    const dbs = await db.prepare("SELECT key, cols FROM seed_dbs").all() as { key: string; cols: string }[];
    const delRow = db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?");
    for (const sdb of dbs) {
      if (CLEAR_PRESERVE_ENTITY_DBS.has(sdb.key)) continue;
      const cols = JSON.parse(sdb.cols) as [string, string?][];
      const entityIdx = cols.findIndex((c) => c[0] === "Entity");
      if (entityIdx < 0) continue;
      const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(sdb.key) as { id: string; cells: string }[];
      for (const r of rows) {
        const cells = JSON.parse(r.cells) as unknown[];
        if (String(cells[entityIdx + 1]) === entityTag) {
          await delRow.run(sdb.key, r.id);
          deleted.push({ dbKey: sdb.key, id: r.id });
        }
      }
    }
    // Untagged transactional databases: clear whole (Burgundy sample only).
    if (entityTag === WORKING_ENTITY) {
      for (const key of CLEAR_ALL_DBS) {
        const rows = await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(key) as { id: string }[];
        for (const r of rows) {
          await delRow.run(key, r.id);
          deleted.push({ dbKey: key, id: r.id });
        }
      }
      // The Burgundy bank-feed inbox belongs to Entity 1's books.
      const feedRows = await db.prepare("SELECT id FROM bank_feed_txns").all() as { id: string }[];
      feed = feedRows.length;
      await db.prepare("DELETE FROM bank_feed_txns").run();
      for (const r of feedRows) deleted.push({ dbKey: "bank-feed", id: r.id });
    }
    await deleteRowsForIds(db, deleted);
    await db.exec("COMMIT");
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
  // Seeded Burgundy process-map graphs (pm1-pm8) live in the maps
  // database; drop the graphs for maps whose table rows were just deleted.
  let maps = 0;
  const mapIds = deleted.filter((d) => d.dbKey === "workflows:process-maps").map((d) => d.id);
  if (mapIds.length) {
    await mapsDb.exec("BEGIN");
    try {
      const delMap = mapsDb.prepare("DELETE FROM process_maps WHERE id = ?");
      for (const id of mapIds) maps += Number((await delMap.run(id)).changes);
      await mapsDb.exec("COMMIT");
    } catch (err) {
      try {
        await mapsDb.exec("ROLLBACK");
      } catch {
        // Nothing to roll back.
      }
      throw err;
    }
  }
  return { crm, seedRows: deleted.length - crm - feed, feed, maps };
}

// ---- Attributed-only entity clearing -------------------------------------
//
// clearEntitySample above is first-run only and wipes Entity 1's untagged
// sample data wholesale. Removing a demo entity (or data left behind by a
// deleted entity) needs the opposite contract: delete ONLY rows that carry
// the entity's tag, never untagged rows, so the user's own data in shared
// tables is never swept up. That is what clearEntityTaggedData does.

// A demo entity's books are its own rows: the chart-of-accounts copy, its
// journal entries and their lines, and its bank accounts, all tagged with
// the entity. Entity 1's books are NEVER deleted here: Entity 1 carries
// the seeded chart of accounts and the balanced books, and the chart copy
// for every new entity is taken from the Entity 1 rows, so deleting them
// would break the accounting anchors and every future entity creation.
// Collect the book seed rows for one tag (call inside a transaction); the
// caller merges them into its deleted list before cleaning custom values
// and meta.
async function collectEntityBookSeedRows(db: ActusDb, entityTag: string): Promise<{ dbKey: string; id: string }[]> {
  if (entityTag === WORKING_ENTITY) return [];
  const found: { dbKey: string; id: string }[] = [];
  const dbs = (await db.prepare("SELECT key, cols FROM seed_dbs").all()) as { key: string; cols: string }[];
  const entryIds: string[] = [];
  for (const key of ["accounting:chart-of-accounts", "accounting:journal-entries", "accounting:bank-accounts"]) {
    const sdb = dbs.find((d) => d.key === key);
    if (!sdb) continue;
    const cols = JSON.parse(sdb.cols) as [string, string?][];
    const entityIdx = cols.findIndex((c) => c[0] === "Entity");
    if (entityIdx < 0) continue;
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(key)) as { id: string; cells: string }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      if (String(cells[entityIdx + 1]) === entityTag) {
        found.push({ dbKey: key, id: r.id });
        if (key === "accounting:journal-entries") entryIds.push(r.id);
      }
    }
  }
  if (entryIds.length) {
    // Journal lines belong to an entry by cells[2]; a line left behind
    // keeps the books out of balance, the same rule as the seed-row
    // delete route.
    const lines = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'accounting:journal-lines'").all()) as {
      id: string;
      cells: string;
    }[];
    for (const line of lines) {
      const cells = JSON.parse(line.cells) as unknown[];
      if (entryIds.includes(String(cells[2] ?? ""))) found.push({ dbKey: "accounting:journal-lines", id: line.id });
    }
  }
  return found;
}

// Dedicated tables keyed by entity (not seed rows). Guarded per table: a
// database that predates the migration that created the table simply has
// nothing to delete, and a missing table must not fail the removal. Runs
// after the caller's transaction commits, so a failed statement can never
// abort it.
async function deleteEntityDedicatedRows(db: ActusDb, entityTag: string): Promise<number> {
  if (entityTag === WORKING_ENTITY) return 0;
  let removed = 0;
  const dedicated: [string, string][] = [
    ["ai_skills", "entity_id"],
    ["ai_api_keys", "entity_id"],
    ["ai_settings", "entity_id"],
    ["ai_task_links", "entity_id"],
    ["simplefin_connections", "entity"],
    ["page_visibility", "entity_id"],
  ];
  for (const [table, col] of dedicated) {
    try {
      const res = (await db.prepare(`DELETE FROM ${table} WHERE ${col} = ?`).run(entityTag)) as { changes?: number };
      removed += Number(res.changes ?? 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/relation .* does not exist|no such table|table .* doesn't exist/i.test(msg)) throw err;
    }
  }
  return removed;
}

// Drop the process-map graphs for maps whose table rows were just
// deleted. Shared with clearEntitySample's tail: the graphs live in the
// maps database, a separate transaction.
async function dropMapsForDeleted(mapsDb: ActusDb, deleted: { dbKey: string; id: string }[]): Promise<number> {
  const mapIds = deleted.filter((d) => d.dbKey === "workflows:process-maps").map((d) => d.id);
  if (!mapIds.length) return 0;
  let maps = 0;
  await mapsDb.exec("BEGIN");
  try {
    const delMap = mapsDb.prepare("DELETE FROM process_maps WHERE id = ?");
    for (const id of mapIds) maps += Number((await delMap.run(id)).changes);
    await mapsDb.exec("COMMIT");
  } catch (err) {
    try {
      await mapsDb.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
  return maps;
}

// Delete one entity's attributed data only: CRM records, seed rows in
// Entity-column databases, and its books (chart copy, journal entries and
// lines, bank accounts, AI, SimpleFIN and visibility rows). Untagged rows
// are never touched, so the user's own data in shared tables survives.
// Unlike clearEntitySample this is safe to call after first-run time, and
// it is what demo removal and the orphan sweep below use.
export async function clearEntityTaggedData(
  db: ActusDb,
  mapsDb: ActusDb,
  entityTag: string
): Promise<ClearCounts & { books: number }> {
  const deleted: { dbKey: string; id: string }[] = [];
  let crm = 0;
  let books = 0;
  await db.exec("BEGIN");
  try {
    const crmRows = (await db.prepare("SELECT db, id, data FROM crm_records").all()) as { db: string; id: string; data: string }[];
    const delCrm = db.prepare("DELETE FROM crm_records WHERE db = ? AND id = ?");
    for (const r of crmRows) {
      try {
        if ((JSON.parse(r.data) as { entity?: string }).entity === entityTag) {
          await delCrm.run(r.db, r.id);
          deleted.push({ dbKey: "crm:" + r.db, id: r.id });
          crm += 1;
        }
      } catch {
        // An unparsable record is not this entity's.
      }
    }
    const dbs = (await db.prepare("SELECT key, cols FROM seed_dbs").all()) as { key: string; cols: string }[];
    const delRow = db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?");
    // The entity's books must be collected BEFORE the Entity-column loop
    // below deletes the journal-entry headers: collectEntityBookSeedRows
    // finds an entry's lines through the headers, so collecting after
    // the headers are gone leaves every line orphaned (Dec 10, 2026:
    // the live install kept 63 journal lines and 0 entries after a
    // demo removal). The deletes themselves are idempotent, so rows the
    // loop also deletes are simply deleted twice.
    const bookRows = await collectEntityBookSeedRows(db, entityTag);
    for (const sdb of dbs) {
      if (CLEAR_PRESERVE_ENTITY_DBS.has(sdb.key)) continue;
      const cols = JSON.parse(sdb.cols) as [string, string?][];
      const entityIdx = cols.findIndex((c) => c[0] === "Entity");
      if (entityIdx < 0) continue;
      const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(sdb.key)) as { id: string; cells: string }[];
      for (const r of rows) {
        const cells = JSON.parse(r.cells) as unknown[];
        if (String(cells[entityIdx + 1]) === entityTag) {
          await delRow.run(sdb.key, r.id);
          deleted.push({ dbKey: sdb.key, id: r.id });
        }
      }
    }
    for (const r of bookRows) await delRow.run(r.dbKey, r.id);
    books += bookRows.length;
    await deleteRowsForIds(db, [...deleted, ...bookRows]);
    await db.exec("COMMIT");
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
  books += await deleteEntityDedicatedRows(db, entityTag);
  const maps = await dropMapsForDeleted(mapsDb, deleted);
  return { crm, seedRows: deleted.length - crm, feed: 0, maps, books };
}

// Entity tags ("Entity N") that still appear in data but have no entity
// row any more: left behind when an entity row is deleted on its own
// (the Entities table's per-record Delete removes the row, not the
// data). Only tags shaped like "Entity N" count: some databases reuse
// the Entity column for other values (a site name, a count), and those
// are never entities.
export async function listOrphanEntityTags(db: ActusDb): Promise<string[]> {
  const live = new Set((await listEntities(db)).map((e) => e.tag));
  const found = new Set<string>();
  const isTag = (v: string) => /^Entity \d+$/.test(v);
  const dbs = (await db.prepare("SELECT key, cols FROM seed_dbs").all()) as { key: string; cols: string }[];
  for (const sdb of dbs) {
    if (sdb.key === "users:entities" || sdb.key === "users:entity-access") continue;
    const cols = JSON.parse(sdb.cols) as [string, string?][];
    const entityIdx = cols.findIndex((c) => c[0] === "Entity");
    if (entityIdx < 0) continue;
    const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(sdb.key)) as { cells: string }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      const v = String(cells[entityIdx + 1] ?? "");
      if (isTag(v) && !live.has(v)) found.add(v);
    }
  }
  const crmRows = (await db.prepare("SELECT data FROM crm_records").all()) as { data: string }[];
  for (const r of crmRows) {
    try {
      const e = (JSON.parse(r.data) as { entity?: string }).entity;
      if (e && isTag(e) && !live.has(e)) found.add(e);
    } catch {
      // An unparsable record names no entity.
    }
  }
  for (const [table, col] of [
    ["ai_skills", "entity_id"],
    ["ai_api_keys", "entity_id"],
    ["ai_settings", "entity_id"],
    ["ai_task_links", "entity_id"],
    ["simplefin_connections", "entity"],
    ["page_visibility", "entity_id"],
  ] as [string, string][]) {
    try {
      const rows = (await db.prepare(`SELECT DISTINCT ${col} AS v FROM ${table}`).all()) as { v: string }[];
      for (const r of rows) {
        if (isTag(r.v) && !live.has(r.v)) found.add(r.v);
      }
    } catch {
      // A table that does not exist yet names no entity.
    }
  }
  return [...found].sort();
}

// ---- Add an entity (Settings) --------------------------------------------
//
// A missing business is added in the app, not by reseeding: a reseed
// would wipe the install. The new entity gets the next free tag, a chart
// of accounts copied from the Entity 1 template, and access for the admin
// who added it (and the other multi-entity users, the same rule the demo
// loader uses). Demo data for a new Demo entity is loaded separately
// (POST /api/demo); a fresh entity starts empty.
export async function createEntity(
  db: ActusDb,
  user: string,
  legalName: string,
  status: "Active" | "Demo"
): Promise<{ id: string; tag: string; legalName: string; status: string; chartRows: number }> {
  const name = legalName.trim();
  if (!name) throw new Error("An entity name is required.");
  if (status !== "Active" && status !== "Demo") throw new Error(`Unknown entity status "${status}".`);
  const { id, tag } = await nextEntity(db);
  const words = name.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
  const prefix = (words.slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "CO") + "-";
  const today = localToday();
  let chartRows = 0;
  await db.exec("BEGIN");
  try {
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'users:entities'").get() as {
      m: number;
    }).m + 1;
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      "users:entities",
      id,
      JSON.stringify([id, tag, name, "", "USD", "December 31", prefix, "", status]),
      pos
    );
    await insertMeta(db, "users:entities", id, today, user);
    await extendMultiEntityAccess(db, tag, user);
    chartRows = await copyChartOfAccountsForEntity(db, id, tag);
    await db.exec("COMMIT");
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
  // A brand-new entity starts in the starter workspace. Existing
  // entities are untouched, and Add or hide tabs switches any
  // entity between starter and full at any time.
  await ensureStarterWorkspace(db, tag);
  return { id, tag, legalName: name, status, chartRows };
}

// Remove the pre-seeded demo entities (Status Demo) entirely: their CRM
// records, seed rows, books (chart-of-accounts copies, journal entries
// and lines, bank accounts, AI, SimpleFIN and visibility rows),
// process-map graphs, and entity rows; strip the tags from entity-access
// lists. The working entity is NEVER touched, even when it still reads
// Demo (a business renamed in step 1 used to keep the Demo status, and
// removing it would have deleted the customer's own business). Data left
// behind by an entity whose row was already deleted is swept up too, so
// deleting an entity row and then removing demo companies leaves nothing
// orphaned behind. Only demo and orphaned data is ever touched.
export async function removeDemoEntities(
  db: ActusDb,
  mapsDb: ActusDb
): Promise<{ entities: string[]; names: string[]; crm: number; seedRows: number; maps: number; books: number; orphans: string[]; orphanRows: number }> {
  const demos = (await listEntities(db)).filter((e) => e.status === "Demo" && e.tag !== WORKING_ENTITY);
  const demoTags = demos.map((e) => e.tag);
  const demoNames = demos.map((e) => e.legalName);
  let crm = 0;
  let seedRows = 0;
  let maps = 0;
  let books = 0;
  for (const tag of demoTags) {
    const counts = await clearEntityTaggedData(db, mapsDb, tag);
    crm += counts.crm;
    seedRows += counts.seedRows;
    maps += counts.maps;
    books += counts.books;
  }
  // Orphans: tags whose entity row is already gone. Found after the demo
  // clearing, so a demo tag being removed is never also counted as an
  // orphan.
  const orphans = await listOrphanEntityTags(db);
  let orphanRows = 0;
  for (const tag of orphans) {
    const counts = await clearEntityTaggedData(db, mapsDb, tag);
    orphanRows += counts.crm + counts.seedRows + counts.maps + counts.books;
    crm += counts.crm;
    seedRows += counts.seedRows;
    maps += counts.maps;
    books += counts.books;
  }
  await db.exec("BEGIN");
  try {
    // The entity rows themselves (clearEntityTaggedData preserves them)
    // and the access lists that name them.
    const delEnt = db.prepare("DELETE FROM seed_rows WHERE db_key = 'users:entities' AND id = ?");
    const delEntMeta = db.prepare("DELETE FROM record_meta WHERE db_key = 'users:entities' AND row_id = ?");
    const entRows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'users:entities'").all() as {
      id: string;
      cells: string;
    }[];
    for (const r of entRows) {
      const cells = JSON.parse(r.cells) as unknown[];
      if (String(cells[8] || "") === "Demo" && String(cells[1] || "") !== WORKING_ENTITY) {
        await delEnt.run(r.id);
        await delEntMeta.run(r.id);
      }
    }
    // Survivors, in position order: the default entity for an access row
    // that pointed at a removed entity becomes the first surviving one
    // (the working entity when it survives). A removed tag must never be
    // left as a default: that is the stale "Entity 3" the switcher kept
    // showing after a delete.
    const survivors = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities' ORDER BY position ASC").all() as {
      cells: string;
    }[];
    const survivorTags = survivors.map((r) => String((JSON.parse(r.cells) as unknown[])[1] || "")).filter(Boolean);
    const fallbackDefault = survivorTags.includes(WORKING_ENTITY) ? WORKING_ENTITY : survivorTags[0] || "";
    const gone = [...demoTags, ...orphans];
    const accessRows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'users:entity-access'").all() as {
      id: string;
      cells: string;
    }[];
    const updAccess = db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'users:entity-access' AND id = ?");
    for (const r of accessRows) {
      const cells = JSON.parse(r.cells) as unknown[];
      const allowed = String(cells[2] || "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s && !gone.includes(s));
      const def = String(cells[3] || "");
      let changed = false;
      if (allowed.join(", ") !== String(cells[2] || "")) {
        cells[2] = allowed.join(", ");
        changed = true;
      }
      if (gone.includes(def) && fallbackDefault) {
        cells[3] = fallbackDefault;
        changed = true;
      }
      if (changed) await updAccess.run(JSON.stringify(cells), r.id);
    }
    await db.exec("COMMIT");
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
  return { entities: demoTags, names: demoNames, crm, seedRows, maps, books, orphans, orphanRows };
}

// ---- Branding / integrations / team ------------------------------------

export async function getBranding(db: ActusDb): Promise<{ logo: string; colors: string }> {
  try {
    const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'marketing:white-labeling' ORDER BY position ASC LIMIT 1").get() as
      | { cells: string }
      | undefined;
    if (!row) return { logo: "", colors: "" };
    const cells = JSON.parse(row.cells) as unknown[];
    const logo = String(cells[2] || "");
    const colors = String(cells[3] || "");
    return {
      logo: logo === "Your logo" ? "" : logo,
      colors: colors === "Your palette" ? "" : colors,
    };
  } catch {
    return { logo: "", colors: "" };
  }
}

// Branding writes the existing White labeling rows (one per surface):
// Logo and Colors cells, Status untouched. This is the mechanism the
// Website > White labeling page already renders.
export async function applyBranding(db: ActusDb, logo: string, colors: string): Promise<number> {
  const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = 'marketing:white-labeling'").all() as {
    id: string;
    cells: string;
  }[];
  const upd = db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = 'marketing:white-labeling' AND id = ?");
  let n = 0;
  for (const r of rows) {
    const cells = JSON.parse(r.cells) as unknown[];
    if (logo) cells[2] = logo;
    if (colors) cells[3] = colors;
    await upd.run(JSON.stringify(cells), r.id);
    n += 1;
  }
  return n;
}

export async function getIntegrationsStatus(db: ActusDb): Promise<{ stripe: boolean; groq: boolean }> {
  const read = async (dbKey: string, setting: string): Promise<string> => {
    try {
      const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(dbKey) as { cells: string }[];
      for (const r of rows) {
        const cells = JSON.parse(r.cells) as unknown[];
        if (String(cells[1]) === setting) return String(cells[2] || "");
      }
    } catch {
      // Missing table: not set up.
    }
    return "";
  };
  // Groq: the transcription-settings key, or a Groq key saved in the
  // /ai section (ai_api_keys), which is where the key actually lives on
  // the live install. The recap previously checked only the first, so
  // it said "Not connected" with a key saved.
  await migrateLegacyIntegrationSecrets(db);
  let groq = (await integrationSecretStatus(db, { entity: "Entity 1", provider: "groq", name: "api-key" })).saved;
  if (!groq) {
    try {
      const row = (await db.prepare("SELECT 1 AS one FROM ai_api_keys WHERE provider = 'groq' LIMIT 1").get()) as
        | { one: number }
        | undefined;
      groq = !!row;
    } catch {
      // No ai_api_keys table yet (older install): not connected.
    }
  }
  // Stripe: the same source the Connected apps page uses (Batch 4):
  // describeSettings, stored keys plus env, mode-matched. Falls back
  // to the seed settings row when describeSettings cannot run.
  let stripe: boolean;
  try {
    stripe = (await describeSettings(db)).configured;
  } catch {
    stripe = (await read("integrations:stripe-settings", "Secret key")) !== "";
  }
  return { stripe, groq };
}

// Keys are stored in the same settings rows Settings already uses.
// Only booleans are ever returned; values are never echoed back.
export async function saveIntegrations(
  db: ActusDb,
  keys: { stripePublishable?: string; stripeSecret?: string; stripeWebhook?: string; groqKey?: string }
): Promise<{ stripeSaved: boolean; groqSaved: boolean }> {
  const set = async (dbKey: string, setting: string, value: string): Promise<void> => {
    const rows = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(dbKey) as { id: string; cells: string }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      if (String(cells[1]) === setting) {
        cells[2] = value;
        await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, r.id);
      }
    }
  };
  let stripeSaved = false;
  let groqSaved = false;
  await db.exec("BEGIN");
  try {
    if (keys.stripePublishable) {
      await set("integrations:stripe-settings", "Publishable key", keys.stripePublishable.trim());
      stripeSaved = true;
    }
    // Secrets go to the encrypted store, never a settings cell.
    if (keys.stripeSecret) {
      await setIntegrationSecret(db, { entity: "Entity 1", provider: "stripe", name: "secret-key" }, keys.stripeSecret, "onboarding");
      stripeSaved = true;
    }
    if (keys.stripeWebhook) {
      await setIntegrationSecret(db, { entity: "Entity 1", provider: "stripe", name: "webhook-secret" }, keys.stripeWebhook, "onboarding");
      stripeSaved = true;
    }
    if (keys.groqKey) {
      await setIntegrationSecret(db, { entity: "Entity 1", provider: "groq", name: "api-key" }, keys.groqKey, "onboarding");
      groqSaved = true;
    }
    await db.exec("COMMIT");
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
  return { stripeSaved, groqSaved };
}

// The sign-in team (Batch 5). The recap previously read hr:employees
// filtered to Entity 1, and clearEntitySample deletes Entity 1
// employees, so a live install with 6 users read "No team members
// yet". The team is the people who can sign in: users:users.
export async function listTeam(db: ActusDb): Promise<{ name: string; title: string; email: string; status: string }[]> {
  const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:users' ORDER BY position ASC").all() as {
    cells: string;
  }[];
  return rows.map((r) => {
    const cells = JSON.parse(r.cells) as unknown[];
    return {
      name: String(cells[1] || ""),
      title: String(cells[2] || ""),
      email: String(cells[6] || ""),
      status: String(cells[4] || ""),
    };
  });
}

async function nextWizId(db: ActusDb, dbKey: string, prefix: string): Promise<string> {
  const rows = await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(dbKey) as { id: string }[];
  let n = 1;
  const used = new Set(rows.map((r) => r.id));
  while (used.has(prefix + n)) n += 1;
  return prefix + n;
}

// Add one team member: an hr:employees row, a users:users row with the
// chosen system role, and a users:entity-access row for Entity 1.
export async function addTeamMember(
  db: ActusDb,
  member: { name: string; email: string; role: string; title: string; department: string }
): Promise<{ employeeId: string; userId: string }> {
  const today = localToday();
  const user = await getOnboardingUser(db);
  const employeeId = await nextWizId(db, "hr:employees", "e-wiz-");
  const userId = await nextWizId(db, "users:users", "u-wiz-");
  const accessId = await nextWizId(db, "users:entity-access", "ea-wiz-");
  const title = member.title || member.role;
  // The users:users insert below carries 7 cells (Email last). A
  // database seeded before the Email column existed gets the column
  // (and a blank email on every existing row) first, so the insert
  // always matches the column count.
  await ensureUsersEmailColumn(db);
  await db.exec("BEGIN");
  try {
    const pos = async (dbKey: string) =>
      (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey) as { m: number }).m + 1;
    const insert = db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)");
    await insert.run(
      "hr:employees",
      employeeId,
      JSON.stringify([
        employeeId, member.name, title, today, "Active", member.department || "", 0, member.email, "", "Salary", 0, "", "", "", "", WORKING_ENTITY,
      ]),
      await pos("hr:employees")
    );
    await insertMeta(db, "hr:employees", employeeId, today, user);
    await insert.run(
      "users:users",
      userId,
      JSON.stringify([userId, member.name, member.role, "", "Active", 0, member.email || ""]),
      await pos("users:users")
    );
    await insertMeta(db, "users:users", userId, today, user);
    await insert.run(
      "users:entity-access",
      accessId,
      JSON.stringify([accessId, member.name, WORKING_ENTITY, WORKING_ENTITY]),
      await pos("users:entity-access")
    );
    await insertMeta(db, "users:entity-access", accessId, today, user);
    await db.exec("COMMIT");
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
  return { employeeId, userId };
}

// ---- First process map ---------------------------------------------------

export type StarterTemplate = { id: string; title: string; steps: { title: string; role: string }[] };

export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: "quote-to-cash",
    title: "Quote to cash",
    steps: [
      { title: "Qualify the lead", role: "Owner" },
      { title: "Send the quote", role: "Owner" },
      { title: "Win the order", role: "Owner" },
      { title: "Deliver the work", role: "Owner" },
      { title: "Send the invoice and get paid", role: "Owner" },
    ],
  },
  {
    id: "client-onboarding",
    title: "Client onboarding",
    steps: [
      { title: "Welcome call", role: "Owner" },
      { title: "Collect what you need", role: "Owner" },
      { title: "Set up their records", role: "Owner" },
      { title: "First delivery", role: "Owner" },
      { title: "Check in after 30 days", role: "Owner" },
    ],
  },
  {
    id: "daily-open-close",
    title: "Daily open and close",
    steps: [
      { title: "Open up and check the day", role: "Owner" },
      { title: "Run the day's work", role: "Owner" },
      { title: "Handle anything left over", role: "Owner" },
      { title: "Close up and record the day", role: "Owner" },
    ],
  },
];

type Graph = { nodes: unknown[]; edges: unknown[]; steps: unknown[] };

function buildGraph(mapId: string, steps: { title: string; role: string }[]): Graph {
  const nodes: unknown[] = [{ id: "n-" + mapId + "-start", kind: "start", title: "Start", x: 60, y: 382 }];
  const edges: unknown[] = [];
  const graphSteps: unknown[] = [];
  let prev = "n-" + mapId + "-start";
  steps.forEach((s, i) => {
    const nodeId = "n-" + mapId + "-" + (i + 1);
    const stepId = "s-" + mapId + "-" + (i + 1);
    nodes.push({ id: nodeId, kind: "task", title: s.title, x: 280 + i * 220, y: 382, stepId });
    edges.push({ id: "e-" + mapId + "-" + (i + 1), from: prev, to: nodeId });
    graphSteps.push({
      id: stepId,
      title: s.title,
      details: "",
      role: s.role,
      minutesPerRun: 30,
      reworkMinutesPerRun: 0,
      hourlyRate: 50,
      timesPerMonth: 4,
      linkDbKey: "",
      linkRecordId: "",
    });
    prev = nodeId;
  });
  const endId = "n-" + mapId + "-end";
  nodes.push({ id: endId, kind: "end", title: "End", x: 280 + steps.length * 220, y: 382 });
  edges.push({ id: "e-" + mapId + "-end", from: prev, to: endId });
  return { nodes, edges, steps: graphSteps };
}

async function nextMapId(db: ActusDb, mapsDb: ActusDb): Promise<string> {
  const inMain = new Set(
    (await db.prepare("SELECT id FROM seed_rows WHERE db_key = 'workflows:process-maps'").all() as { id: string }[]).map((r) => r.id)
  );
  const inMaps = new Set(
    (await mapsDb.prepare("SELECT id FROM process_maps").all() as { id: string }[]).map((r) => r.id)
  );
  let n = 1;
  while (inMain.has("pm-wiz-" + n) || inMaps.has("pm-wiz-" + n)) n += 1;
  return "pm-wiz-" + n;
}

export async function listFirstProcessOptions(db: ActusDb, mapsDb: ActusDb): Promise<{ id: string; title: string; entity: string; demo: boolean }[]> {
  const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'workflows:process-maps' ORDER BY position ASC").all() as {
    cells: string;
  }[];
  // A demo map is only offered for copying when its graph is actually in
  // the maps database: the seeded demo rows exist before their graphs do
  // on some installs, and copying a graphless map would fail.
  const graphed = new Set(
    (await mapsDb.prepare("SELECT id FROM process_maps").all() as { id: string }[]).map((r) => r.id)
  );
  return rows
    .map((r) => {
      const cells = JSON.parse(r.cells) as unknown[];
      const id = String(cells[0] || "");
      const entity = String(cells[5] || "");
      return { id, title: String(cells[1] || ""), entity, demo: entity !== WORKING_ENTITY };
    })
    .filter((m) => !m.demo || graphed.has(m.id));
}

// Create the first workflow branch in Entity 1: from a starter
// template, from a copy of a demo canvas (retitled without its
// [Demo · ...] prefix), or a blank placeholder when the step was
// skipped. The canvas plus a linked workflow record are created, so
// the branch on the one process tree opens the workflow builder.
export async function createFirstMap(
  db: ActusDb,
  mapsDb: ActusDb,
  opts: { templateId?: string; copyMapId?: string; title?: string }
): Promise<{ mapId: string; title: string }> {
  const today = localToday();
  const user = await getOnboardingUser(db);
  const mapId = await nextMapId(db, mapsDb);
  let title = opts.title || "";
  let graph: Graph;
  if (opts.copyMapId) {
    const src = await mapsDb.prepare("SELECT title, current_json FROM process_maps WHERE id = ?").get(opts.copyMapId) as
      | { title: string; current_json: string }
      | undefined;
    if (!src) throw new Error(`No process map "${opts.copyMapId}" to copy.`);
    title = title || src.title.replace(/^\[Demo · [^\]]+\]\s*/, "");
    const parsed = JSON.parse(src.current_json) as Graph;
    graph = parsed;
  } else if (opts.templateId) {
    const template = STARTER_TEMPLATES.find((t) => t.id === opts.templateId);
    if (!template) throw new Error(`Unknown starter template "${opts.templateId}".`);
    title = title || template.title;
    graph = buildGraph(mapId, template.steps);
  } else {
    title = title || "First process";
    graph = buildGraph(mapId, [{ title: "Define your first step", role: "Owner" }]);
  }
  const stepsCount = String((graph.steps as unknown[]).length);
  await db.exec("BEGIN");
  try {
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'workflows:process-maps'").get() as {
      m: number;
    }).m + 1;
    await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
      "workflows:process-maps",
      mapId,
      JSON.stringify([mapId, title, stepsCount, user, today, WORKING_ENTITY]),
      pos
    );
    await insertMeta(db, "workflows:process-maps", mapId, today, user);
    // The workflow record the branch opens, linked to this canvas.
    const workflowId = "wf-tree-" + mapId;
    const existingWf = await db
      .prepare("SELECT id FROM seed_rows WHERE db_key = 'workflows:workflows' AND id = ?")
      .get(workflowId);
    if (!existingWf) {
      let wfCols: [string, string?][] = [
        ["Workflow"], ["Trigger", "chip"], ["Runs"], ["Status", "chip"],
        ["Due", "date"], ["Role", "chip"], ["Entity"],
      ];
      try {
        const colsRow = (await db
          .prepare("SELECT cols FROM seed_dbs WHERE key = 'workflows:workflows'")
          .get()) as { cols: string } | undefined;
        if (colsRow) wfCols = JSON.parse(colsRow.cols) as [string, string?][];
      } catch { /* canonical columns stand */ }
      const wfCells: unknown[] = [workflowId];
      for (const col of wfCols) {
        if (col[0] === "Workflow") wfCells.push(title);
        else if (col[0] === "Trigger") wfCells.push("Manual");
        else if (col[0] === "Runs") wfCells.push(0);
        else if (col[0] === "Status") wfCells.push("Active");
        else if (col[0] === "Role") wfCells.push("Owner");
        else if (col[0] === "Entity") wfCells.push(WORKING_ENTITY);
        else wfCells.push("");
      }
      const wfPos = (await db
        .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'workflows:workflows'")
        .get() as { m: number }).m + 1;
      await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
        "workflows:workflows", workflowId, JSON.stringify(wfCells), wfPos
      );
      await insertMeta(db, "workflows:workflows", workflowId, today, user);
      try {
        await db.prepare(
          "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES ('workflows:workflows', 'map', ?, ?) " +
            "ON CONFLICT (db_key, col_id, row_id) DO NOTHING"
        ).run(workflowId, JSON.stringify(mapId));
      } catch { /* link column absent on this install */ }
    }
    await db.exec("COMMIT");
  } catch (err) {
    try {
      await db.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
  await mapsDb.exec("BEGIN");
  try {
    await mapsDb.prepare(
      `INSERT INTO process_maps (id, title, seed_key, current_json, updated_at, entity)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(mapId, title, mapId, JSON.stringify(graph), today, WORKING_ENTITY);
    await mapsDb.exec("COMMIT");
  } catch (err) {
    try {
      await mapsDb.exec("ROLLBACK");
    } catch {
      // Nothing to roll back.
    }
    throw err;
  }
  return { mapId, title };
}

// A-plan 20 guards (Dec 20, 2026): resumable owner activation and
// single-use least-privilege invitations as pure decisions.

export type OwnerActivationStep = { id: string; label: string; done: boolean; optional: boolean };
export function ownerActivationChecklist(input: {
  draft: OnboardingDraft;
  ownerCreated: boolean;
  currencySet?: boolean;
  chartReady?: boolean;
  workingHoursSet?: boolean;
  rolesReady?: boolean;
  firstWorkflowDone?: boolean;
  firstInvoiceExported?: boolean;
}) {
  const d = input.draft;
  const steps: OwnerActivationStep[] = [
    { id: "owner", label: "First owner", done: input.ownerCreated, optional: false },
    { id: "business", label: "Business", done: d.businessApplied && !!d.businessName.trim(), optional: false },
    { id: "currency", label: "Currency", done: input.currencySet === true, optional: false },
    { id: "chart", label: "Chart of accounts", done: input.chartReady === true, optional: false },
    { id: "hours", label: "Working hours", done: input.workingHoursSet === true, optional: true },
    { id: "roles", label: "Roles", done: input.rolesReady === true, optional: false },
    { id: "modules", label: "Optional modules", done: d.presetApplied || d.modulesOff.length > 0, optional: true },
    { id: "start", label: "Sample or clean start", done: d.startApplied, optional: false },
    { id: "workflow", label: "First workflow completed", done: input.firstWorkflowDone === true, optional: false },
    { id: "invoice", label: "First invoice exported", done: input.firstInvoiceExported === true, optional: true },
  ];
  const required = steps.filter((s) => !s.optional);
  const doneRequired = required.filter((s) => s.done).length;
  return {
    steps,
    nextStep: steps.find((s) => !s.done && !s.optional)?.id ?? null,
    progressPct: required.length ? Math.round((doneRequired / required.length) * 100) : 100,
    activated: doneRequired === required.length,
    sampleSeparateFromReal: d.startChoice !== "demo" || d.removeDemos,
    resumable: true,
  };
}

/** Invitation acceptance: right person, right business, before the
 * exact expiry, exactly once. A replay returns the first result. */
export function inviteAcceptanceDecision(input: {
  invite: { email: string; entity: string; role: string; expiresAt: string; acceptedAt: string; revokedAt?: string };
  acceptingEmail: string;
  entity: string;
  now: string;
}) {
  const now = Date.parse(input.now);
  const expiry = Date.parse(input.invite.expiresAt);
  if (input.invite.revokedAt) return { ok: false, reason: "invitation revoked", duplicate: false };
  if (input.invite.acceptedAt) {
    const same = input.acceptingEmail.trim().toLowerCase() === input.invite.email.trim().toLowerCase() && input.entity === input.invite.entity;
    return same
      ? { ok: true, reason: "already accepted", duplicate: true, role: input.invite.role }
      : { ok: false, reason: "invitation already used", duplicate: false };
  }
  if (!Number.isFinite(now) || !Number.isFinite(expiry) || now >= expiry) return { ok: false, reason: "invitation expired", duplicate: false };
  if (input.acceptingEmail.trim().toLowerCase() !== input.invite.email.trim().toLowerCase()) return { ok: false, reason: "invitation is for a different person", duplicate: false };
  if (input.entity !== input.invite.entity) return { ok: false, reason: "invitation is for a different business", duplicate: false };
  if (/admin/i.test(input.invite.role)) return { ok: false, reason: "invitations never grant Admin by default", duplicate: false };
  return { ok: true, reason: "accepted", duplicate: false, role: input.invite.role };
}
