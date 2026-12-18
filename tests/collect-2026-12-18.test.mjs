// Dec 18, 2026 collect batch items 1 to 3:
// 1. Positioning: Actus customizable for any business, no local or
//    service only copy in rendered paths, Doctor swaps seeded drafts.
// 2. Actus Drive: folders, files, versions, shares, trash, quota,
//    audit log, business scoping, on the uploads foundation.
// 3. Floating chatbot widget: shell mount, settings toggle, model
//    picker, widget config route, server-side switch enforcement.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const drive = await import("../src/lib/drive.ts");
const { BACKUP_TABLES, validateBackup, BACKUP_VERSION } = await import("../src/lib/backup.ts");
const { defaultSettings } = await import("../src/lib/ai.ts");

// --- Item 1: positioning copy ------------------------------------------------

test("rendered site copy positions Actus for any business", () => {
  const site = read("src/lib/website/actus-site.ts");
  for (const banned of [
    "for local service businesses",
    "service businesses and agencies",
    "small and mid-size service businesses",
    "small service businesses",
    "built in public",
    "100-day build",
    "roles before people",
  ]) {
    assert.ok(!site.toLowerCase().includes(banned), "actus-site.ts must not render: " + banned);
  }
  assert.ok(site.includes("customizable for any business"), "any-business positioning present");
  const layout = read("src/app/layout.tsx");
  assert.ok(layout.includes("customizable for any business"), "root metadata carries the positioning");
  const crmApp = read("src/app/erp/crm-app.js");
  assert.ok(!crmApp.includes("for service businesses, with manual mark-paid"), "app copy dropped service-only line");
});

test("Doctor swaps seeded local and service only positioning", () => {
  const repair = read("src/lib/data-repair.ts");
  assert.ok(repair.includes("Templates for local service businesses"), "swap source present");
  assert.ok(repair.includes("customizable for any business"), "swap target present");
});

// --- Item 2: Drive pure helpers and shape ------------------------------------

test("Drive quota and file cap match the collect decision", () => {
  assert.equal(drive.DRIVE_QUOTA_BYTES, 10 * 1024 * 1024 * 1024, "10 GB included stays");
  assert.equal(drive.DRIVE_MAX_FILE_BYTES, 100 * 1024 * 1024, "100 MB per file, up from 10 MB");
  assert.deepEqual([...drive.DRIVE_LINK_KINDS], ["client", "project", "job", "task", "channel", "invoice"]);
});

test("Drive names and storage names are safe", () => {
  assert.equal(drive.cleanDriveName("  Report.pdf  "), "Report.pdf");
  assert.equal(drive.cleanDriveName(".."), "");
  assert.equal(drive.cleanDriveName(""), "");
  const name = drive.driveStorageName("dfile-abc123", 2, "My Report.PDF");
  assert.ok(drive.isDriveStorageName(name), name);
  assert.ok(name.startsWith("drive-dfile-abc123-v2-"));
  assert.ok(name.endsWith(".pdf"));
  assert.equal(drive.isDriveStorageName("../etc/passwd"), false);
  assert.equal(drive.driveCanWrite("Viewer"), false);
  assert.equal(drive.driveCanWrite("Contractor"), false);
  assert.equal(drive.driveCanWrite("Admin"), true);
  assert.equal(drive.driveCanWrite("Manager"), true);
});

test("Drive page and routes use the exact shell and promise no sync or co-editing", () => {
  const page = read("src/app/drive/page.tsx");
  assert.ok(page.includes('<StandaloneShell active="drive">'), "Drive renders inside the main ERP shell");
  assert.ok(page.includes("Drag files here to upload"), "drag and drop present");
  assert.ok(page.includes("10 GB") || page.includes("included"), "quota meter copy present");
  for (const banned of ["desktop sync", "offline mode", "live co-editing", "co-edit"]) {
    assert.ok(!page.toLowerCase().includes(banned), "Drive copy must not promise " + banned);
  }
  const shell = read("src/components/StandaloneShell.tsx");
  assert.ok(shell.includes('| "drive"'), "drive is a standalone shell page key");
  const crmApp = read("src/app/erp/crm-app.js");
  assert.ok(crmApp.includes('item("drive", "folder", "Drive"'), "Drive sits in the sidebar foot");
  assert.ok(crmApp.includes('window.location.href = "/drive?entity="'), "Drive nav keeps the active business");
  const visibility = read("src/lib/visibility.ts");
  assert.ok(visibility.includes('key: "drive"'), "Drive is a governed visibility item");
});

