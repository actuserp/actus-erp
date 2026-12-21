// `npm test` for Actus. Runs, in order:
//   1. node scripts/write-version.mjs — regenerates src/lib/version.json so
//      the version-pill test is meaningful on a fresh checkout (the file is
//      generated and gitignored; in CI the build step already did this).
//   2. node --test tests/*.test.mjs — the node:test suite (no framework, no new deps).
//      The database-backed test files create their own scratch Postgres
//      databases (or use an in-memory mock adapter when no Postgres is
//      reachable); see tests/test-db.mjs.
//   3. node scripts/check-accounting.mjs — verifies the seeded books in
//      seed-data/seed.json. Pure file check, no server needed.
//   4. The MCP smoke tests (scripts/check-mcp.mjs, scripts/check-mcp-write.mjs)
//      and the HTTP end-to-end smoke run (scripts/check-smoke.mjs)
//      against a scratch server on a non-default port (3101), pointed at a
//      scratch Postgres database, so the repo's real database is never touched.
//
// How the scratch server works: the app talks to Postgres
// (src/lib/db.ts, DATABASE_URL), so the runner creates a scratch
// database on the reachable Postgres (ACTUS_TEST_DATABASE_URL,
// DATABASE_URL, then localhost:54322 for `supabase start` and
// localhost:5432 for a plain local Postgres), applies the migrations,
// seeds it from seed-data/ (the same seed the app uses on a fresh
// install), and starts `next start` with cwd set to the repo root and
// DATABASE_URL pointed at the scratch database. There is no scratch
// directory and no symlinked data/ anymore: the old SQLite-era
// scratch dir (a symlinked copy of the repo with an empty data/
// directory for data/actus.db) is gone, along with the Windows
// junction cleanup failures it caused. The scratch database is
// dropped after a passing run; on failure it is kept and its name
// printed, so the leftover database and server log can be inspected.
//
// Step 4 runs whenever a Postgres is reachable. The MCP read checks
// and the HTTP smoke run need only the database; the MCP write check
// uploads media, which needs Supabase Storage, so without a
// service-role key and Supabase URL (process env or .env.local) it
// runs with ACTUS_SKIP_MEDIA=1 and only its media-upload check is
// skipped, with a named note. Without any Postgres the whole step
// prints a SKIP note and `npm test` still passes; the skipped checks
// are named in the output so nobody mistakes a skip for a pass.
//
// CI sets ACTUS_REQUIRE_POSTGRES=1 (see .github/workflows/ci.yml):
// the runner then refuses to run at all when no live Postgres is
// reachable (scripts/require-postgres.mjs), so a green CI run means
// the database-backed tests ran, not skipped.
//
// The server is `next start`, so a production build must exist. If
// .next/BUILD_ID is missing (fresh checkout, no build yet), the runner
// builds first with `npm run build` — in CI the build step already ran,
// so this never triggers there.
//
// Usage: npm test
//   ACTUS_TEST_PORT=3102 npm test   — use a different port if 3101 is busy
//   ACTUS_TEST_DATABASE_URL=postgresql://... npm test — point the scratch
//     database at a different Postgres
// Exits non-zero if any step fails.
//
// Implementation note: child steps run via spawn(), not execFile() —
// execFile with stdio "inherit" silently swallowed child output in this
// environment (Dec 8, 2026); spawn streams it correctly.
import { spawn, execSync } from "node:child_process";
import { register } from "node:module";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyMigrations, createScratchDb, findLivePostgres, scratchDbUrl } from "../tests/test-db.mjs";
import { redactDatabaseUrls } from "./redact-database-url.mjs";

