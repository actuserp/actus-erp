// Backup recovery rehearsal (Batch A P0, Dec 14, 2026).
//
// Restores a backup into a BLANK project database and verifies the
// result: counts, journal balance, attachment links, identities to
// recreate, and keys to re-enter. Recovery time is recorded.
//
//   ACTUS_REHEARSAL_DATABASE_URL=postgresql://.../blank \
//     node scripts/recovery-rehearsal.mjs --backup backup.json \
//       --confirm-blank --expected-target <host:port/db> \
//       [--kind internal-rehearsal|stranger-self-hosted] \
//       [--env-label <label>] [--uploads-dir path/to/copied/uploads] \
//       [--passphrase-env ACTUS_BACKUP_PASSPHRASE] [--out report.json]
//
// Safety (C03): refuses when the rehearsal target is the live
// database (compared by host, port, and database name, so a
// different password cannot disguise it), refuses on a wrong
// --expected-target, refuses without --confirm-blank, and refuses
// when the target already holds seeded rows. The report labels
// which proof ran: an internal rehearsal is not a stranger proof.
// Migrations must already be applied to the blank project
// (npm run db:migrate against it). Never touches the live database,
// and never reseeds: restore into the blank target is the only write.

import fs from "node:fs";
import { register } from "node:module";

register("../tests/ts-resolve-hooks.mjs", import.meta.url);
register("../tests/ts-alias-hooks.mjs", import.meta.url);

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const backupPath = opt("--backup");
const uploadsDir = opt("--uploads-dir");
const outPath = opt("--out") || "recovery-rehearsal-report.json";
const passphraseEnv = opt("--passphrase-env");
const expectedTarget = opt("--expected-target");
const rehearsalKind = opt("--kind") || "internal-rehearsal";
const envLabel = opt("--env-label") || "";
if (!["internal-rehearsal", "stranger-self-hosted"].includes(rehearsalKind)) {
  console.error("Refusing: --kind must be internal-rehearsal or stranger-self-hosted.");
  process.exit(2);
}

if (!backupPath) {
  console.error("Usage: node scripts/recovery-rehearsal.mjs --backup <file> --confirm-blank [--uploads-dir <dir>]");
  process.exit(2);
}
if (!args.includes("--confirm-blank")) {
  console.error("Refusing: pass --confirm-blank to confirm the target is a blank project, not a live install.");
  process.exit(2);
}
const target = process.env.ACTUS_REHEARSAL_DATABASE_URL;
if (!target) {
  console.error("Refusing: set ACTUS_REHEARSAL_DATABASE_URL to the blank project database.");
  process.exit(2);
}
{
  const { checkDatabaseTarget } = await import("./env-loader.mjs");
  const check = checkDatabaseTarget({
    databaseUrl: target,
    expectedTarget,
    liveDatabaseUrl: process.env.DATABASE_URL,
  });
  if (!check.ok) {
    console.error(check.reason);
    process.exit(2);
  }
  console.log("Rehearsal target: " + check.target + " (" + rehearsalKind + ").");
}

const startedAt = new Date();
const raw = JSON.parse(fs.readFileSync(backupPath, "utf8"));

process.env.DATABASE_URL = target;
const { getDb, closeDb } = await import("../src/lib/db.ts");
const backup = await import("../src/lib/backup.ts");
const rehearsal = await import("../src/lib/recovery-rehearsal.ts");

let data = raw;
if (backup.isEncryptedBackup(raw)) {
  const passphrase = passphraseEnv ? process.env[passphraseEnv] : "";
  if (!passphrase) {
    console.error("Encrypted backup: pass --passphrase-env <VAR> naming the env var that holds the passphrase.");
    process.exit(2);
  }
  const decrypted = backup.decryptBackup(raw, passphrase);
  if (!decrypted.ok) {
    console.error(decrypted.error);
    process.exit(1);
  }
  data = decrypted.data;
}
const checked = backup.validateBackup(data);
if (!checked.ok) {
  console.error("Not a valid Actus backup: " + checked.errors.join("; "));
  process.exit(1);
}

const db = getDb();
const existing = await db.prepare("SELECT COUNT(*) AS c FROM seed_rows").get().catch(() => null);
if (!existing) {
  console.error("Target has no seed_rows table. Apply migrations to the blank project first (npm run db:migrate).");
  await closeDb();
  process.exit(1);
}
if (Number(existing.c) > 0) {
  console.error(`Refusing: target already holds ${existing.c} seeded rows. A rehearsal needs a blank project.`);
  await closeDb();
  process.exit(1);
}

const manifestPath=opt("--storage-manifest");
const required = [
  ...rehearsal.attachmentLinksInBackup(checked.data).map(name=>({name})),
  ...(checked.data.tables.drive_file_versions??[]).map(r=>({name:r.storage_name,size:r.size_bytes})),
];
let storage=null;
if(required.length || manifestPath || opt("--storage-digest")){
  try {
    const {verifyStorage}=await import("./verify-storage.mjs");
    storage=await verifyStorage(uploadsDir,manifestPath && JSON.parse(fs.readFileSync(manifestPath,"utf8")),opt("--storage-digest"),required);
  } catch {
    console.error("Storage verification failed before restore. Check --uploads-dir, --storage-manifest and the independent --storage-digest.");
    await closeDb();
    process.exit(1);
  }
}
await backup.restoreBackup(db, checked.data, true);
const available = required.map(r=>r.name);
const report = await rehearsal.verifyRehearsal(db, checked.data, available, startedAt, {
  kind: rehearsalKind,
  label: envLabel,
  databaseUrl: target,
});
Object.assign(report,{storage});
await rehearsal.recordRehearsal(db, report);
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n");
console.log(`Recovery rehearsal ${report.status} in ${report.durationMs}ms. Report: ${outPath}`);
console.log(`Environment: ${report.environment.label}; ${report.environment.kindLabel}; target ${report.environment.target}.`);
console.log(`Counts match: ${report.countsMatch}; checksums match: ${report.comparison?.checksumMatch}; permissions match: ${report.comparison?.permissionsMatch}; books match: ${report.comparison?.booksMatch}; journal ${report.journalDebit} = ${report.journalCredit}; attachments ${report.attachmentLinks.length} link(s), ${report.missingAttachments.length} missing.`);
console.log("Identities to recreate in Supabase Auth: " + (report.identities.join(", ") || "none"));
console.log("Keys to re-enter: " + report.keysToReenter.join("; "));
for (const problem of report.problems) console.log("PROBLEM: " + problem);
await closeDb();
process.exit(report.status === "passed" ? 0 : 1);
