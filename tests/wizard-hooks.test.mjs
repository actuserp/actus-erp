// Onboarding wizard hook-order guard.
//
// Regression (Dec 8, 2026 walkthrough P0): the groupedVerticals useMemo
// sat AFTER the completed-summary early return in Wizard.tsx, so clicking
// "Review setup" added a 29th hook and React threw "Rendered more hooks
// than during the previous render", crashing the review 3/3 attempts.
// The fix moved that useMemo above the early return (commit 6aecc2d).
//
// These tests are static source checks: they assert the hook order in the
// file, so they fail on the old broken shape without needing a browser or
// a React render. If the wizard is ever restructured, update the tests to
// match the new shape instead of deleting them.
//
// Env override (for testing the test itself, not for normal runs):
//   ACTUS_WIZARD_PATH - Wizard.tsx to read (default src/app/onboarding/Wizard.tsx)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const wizardPath =
  process.env.ACTUS_WIZARD_PATH ?? path.join(root, "src", "app", "onboarding", "Wizard.tsx");

const HOOKS = ["useState", "useMemo", "useEffect", "useCallback", "useRef", "useContext"];
// A hook call at the top level of the component body: 2-space indent,
// optionally assigned to a const. Anything deeper is inside JSX, a
// nested function, or a block, and does not count as a component hook.
const TOP_LEVEL_HOOK = new RegExp(`^  (?:const \\w+ = )?(${HOOKS.join("|")})\\s*\\(`);

function wizardLines() {
  return fs.readFileSync(wizardPath, "utf8").split("\n");
}

test("groupedVerticals useMemo sits above the completed-summary early return", () => {
  const lines = wizardLines();
  const hookLine = lines.findIndex((l) => l.includes("const groupedVerticals = useMemo"));
  const returnLine = lines.findIndex((l) => /^\s*if \(completed\) \{\s*$/.test(l));
  assert.ok(hookLine !== -1, "could not find 'const groupedVerticals = useMemo' in Wizard.tsx");
  assert.ok(returnLine !== -1, "could not find the 'if (completed) {' early return in Wizard.tsx");
  assert.ok(
    hookLine < returnLine,
    `groupedVerticals useMemo is on line ${hookLine + 1}, AFTER the completed-summary early return on line ${returnLine + 1}. ` +
      "A hook after an early return changes the hook count when the summary shows, and React throws " +
      '"Rendered more hooks than during the previous render". Move it above the return.'
  );
});

test("no top-level hook call appears after the completed-summary early return", () => {
  const lines = wizardLines();
  const returnLine = lines.findIndex((l) => /^\s*if \(completed\) \{\s*$/.test(l));
  assert.ok(returnLine !== -1, "could not find the 'if (completed) {' early return in Wizard.tsx");
  const offenders = [];
  for (let i = returnLine + 1; i < lines.length; i++) {
    const m = lines[i].match(TOP_LEVEL_HOOK);
    if (m) offenders.push(`line ${i + 1}: ${m[1]} — ${lines[i].trim()}`);
  }
  assert.deepEqual(
    offenders,
    [],
    "Hook call(s) after the completed-summary early return (these only run when the summary is hidden, so the hook count changes and React throws):\n" +
      offenders.join("\n")
  );
});