// TypeScript sources use extensionless relative imports; the test
// resolve hook maps those to .ts files so seedDatabase can be
// imported directly (same pattern as scripts/seed.mjs).
register("../tests/ts-resolve-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// Widget signing needs a dedicated key (audit F47) and there is no
// shared fallback. Tests use a throwaway key generated per run,
// never persisted, unless the caller already set one.
if (!process.env.ACTUS_WIDGET_SIGNING_SECRET) {
  process.env.ACTUS_WIDGET_SIGNING_SECRET = crypto.randomBytes(32).toString("hex");
}
const PORT = Number(process.env.ACTUS_TEST_PORT ?? 3101);
const BASE = `http://localhost:${PORT}`;

let failed = false;

function step(name) {
  console.log(`\n=== ${name} ===`);
}

// Run a command with output streamed to this process's stdio.
// Rejects with the exit code on failure.
function runCmd(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    // Pipe child output through the redactor: a failing child can
    // print a database URL with its password (audit Batch 1).
    const child = spawn(cmd, args, { ...opts, stdio: ["inherit", "pipe", "pipe"] });
    const forward = (stream, write) => {
      let buffer = "";
      stream.on("data", (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) write(redactDatabaseUrls(line) + "\n");
      });
      stream.on("end", () => {
        if (buffer) write(redactDatabaseUrls(buffer));
      });
    };
    forward(child.stdout, (t) => process.stdout.write(t));
    forward(child.stderr, (t) => process.stderr.write(t));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(redactDatabaseUrls(`${cmd} ${args.join(" ")} exited with code ${code}`)));
    });
  });
}

function runNode(script, env = {}) {
  return runCmd(process.execPath, [script], {
    cwd: root,
    env: { ...process.env, ...env },
  });
}

async function runOrFail(label, fn) {
  try {
    await fn();
  } catch (err) {
    failed = true;
    console.error(`\nFAILED: ${label}: ${redactDatabaseUrls(err.message)}`);
  }
}

async function portIsFree() {
  try {
    await fetch(BASE + "/api/saved-searches", { signal: AbortSignal.timeout(2000) });
    return false; // something answered: the port is taken
  } catch {
    return true;
  }
}

// Read the flat KEY=VALUE pairs out of .env.local (if it exists), so
// the runner can tell whether the server will have Supabase Storage
// configured. Only the presence of a key is checked, never its value.
function envFileVars() {
  const vars = {};
  const file = path.join(root, ".env.local");
  if (!fs.existsSync(file)) return vars;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return vars;
}

// True when the scratch server will have Supabase Storage: a
// service-role key and a Supabase URL in the process env or .env.local.
function storageConfigured() {
  const fileVars = envFileVars();
  const hasKey = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY ?? fileVars.SUPABASE_SERVICE_ROLE_KEY);
  const hasUrl = Boolean(
    process.env.SUPABASE_URL ??
      process.env.NEXT_PUBLIC_SUPABASE_URL ??
      fileVars.SUPABASE_URL ??
      fileVars.NEXT_PUBLIC_SUPABASE_URL
  );
  return hasKey && hasUrl;
}

function waitForServer(child, logPath, timeoutMs = 90000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(async () => {
      if (child.exitCode !== null) {
        clearInterval(timer);
        reject(new Error(`server exited early (code ${child.exitCode}); see ${logPath}`));
        return;
      }
      try {
        const res = await fetch(BASE + "/api/saved-searches", { signal: AbortSignal.timeout(5000) });
        if (res.ok || res.status < 500) {
          clearInterval(timer);
          resolve();
          return;
        }
      } catch {
        // Not up yet.
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`server did not answer within ${timeoutMs / 1000}s; see ${logPath}`));
      }
    }, 500);
  });
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  const exited = await Promise.race([
    new Promise((r) => child.once("exit", () => r(true))),
    new Promise((r) => setTimeout(() => r(false), 5000)),
  ]);
  if (!exited) child.kill("SIGKILL");
}

function printLogTail(logPath, lines = 40) {
  try {
    const all = fs.readFileSync(logPath, "utf8").trimEnd().split("\n");
    console.error(`--- server log (${logPath}), last ${lines} lines ---`);
    console.error(redactDatabaseUrls(all.slice(-lines).join("\n")));
  } catch {
    // No log to show.
  }
}