test("Drive tables back up, and old backups without them still validate", () => {
  for (const table of ["drive_folders", "drive_files", "drive_file_versions", "drive_shares", "drive_events"]) {
    assert.ok(BACKUP_TABLES[table], table + " is backed up");
  }
  assert.ok(
    BACKUP_TABLES.ai_settings.cols.some((c) => c.name === "chat_widget_enabled" && c.nullable),
    "widget switch backs up as a nullable column for old backups"
  );
  const tables = {};
  for (const [name, spec] of Object.entries(BACKUP_TABLES)) {
    if (name.startsWith("drive_")) continue; // pre-0043 backup
    tables[name] = [];
    void spec;
  }
  const checked = validateBackup({
    version: BACKUP_VERSION,
    kind: "actus-backup",
    exportedAt: "2026-12-18T00:00:00.000Z",
    tables,
  });
  assert.equal(checked.ok, true, JSON.stringify(checked.ok ? [] : checked.errors));
});

// --- Item 3: floating chatbot widget -----------------------------------------

test("chat widget defaults on and mounts in the ERP shell only", () => {
  assert.equal(defaultSettings("Entity 1").chatWidgetEnabled, true);
  const shell = read("src/app/erp/ErpShell.tsx");
  assert.ok(shell.includes("<ChatWidget />"), "widget mounts in ErpShell");
  const rootLayout = read("src/app/layout.tsx");
  assert.ok(!rootLayout.includes("ChatWidget"), "widget stays off public pages");
  const widget = read("src/components/ChatWidget.tsx");
  assert.ok(widget.includes("/api/ai/widget-config"), "widget reads its config route");
  assert.ok(widget.includes('source: "widget"'), "widget chats name their source");
  assert.ok(widget.includes("actus-entity-choice"), "widget sends the active business");
  assert.ok(widget.includes("AI model for this chat"), "model picker present");
  assert.ok(widget.includes("Flo needs its API endpoint"), "Flo gap is labeled, never invented");
  const aiPage = read("src/app/ai/page.tsx");
  assert.ok(aiPage.includes("Show the chat button in the bottom right of the ERP"), "settings toggle present");
  const chatRoute = read("src/app/api/ai/chat/route.ts");
  assert.ok(chatRoute.includes('body.source === "widget"'), "server enforces the widget switch");
  const css = read("src/app/erp/crm.css");
  assert.ok(css.includes(".chat-widget { position: fixed; right: 18px; bottom: 18px;"), "bottom right launcher");
});

// --- Live Postgres: Drive CRUD, settings toggle, Doctor, 6/50 ----------------

