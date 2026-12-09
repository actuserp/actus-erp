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
import { execSync } from "node:child_process";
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