// ---- 0. Postgres requirement (CI only) ------------------------------------
// With ACTUS_REQUIRE_POSTGRES=1 (set by the CI workflow), refuse to run
// at all when no live Postgres is reachable: a green run must mean the
// database-backed tests ran, not that they silently skipped. Locally the
// flag is unset and the live tests skip with a named note instead.
if (process.env.ACTUS_REQUIRE_POSTGRES === "1") {
  step("0/4  require a reachable Postgres (ACTUS_REQUIRE_POSTGRES=1)");
  try {
    await runNode(path.join(root, "scripts", "require-postgres.mjs"));
  } catch (err) {
    console.error(`\nnpm test: FAILED — ${redactDatabaseUrls(err.message)}`);
    process.exit(1);
  }
}

// ---- 1. Version pill ------------------------------------------------------
step("1/4  regenerate version pill (scripts/write-version.mjs)");
await runOrFail("write-version", () => runNode(path.join(root, "scripts", "write-version.mjs")));

// Strict typecheck is mandatory in CI (npm test) even though the
// workflow's bare tsc step uses tsconfig skipLibCheck: true and
// workflow files cannot be edited via API. Same commands as
// `npm run typecheck` minus write-version (done above).
step("1b/4 strict typecheck (next typegen + tsc --skipLibCheck false)");
await runOrFail("typecheck", async () => {
  await runCmd(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "typegen"], { cwd: root });
  await runCmd(process.execPath, [path.join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "--skipLibCheck", "false"], { cwd: root });
});

// ---- 2. node:test suite ----------------------------------------------------
step("2/4  unit + regression tests (node --test tests/*.test.mjs)");
await runOrFail("node --test", () =>
  runCmd(process.execPath, ["--test", "tests/*.test.mjs"], { cwd: root })
);

// ---- 3. Accounting check (no server) ---------------------------------------
step("3/4  accounting check (seed-data/seed.json, no server)");
await runOrFail("check-accounting", () =>
  runNode(path.join(root, "scripts", "check-accounting.mjs"))
);

