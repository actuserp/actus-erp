// B00 baseline inventory (Dec 16, 2026).
//
// Records the precise build being compared before any slice work:
// version metadata, file inventory with hashes for key files,
// seed/migration/test counts, and anything that must never ship
// (secret files, private seed data, local build artifacts).
//
// Guard: this is a test-only tool. It refuses a production URL
// and refuses an unmarked shared database, so a baseline run can
// never point at the live install or a database other work shares.
// Disposable targets only: a loopback/*.test URL, and a database
// whose name marks it test/scratch/baseline/fixture/disposable
// (a remote one also needs ACTUS_BASELINE_DISPOSABLE_MARKER set to
// the exact database name).
//
// Usage:
//   node scripts/baseline-inventory.mjs [--root <dir>] [--out <file>]
//     [--url <base-url>] [--database-url <url>]
// Environment equivalents: ACTUS_BASELINE_URL,
// ACTUS_BASELINE_DATABASE_URL, ACTUS_BASELINE_DISPOSABLE_MARKER.
// Prints the report as JSON (and writes it with --out). Exit 2
// when the guard refuses the target; nothing is contacted either
// way, the guard runs before any inventory work.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DISPOSABLE_DB = /(test|scratch|baseline|fixture|disposable)/i;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|::1|\[::1\])$/i;

function isLocalOrTestHost(hostname) {
  return LOCAL_HOST.test(hostname) || hostname.endsWith(".test") || hostname.endsWith(".local");
}

/**
 * Refuse production URLs and unmarked shared databases.
 * Returns { baseUrl, database } describing the accepted target
 * (database name and host only, never credentials).
 */
export function assertSafeBaselineTarget({ baseUrl = "", databaseUrl = "", marker = "" } = {}) {
  const accepted = { baseUrl: null, database: null };
  if (baseUrl) {
    let url;
    try { url = new URL(baseUrl); } catch { throw new Error(`Refusing baseline target: "${baseUrl}" is not a valid URL.`); }
    if (!isLocalOrTestHost(url.hostname)) {
      throw new Error(
        `Refusing production URL "${url.origin}": baseline runs only against a loopback or .test address. ` +
        "Point --url at a disposable local instance."
      );
    }
    accepted.baseUrl = url.origin;
  }
  if (databaseUrl) {
    let url;
    try { url = new URL(databaseUrl); } catch { throw new Error("Refusing baseline target: the database URL is not valid."); }
    const dbName = decodeURIComponent(url.pathname.replace(/^\//, ""));
    if (!dbName || !DISPOSABLE_DB.test(dbName)) {
      throw new Error(
        `Refusing unmarked shared database "${dbName || "(none)"}": the database name must mark it disposable ` +
        "(contain test, scratch, baseline, fixture, or disposable). Create a scratch database for the baseline."
      );
    }
    if (!isLocalOrTestHost(url.hostname) && marker !== dbName) {
      throw new Error(
        `Refusing shared database "${dbName}" on remote host "${url.hostname}": set ` +
        `ACTUS_BASELINE_DISPOSABLE_MARKER=${dbName} to prove this exact database is disposable.`
      );
    }
    accepted.database = { name: dbName, host: url.hostname, disposable: true };
  }
  return accepted;
}

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", ".vercel"]);
const SECRET_FILE = /(^|\/)(\.env(\..*)?|.*\.(pem|key)|id_rsa.*)$/i;
const KEY_FILES = [
  "package.json", "seed-data/seed.json", "seed-data/crm.json",
  "scripts/run-tests.mjs", "scripts/doctor.mjs", "src/lib/version.json",
];

function walk(root, dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) { out.skippedDirs.push(path.relative(root, path.join(dir, entry.name))); continue; }
      walk(root, path.join(dir, entry.name), out);
    } else if (entry.isFile()) {
      out.files.push(path.relative(root, path.join(dir, entry.name)).split(path.sep).join("/"));
    }
  }
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { return null; }
}

/**
 * Build the baseline report for an unpacked artifact/checkout.
 * Pure file reads; contacts nothing.
 */
