// Release gate (A priority 02, Dec 20, 2026).
//
// One required step a release must pass for one exact SHA, beyond a
// green CI run: flat archive inventory with zero seed-data-private
// paths, generated version.json bound to the SHA, the read-only
// 6/50 fixture gate with financial anchors, and a terminal clean
// review state for the same head. With --full it also runs
// npm run typecheck (skipLibCheck false, per package.json),
// npm run build, and npm test in order, stopping at the first
// failure. The workflow file is deliberately not edited here; CI
// adds this script as a step, for example:
//
//   node scripts/release-gate.mjs --sha "$GITHUB_SHA" --full \
//     --review-json review-state.json --fixture-json fixture.json
//
// review-state.json: { headSha, reviewedSha, terminal,
//   unresolvedFindings } from the forge at merge time, requeried
//   after merge. fixture.json: { first, second } snapshots in the
//   FixtureSnapshot shape from src/lib/release-gate.ts, taken from
//   generated fixture data only, never a live or demo install.
// Without --sha/--review-json/--fixture-json those checks fail
// closed and say what is missing; they never pass by omission.
// Exit 0 only when every check passes. Prints one JSON report.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { register } from "node:module";
import { fileURLToPath } from "node:url";

register("../tests/ts-resolve-hooks.mjs", import.meta.url);
register("../tests/ts-alias-hooks.mjs", import.meta.url);
const gate = await import("../src/lib/release-gate.ts");

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
function argValue(name) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}
const packing = args.includes("--pack");
function git(...args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error("A verified git checkout is required to pack");
  return r.stdout.trim();
}
const sha = packing ? git("rev-parse", "HEAD") : argValue("--sha") || process.env.GITHUB_SHA || null;
if (packing && git("status", "--porcelain")) throw new Error("Pack from a clean checkout with evidence files outside the tree");
const full = args.includes("--full");

const SKIP_DIRS = new Set(["node_modules", ".next", ".git", ".vercel", "data"]);
function inventory(dir, prefix = "") {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      // A local private bundle is listed so the gate refuses it:
      // packaging must prove it ships zero of these paths.
      out.push(...inventory(path.join(dir, entry.name), rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

let paths;
const pathsFile = argValue("--paths");
if (packing) {
  paths = [...new Set([...git("ls-files", "-z").split("\0").filter(Boolean), ...inventory(root)])];
} else if (pathsFile) {
  paths = fs.readFileSync(pathsFile, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
} else {
  paths = inventory(root);
}

const reports = [gate.evaluateArchiveInventory(paths)];

const fixtureFile = argValue("--fixture-json") || process.env.ACTUS_FIXTURE_JSON;
if (fixtureFile) {
  const fixture = JSON.parse(fs.readFileSync(fixtureFile, "utf8"));
  if (packing && fixture.headSha !== sha) throw new Error("Fixture evidence must name the checkout SHA");
  reports.push(gate.evaluateFixtureGate(fixture.first, fixture.second));
} else {
  reports.push({
    ok: false,
    checks: [{ id: "fixture-gate", ok: false, detail: "no --fixture-json supplied; 6/50 fixture evidence is required" }],
  });
}

const reviewFile = argValue("--review-json") || process.env.ACTUS_REVIEW_JSON;
if (reviewFile) {
  const review = JSON.parse(fs.readFileSync(reviewFile, "utf8"));
  if (packing && review.headSha !== sha) throw new Error("Review evidence must name the checkout SHA");
  reports.push(gate.evaluateReviewState({ ...review, headSha: sha }));
} else {
  reports.push({
    ok: false,
    checks: [{ id: "review-terminal-clean", ok: false, detail: "no --review-json supplied; terminal clean review state is required" }],
  });
}

// Resolve npm's CLI entry point and run it with this Node binary.
// On Windows `npm` is a .cmd shim, which spawnSync cannot launch
// without a shell (ENOENT/EINVAL), so spawning "npm" directly never
// ran the gate there. npm_execpath is set when this script itself
// was started through npm; otherwise npm ships beside Node
// (node_modules/npm on Windows, ../lib/node_modules/npm on POSIX).
function resolveNpmCli() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    process.env.npm_execpath,
    path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  // PATH fallback for installs where npm does not sit beside Node:
  // on Windows the npm.cmd shim's directory holds
  // node_modules/npm/bin/npm-cli.js; on POSIX the npm entry is
  // usually a symlink straight to npm-cli.js.
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    candidates.push(path.join(dir, "node_modules", "npm", "bin", "npm-cli.js"));
    try {
      const real = fs.realpathSync(path.join(dir, "npm"));
      if (path.basename(real) === "npm-cli.js") candidates.push(real);
    } catch {
      // No npm entry in this PATH directory.
    }
  }
  for (const candidate of candidates) {
    if (candidate && candidate.endsWith(".js") && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const commandChecks = [];
if (full && reports.every(r => r.ok)) {
  const npmCli = resolveNpmCli();
  for (const [id, cmd] of [
    ["typecheck-full-lib", ["run", "typecheck"]],
    ["build", ["run", "build"]],
    ["test", ["test"]],
  ]) {
    if (!npmCli) {
      commandChecks.push({
        id,
        ok: false,
        detail: `npm ${cmd.join(" ")} not run: could not resolve npm-cli.js beside ${process.execPath}, from npm_execpath, or on PATH`,
      });
      break;
    }
    const run = spawnSync(process.execPath, [npmCli, ...cmd], { cwd: root, stdio: "inherit" });
    // A spawn failure (run.error) leaves run.status null; report the
    // error itself instead of a bare "exited null".
    const detail = run.error
      ? `npm ${cmd.join(" ")} failed to spawn (${process.execPath} ${npmCli}): ${run.error.code ? run.error.code + " " : ""}${run.error.message}`
      : run.status === 0
        ? `npm ${cmd.join(" ")} passed`
        : `npm ${cmd.join(" ")} exited ${run.status}${run.signal ? " (signal " + run.signal + ")" : ""}`;
    commandChecks.push({ id, ok: !run.error && run.status === 0, detail });
    if (run.error || run.status !== 0) break;
  }
}

// Version binding is read only now, after --full commands
// (typecheck/build) have generated src/lib/version.json through
// scripts/write-version.mjs; on a fresh checkout the ignored file
// does not exist before those steps, and an existing file is
// replaced by them, so an earlier read would judge a stale or
// missing artifact instead of the release artifact.
let versionCommit = null;
try {
  versionCommit = JSON.parse(fs.readFileSync(path.join(root, "src/lib/version.json"), "utf8")).commit ?? null;
} catch {
  versionCommit = null;
}
reports.push(gate.evaluateVersionBinding({ expectedSha: sha, versionCommit }));

if (packing && (git("rev-parse", "HEAD") !== sha || git("status", "--porcelain"))) throw new Error("Checkout changed during packaging");
const combined = gate.combineGateReports([...reports, { ok: commandChecks.every((c) => c.ok), checks: commandChecks }]);
console.log(JSON.stringify({ sha, inventoryFiles: paths.length, ...combined }, null, 2));
process.exit(combined.ok ? 0 : 1);