// ---- 4. MCP + HTTP smoke checks against a scratch server ---------------
step(`4/4  MCP and HTTP smoke checks against a scratch server on port ${PORT}`);
let server = null;
let scratchDb = null;
let scratchAdmin = null;
let scratchAdminUrl = null;
let logPath = null;
try {
  if (!(await portIsFree())) {
    throw new Error(`port ${PORT} is already in use; stop whatever is on it or set ACTUS_TEST_PORT`);
  }
  if (!fs.existsSync(path.join(root, ".next", "BUILD_ID"))) {
    console.log("No production build found (.next/BUILD_ID missing); building first with `npm run build`.");
    execSync("npm run build", { cwd: root, stdio: "inherit" });
  }
  // The write smoke test uploads media to Supabase Storage, so this
  // stage needs the full local stack. Without a reachable Postgres,
  // or without Storage configured, skip it with a named note instead
  // of failing on an environment the checks cannot run in.
  const found = await findLivePostgres();
  if (!found) {
    console.log(
      "SKIPPED: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
        "localhost:54322, or localhost:5432. Start the local Supabase stack (`supabase start`) " +
        "or a local Postgres to run the MCP checks."
    );
  } else {
    // The MCP read checks and the HTTP smoke run need only the
    // database. The MCP write check uploads media, which needs
    // Supabase Storage; without it, it runs with ACTUS_SKIP_MEDIA=1
    // and only its media-upload check is skipped (named note below).
    const hasStorage = storageConfigured();
    if (!hasStorage) {
      console.log(
        "NOTE: no Supabase Storage configured for the scratch server " +
          "(SUPABASE_SERVICE_ROLE_KEY and a Supabase URL in the process env or .env.local). " +
          "The MCP write check runs with ACTUS_SKIP_MEDIA=1, so only its media-upload check is skipped; " +
          "set the keys to run it in full."
      );
    }
    scratchAdmin = found.admin;
    scratchAdminUrl = found.url;
    scratchDb = await createScratchDb(scratchAdmin, "actus_mcp_test");
    const scratchUrl = scratchDbUrl(scratchAdminUrl, scratchDb);
    await applyMigrations(scratchUrl, (msg) => console.log("scratch DB: " + msg));
    process.env.DATABASE_URL = scratchUrl;
    const { seedDatabase } = await import("../src/lib/seed.ts");
    const { getDb, closeDb } = await import("../src/lib/db.ts");
    await seedDatabase(getDb());
    // Batch A P0: MCP is off by default and reads need a company-bound
    // read token. The scratch install opts in explicitly, the same way
    // an owner would, and the read smoke gets that token.
    const { saveSettings } = await import("../src/lib/ai.ts");
    const { createMcpToken } = await import("../src/lib/website.ts");
    await saveSettings(getDb(), "Entity 1", { mcpEnabled: true });
    const readTok = await createMcpToken(getDb(), {
      name: "check-mcp read",
      scopes: ["read"],
      canPublish: false,
      entity: "Entity 1",
    });
    process.env.ACTUS_MCP_READ_TOKEN = readTok.token;
    await closeDb();
    console.log(`Scratch database ${scratchDb} migrated and seeded (dropped after a passing run).`);

    logPath = path.join(os.tmpdir(), `actus-test-server-${crypto.randomBytes(4).toString("hex")}.log`);
    const logFd = fs.openSync(logPath, "w");
    const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
    server = spawn(process.execPath, [nextBin, "start", "-p", String(PORT)], {
      cwd: root,
      stdio: ["ignore", logFd, logFd],
      env: { ...process.env, DATABASE_URL: scratchUrl },
    });
    console.log(`Scratch server log: ${logPath} (deleted after a passing run)`);
    try {
      await waitForServer(server, logPath);
      console.log(`Scratch server up on ${BASE} with a fresh seeded database.`);
    } catch (err) {
      printLogTail(logPath);
      throw err;
    }
    await runOrFail("check-mcp", () =>
      runNode(path.join(root, "scripts", "check-mcp.mjs"), {
        ACTUS_URL: BASE,
        ACTUS_MCP_READ_TOKEN: process.env.ACTUS_MCP_READ_TOKEN,
        // The saved-search stamp check reads last_run from the scratch
        // database directly; the API list is session-gated.
        ACTUS_SCRATCH_DATABASE_URL: scratchUrl,
      })
    );
    await runOrFail("check-mcp-write", () =>
      runNode(path.join(root, "scripts", "check-mcp-write.mjs"), {
        ACTUS_URL: BASE,
        ...(hasStorage ? {} : { ACTUS_SKIP_MEDIA: "1" }),
      })
    );
    await runOrFail("check-smoke", () =>
      runNode(path.join(root, "scripts", "check-smoke.mjs"), { ACTUS_URL: BASE })
    );
  }
} catch (err) {
  failed = true;
  console.error(`\nFAILED: scratch MCP stage: ${redactDatabaseUrls(err.message)}`);
} finally {
  await stopServer(server);
  if (scratchDb && scratchAdmin) {
    if (failed) {
      console.error(`\nScratch database kept for inspection: ${scratchDb} on ${redactDatabaseUrls(scratchAdminUrl)}`);
    } else {
      await scratchAdmin.query(`DROP DATABASE IF EXISTS "${scratchDb}"`).catch(() => {});
    }
    await scratchAdmin.end();
  }
  if (logPath) {
    if (failed) {
      console.error(`Server log kept for inspection: ${logPath}`);
    } else {
      fs.rmSync(logPath, { force: true });
    }
  }
}

if (failed) {
  console.error("\nnpm test: FAILED");
  process.exit(1);
}
console.log("\nnpm test: all passed.");