export function buildBaselineInventory(root, target = {}) {
  const absRoot = path.resolve(root);
  const found = { files: [], skippedDirs: [] };
  walk(absRoot, absRoot, found);
  const files = found.files.sort();

  const byExtension = {};
  for (const f of files) {
    const ext = path.posix.extname(f) || "(none)";
    byExtension[ext] = (byExtension[ext] || 0) + 1;
  }
  const secretFiles = files.filter((f) => SECRET_FILE.test(f) && !f.endsWith(".env.example"));
  const privateSeed = files.filter((f) => f.startsWith("seed-data-private/"));
  // Build artifacts are recorded, never silently skipped: a .next
  // or node_modules directory anywhere in the tree (the walk does
  // not descend into it, so the inventory stays usable) is listed
  // here and makes the report not clean. Files under such a
  // directory, if any slipped past the walk, count too.
  const artifactDirs = found.skippedDirs
    .map((d) => d.split(path.sep).join("/"))
    .filter((d) => [".next", "node_modules"].includes(d.split("/").pop()));
  const buildArtifacts = [...new Set([
    ...artifactDirs.map((d) => d + "/"),
    ...files.filter((f) => f.startsWith(".next/") || f.includes("/node_modules/") || f.startsWith("node_modules/")),
  ])].sort();

  const pkg = readJson(path.join(absRoot, "package.json")) || {};
  const version = readJson(path.join(absRoot, "src/lib/version.json"));
  const seed = readJson(path.join(absRoot, "seed-data/seed.json")) || {};
  const seedTables = Object.entries(seed).map(([key, t]) => ({
    key, rows: Array.isArray(t?.rows) ? t.rows.length : 0,
  }));
  const migrations = files.filter((f) => /^supabase\/migrations\/.*\.sql$/.test(f));
  const tests = files.filter((f) => /^tests\/.*\.test\.mjs$/.test(f));

  const keyFileHashes = {};
  for (const rel of KEY_FILES) {
    const abs = path.join(absRoot, rel);
    if (fs.existsSync(abs)) keyFileHashes[rel] = sha256(abs);
  }

  return {
    report: "actus-baseline-inventory",
    version: 1,
    generatedAt: new Date().toISOString(),
    target,
    build: {
      name: pkg.name || null,
      packageVersion: pkg.version || null,
      commit: version?.commit || null,
      versionFile: version ? "src/lib/version.json" : null,
      node: process.version,
    },
    inventory: {
      fileCount: files.length,
      byExtension,
      skippedDirs: found.skippedDirs.sort(),
      secretFiles,
      privateSeedFiles: privateSeed,
      buildArtifacts,
      keyFileHashes,
    },
    data: {
      seedTables: seedTables.length,
      seedRows: seedTables.reduce((n, t) => n + t.rows, 0),
      entities: (seed["users:entities"]?.rows || []).map((r) => ({ tag: r[1], legalName: r[2], status: r[8] })),
      migrations: migrations.length,
      latestMigration: migrations[migrations.length - 1] || null,
      testFiles: tests.length,
    },
    // B00 acceptance data: skips and expected failures are named,
    // never silently absorbed into a green count.
    skips: [],
    expectedFailures: [],
    clean: secretFiles.length === 0 && privateSeed.length === 0 && buildArtifacts.length === 0,
  };
}

export function parseBaselineArgs(argv, env = process.env) {
  const opts = {
    root: path.join(path.dirname(fileURLToPath(import.meta.url)), ".."),
    out: "",
    baseUrl: env.ACTUS_BASELINE_URL || "",
    databaseUrl: env.ACTUS_BASELINE_DATABASE_URL || "",
    marker: env.ACTUS_BASELINE_DISPOSABLE_MARKER || "",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") opts.root = argv[++i] || opts.root;
    else if (arg === "--out") opts.out = argv[++i] || "";
    else if (arg === "--url") opts.baseUrl = argv[++i] || "";
    else if (arg === "--database-url") opts.databaseUrl = argv[++i] || "";
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`Unknown argument "${arg}". See --help.`);
  }
  return opts;
}

const HELP = `Usage: node scripts/baseline-inventory.mjs [--root <dir>] [--out <file>]
  [--url <loopback-or-.test-url>] [--database-url <disposable-db-url>]

Refuses production URLs and unmarked shared databases. Prints the
baseline report as JSON.`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseBaselineArgs(process.argv.slice(2));
    if (opts.help) { console.log(HELP); process.exit(0); }
    const target = assertSafeBaselineTarget(opts);
    const report = buildBaselineInventory(opts.root, target);
    const json = JSON.stringify(report, null, 2) + "\n";
    if (opts.out) fs.writeFileSync(opts.out, json);
    process.stdout.write(json);
    if (!report.clean) process.exit(1);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