test("Drive, widget toggle, Doctor repair, and 6/50 fixture", async (t) => {
  const found = await findLivePostgres();
  if (!found) return t.skip("needs PostgreSQL");
  const { admin, url } = found;
  const scratch = await setupMigratedScratchDb(admin, url, "actus_collect", () => {});
  t.after(async () => {
    await admin.query('DROP DATABASE IF EXISTS "' + scratch.dbName + '" WITH (FORCE)');
    await admin.end();
  });
  process.env.DATABASE_URL = scratch.url;
  const { getDb, closeDb } = await import("../src/lib/db.ts");
  const db = getDb();
  t.after(async () => closeDb());
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(db);
  const ai = await import("../src/lib/ai.ts");
  const { applyDataRepair } = await import("../src/lib/data-repair.ts");

  const ENTITY = "Entity 1";
  const OTHER = "Entity 2";

  // Folders and nesting, with cycle protection.
  const folder = await drive.createDriveFolder(db, ENTITY, { name: "Contracts", createdBy: "Tester" });
  const child = await drive.createDriveFolder(db, ENTITY, { parentId: folder.id, name: "2027", createdBy: "Tester" });
  assert.equal(await drive.driveFolderMoveCreatesCycle(db, ENTITY, folder.id, child.id), true);
  assert.deepEqual((await drive.driveFolderPath(db, ENTITY, child.id)).map((f) => f.name), ["Contracts", "2027"]);
  assert.equal(await drive.getDriveFolder(db, OTHER, folder.id), null, "folders never cross businesses");

  // File, version, link, search, quota meter.
  const file = await drive.createDriveFile(db, ENTITY, {
    folderId: child.id,
    name: "Signed agreement.pdf",
    storageName: drive.driveStorageName("dfile-test1", 1, "Signed agreement.pdf"),
    contentType: "application/pdf",
    sizeBytes: 2048,
    ownerId: "user-1",
    ownerName: "Tester",
    linkKind: "client",
    linkId: "co-fixture",
    linkLabel: "Fixture Company",
  }, "dfile-test1");
  const v2 = await drive.addDriveFileVersion(db, ENTITY, file, {
    storageName: drive.driveStorageName(file.id, 2, file.name),
    contentType: "application/pdf",
    sizeBytes: 4096,
    uploadedBy: "Tester",
  });
  assert.equal(v2.currentVersion, 2);
  assert.equal((await drive.listDriveVersions(db, ENTITY, file.id)).length, 2);
  assert.equal(await drive.driveUsageBytes(db, ENTITY), 2048 + 4096, "every version meters");
  assert.equal((await drive.listDriveFiles(db, ENTITY, { search: "agreement" })).length, 1);
  assert.equal((await drive.listDriveFiles(db, ENTITY, { linkKind: "client", linkId: "co-fixture" })).length, 1);
  assert.equal(await drive.getDriveFile(db, OTHER, file.id), null, "files never cross businesses");

  // Share link: token resolves, revoke and expiry refuse.
  const { share, token } = await drive.createDriveShare(db, ENTITY, v2, { days: 7, createdBy: "Tester" });
  const resolved = await drive.resolveDriveShare(db, token);
  assert.equal(resolved?.file.id, file.id);
  assert.equal(await drive.resolveDriveShare(db, token + "x"), null);
  assert.equal(await drive.revokeDriveShare(db, ENTITY, file.id, share.id, "Tester"), true);
  assert.equal(await drive.resolveDriveShare(db, token), null, "revoked link refuses");
  const stored = await db.prepare("SELECT token_hash FROM drive_shares WHERE id = ?").get(share.id);
  assert.notEqual(stored.token_hash, token, "only the hash is stored");

  // Trash, restore, purge, audit log.
  await drive.updateDriveFile(db, ENTITY, file.id, { trashed: true }, "Tester");
  assert.equal((await drive.listDriveFiles(db, ENTITY, { trashed: true })).length, 1);
  await drive.updateDriveFile(db, ENTITY, file.id, { trashed: false }, "Tester");
  assert.equal((await drive.listDriveFiles(db, ENTITY, { folderId: child.id })).length, 1);
  await drive.updateDriveFile(db, ENTITY, file.id, { trashed: true }, "Tester");
  const purgedNames = await drive.purgeDriveFile(db, ENTITY, file.id, "Tester");
  assert.equal(purgedNames.length, 2, "purge returns every version object");
  assert.equal(await drive.driveUsageBytes(db, ENTITY), 0);
  const actions = (await drive.listDriveEvents(db, ENTITY, 50)).map((e) => e.action);
  for (const expected of ["folder-created", "uploaded", "version-uploaded", "shared", "share-revoked", "trashed", "restored", "purged"]) {
    assert.ok(actions.includes(expected), "audit log records " + expected);
  }

  // Widget toggle round-trips through AI settings.
  assert.equal((await ai.getSettings(db, ENTITY)).chatWidgetEnabled, true, "widget on by default");
  await ai.saveSettings(db, ENTITY, { chatWidgetEnabled: false });
  assert.equal((await ai.getSettings(db, ENTITY)).chatWidgetEnabled, false);
  await ai.saveSettings(db, ENTITY, { chatWidgetEnabled: true });
  assert.equal((await ai.getSettings(db, ENTITY)).chatWidgetEnabled, true);

  // Brendan-shape fixture: 6 projects, 50 tasks survive Doctor.
  const put = (key, row) =>
    db.prepare("INSERT INTO seed_rows (db_key,id,cells,position) VALUES (?,?,?,900) ON CONFLICT (db_key,id) DO UPDATE SET cells=excluded.cells")
      .run(key, row[0], JSON.stringify(row));
  const tag = "Entity 6";
  await db.prepare("DELETE FROM seed_rows WHERE db_key='users:entities'").run();
  await put("users:entities", ["ent6", tag, "Actus ERP", "", "USD", "", "", "Active"]);
  await put("users:entities", ["ent8", "Entity 8", "Demo Company", "", "USD", "", "", "Demo"]);
  for (let i = 0; i < 6; i++) await put("projects:projects", ["collect" + i, "Phase " + i, "", "Planning", "2027-01-31", "", "", 500, tag]);
  for (let i = 0; i < 50; i++) await put("projects:tasks", ["collecttask" + i, "Next step " + i, "Planning", "2027-01-15", "High", "Owner", tag]);
  const snapshot = async () =>
    JSON.stringify(
      await db.prepare("SELECT * FROM seed_rows WHERE db_key IN ('projects:projects','projects:tasks') AND cells LIKE '%Entity 6%' ORDER BY id").all()
    );
  const before = await snapshot();
  assert.equal(JSON.parse(before).length, 56, "6 projects and 50 tasks in fixture");

  // Doctor: named preview, repair, second preview empty.
  const preview = await applyDataRepair(db, { dryRun: true });
  assert.ok(Array.isArray(preview.items) || typeof preview.changed === "boolean");
  if (preview.changed) {
    const repaired = await applyDataRepair(db, { previewToken: preview.previewToken });
    assert.deepEqual(repaired.remaining, [], "second preview empty after repair");
  }
  const second = await applyDataRepair(db, { dryRun: true });
  assert.equal(second.changed, false, "Doctor second preview empty");
  assert.equal(await snapshot(), before, "6 projects and 50 tasks preserved");
});
