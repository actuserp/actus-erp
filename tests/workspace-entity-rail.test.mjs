// Workspace entity rail tests (Dec 11, 2026).
//
// The BPIC and MBP rail buttons were duplicates of the top-bar entity
// switcher: tapping one switched the active entity to the workspace's
// home entity. The user asked for them to be removed, so the entity
// switcher is the only way to change the active entity. The workspace
// modules now show only while their home entity is active (BPIC and
// Research while Entity 2 is active, MBP while Entity 5 is active),
// and their pages are reached by hash route, All databases, and
// search, with ensureWorkspaceEntity switching the entity first.
//
// These are the actual client functions, not a reimplementation: each
// is sliced out of crm-app.js by brace matching and evaluated with
// stubbed sidebarTabVisible, researchModuleEnabled, subList,
// canAccessEntity, and a mutable state, so moduleVisible and
// ensureWorkspaceEntity are exercised the way the browser exercises
// them. Source assertions in navigation-shell.test.mjs pin the rail
// buttons' absence; these tests pin the runtime behavior.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const crmAppSrc = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");

function workspaceFunctions(source, stubs) {
  const names = ["moduleVisible", "workspaceEntityFor", "ensureWorkspaceEntity"];
  const parts = [];
  for (const name of names) {
    const start = source.indexOf("function " + name + "(");
    assert.ok(start >= 0, `client function ${name} is missing`);
    const brace = source.indexOf("{", start);
    let depth = 0;
    let i = brace;
    for (; i < source.length; i++) {
      const ch = source[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    assert.ok(depth === 0, `client function ${name} has unbalanced braces`);
    parts.push(source.slice(start, i + 1));
  }
  const params = ["sidebarTabVisible", "researchModuleEnabled", "subList", "canAccessEntity", "state", "starterModuleVisible", "customTabsFor", "activeBusinessHasBpic", "bpicBusinessTag"];
  const src = parts.join("\n") + "\nreturn { " + names.join(", ") + " };";
  return new Function(...params, src)(
    stubs.sidebarTabVisible,
    stubs.researchModuleEnabled,
    stubs.subList,
    stubs.canAccessEntity,
    stubs.state,
    stubs.starterModuleVisible || (() => true),
    stubs.customTabsFor || (() => []),
    () => stubs.state.activeEntity === "Entity 2" && stubs.researchModuleEnabled("bpic"),
    () => "Entity 2"
  );
}

function makeFns(state) {
  return workspaceFunctions(crmAppSrc, {
    // Every tab is on, and the user can access every entity: the tests
    // prove the active entity alone decides workspace visibility.
    sidebarTabVisible: () => true,
    researchModuleEnabled: () => true,
    subList: (id) => (id === "accounting" ? [{ key: "chart-of-accounts" }] : []),
    canAccessEntity: () => true,
    state,
  });
}

const BPIC = { id: "bpic" };
const RESEARCH = { id: "research" };
const MBP = { id: "mbp" };
const ACCOUNTING = { id: "accounting" };

test("moduleVisible: BPIC shows only while Entity 2 is active", () => {
  const state = { activeEntity: "Entity 2" };
  const fns = makeFns(state);
  assert.equal(fns.moduleVisible(BPIC), true);
  state.activeEntity = "Entity 8";
  assert.equal(fns.moduleVisible(BPIC), false);
  state.activeEntity = "Entity 5";
  assert.equal(fns.moduleVisible(BPIC), false);
  state.activeEntity = "Entity 6";
  assert.equal(fns.moduleVisible(BPIC), false);
});

test("moduleVisible: Research follows BPIC, MBP follows Entity 5", () => {
  const state = { activeEntity: "Entity 2" };
  const fns = makeFns(state);
  assert.equal(fns.moduleVisible(RESEARCH), true);
  assert.equal(fns.moduleVisible(MBP), false);
  state.activeEntity = "Entity 5";
  assert.equal(fns.moduleVisible(RESEARCH), false);
  assert.equal(fns.moduleVisible(MBP), true);
  state.activeEntity = "Entity 8";
  assert.equal(fns.moduleVisible(RESEARCH), false);
  assert.equal(fns.moduleVisible(MBP), false);
});

test("moduleVisible: a regular module is unaffected by the active entity", () => {
  const state = { activeEntity: "Entity 8" };
  const fns = makeFns(state);
  assert.equal(fns.moduleVisible(ACCOUNTING), true);
  assert.equal(fns.moduleVisible(null), false);
});

test("moduleVisible: a hidden tab or a switched-off workspace stays hidden", () => {
  const state = { activeEntity: "Entity 2" };
  const hiddenTab = workspaceFunctions(crmAppSrc, {
    sidebarTabVisible: () => false,
    researchModuleEnabled: () => true,
    subList: () => [{ key: "x" }],
    canAccessEntity: () => true,
    state,
  });
  assert.equal(hiddenTab.moduleVisible(BPIC), false);
  const switchedOff = workspaceFunctions(crmAppSrc, {
    sidebarTabVisible: () => true,
    researchModuleEnabled: () => false,
    subList: () => [{ key: "x" }],
    canAccessEntity: () => true,
    state,
  });
  assert.equal(switchedOff.moduleVisible(BPIC), false);
  assert.equal(switchedOff.moduleVisible(MBP), false);
});

test("ensureWorkspaceEntity: navigating to a workspace switches to its home entity", () => {
  const state = { activeEntity: "Entity 8" };
  const fns = makeFns(state);
  assert.equal(fns.workspaceEntityFor("bpic"), "Entity 2");
  assert.equal(fns.workspaceEntityFor("research"), "Entity 2");
  assert.equal(fns.workspaceEntityFor("mbp"), "Entity 5");
  assert.equal(fns.workspaceEntityFor("accounting"), null);
  // Direct hash route to a BPIC page while on Demo: the safety net
  // switches the entity first.
  fns.ensureWorkspaceEntity("bpic");
  assert.equal(state.activeEntity, "Entity 2");
  state.activeEntity = "Entity 8";
  fns.ensureWorkspaceEntity("mbp");
  assert.equal(state.activeEntity, "Entity 5");
  // Already on the home entity: a no-op.
  fns.ensureWorkspaceEntity("mbp");
  assert.equal(state.activeEntity, "Entity 5");
  // A regular module never switches the entity.
  state.activeEntity = "Entity 8";
  fns.ensureWorkspaceEntity("accounting");
  assert.equal(state.activeEntity, "Entity 8");
});

test("renderSidebar: no BPIC or MBP rail buttons are rendered", () => {
  assert.ok(!crmAppSrc.includes('data-module="bpic"'), "BPIC rail button still rendered");
  assert.ok(!crmAppSrc.includes('data-module="mbp"'), "MBP rail button still rendered");
  assert.ok(!crmAppSrc.includes("VIRTUAL_MODULES.bpic) ?"), "BPIC rail button block still in renderSidebar");
  assert.ok(!crmAppSrc.includes("VIRTUAL_MODULES.mbp) ?"), "MBP rail button block still in renderSidebar");
});
