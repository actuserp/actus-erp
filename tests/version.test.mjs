// Version-pill provenance guard.
//
// Regression (Dec 8, 2026): a build that ran BEFORE the commit shipped a
// zip whose version pill read the previous commit (the first 6aecc2d zip
// read 90cd8b9). Process rule is commit-then-build, and this test guards
// the mechanism: src/lib/version.json (written by scripts/write-version.mjs
// at prebuild) must name the commit HEAD is actually on.
//
// The file is generated and gitignored, so `npm test` regenerates it first
// (scripts/run-tests.mjs runs write-version.mjs before node --test); in CI
// the build step already did. Running this file directly without a build
// fails with a message saying so, instead of a bare ENOENT.
//
// Env overrides (for testing the test itself, not for normal runs):
//   ACTUS_VERSION_PATH - version.json to read (default src/lib/version.json)
//   ACTUS_GIT_ROOT     - repo root to run git rev-parse in (default this repo)
import test from "node:test";
import assert from "node:assert/strict";
import { execSync, execFileSync } from "node:child_process";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const versionPath = process.env.ACTUS_VERSION_PATH ?? path.join(root, "src", "lib", "version.json");
const gitRoot = process.env.ACTUS_GIT_ROOT ?? root;

test("version pill commit matches git HEAD", () => {
  let head;
  try {
    head = execSync("git rev-parse --short HEAD", { cwd: gitRoot, encoding: "utf8" }).trim();
  } catch {
    test.skip("not a git checkout, nothing to compare against");
    return;
  }
  let version;
  try {
    version = JSON.parse(fs.readFileSync(versionPath, "utf8"));
  } catch {
    assert.fail(
      `src/lib/version.json is missing or unreadable. Run "npm run build" (or "npm test", which regenerates it) first, then re-run the tests.`
    );
  }
  assert.equal(
    version.commit,
    head,
    `version pill reads ${version.commit} but HEAD is ${head}: the build ran before the commit. Commit first, then build.`
  );
});

test("version pill version matches package.json", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  let version;
  try {
    version = JSON.parse(fs.readFileSync(versionPath, "utf8"));
  } catch {
    test.skip("no version.json yet; the commit test above reports that");
    return;
  }
  assert.equal(version.version, pkg.version);
});

test("write-version preserves a launcher commit behind a byte order mark", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-write-version-"));
  try {
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(dir, "src", "lib"), { recursive: true });
    fs.copyFileSync(path.join(root, "scripts", "write-version.mjs"), path.join(dir, "scripts", "write-version.mjs"));
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "0.1.0" }));
    // The Actus icon launcher writes version.json with PowerShell
    // Out-File: UTF-8 with a byte order mark, full commit included.
    fs.writeFileSync(
      path.join(dir, "src", "lib", "version.json"),
      "\uFEFF" + JSON.stringify({ version: "0.1.0", buildDate: "2026-12-12", commit: "3a395d3f2c4b2221d656126b942dcf3cf9f30591" }),
      "utf8"
    );
    execFileSync(process.execPath, [path.join(dir, "scripts", "write-version.mjs")], { encoding: "utf8" });
    const out = JSON.parse(fs.readFileSync(path.join(dir, "src", "lib", "version.json"), "utf8"));
    assert.equal(out.commit, "3a395d3f2c4b2221d656126b942dcf3cf9f30591", "git unavailable keeps the launcher commit");
    assert.equal(out.buildDate, "2026-12-12", "the shipped build date is kept with it");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
