import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const app = readFileSync("src/app/erp/crm-app.js", "utf8");
function source(name) {
  const start = app.indexOf("      function " + name + "(");
  assert.ok(start >= 0, name);
  return app.slice(start, app.indexOf("\n      }", start) + 8);
}

test("Opening a 16-step workflow never caches placeholders or changes a saved revision", () => {
  const maps = { saved: {id: "saved", revision: 7, current: {steps: [{title: "Keep me"}], nodes: [], edges: []}} };
  const before = structuredClone(maps);
  const {open, place, cost} = new Function("MAPS", `
    let next = 0;
    let MB = null;
    const mapUid = () => String(++next), mapTitle = () => "Quote to cash",
      mapSeedSteps = () => 16, mapEntityFromSeed = () => "Entity 1",
      ALIGN_ROW_MIDDLE = 200, mapActiveGraph = () => MB.map.current,
      orderedTaskNodes = g => g.nodes.filter(x => x.kind === "task"),
      placementTopLeft = (_, point) => point, renderMapBuilder = () => {},
      mapReadableDefault = () => {}, toast = () => {};
    ${["ensureMapOpen","mapDefaultGraph","mapNewStep","mapNewTaskNode",
        "mapPlaceSeedSteps","mapStepCost","mapStepMode","mapStepKind","mapStepLaborHours","mapPhaseTotal"].map(source).join("\n")}
    return {open(id) { MB = null; ensureMapOpen(id); return MB.map; }, cost:mapPhaseTotal,
      place(map) { MB = {map}; mapPlaceSeedSteps(); return MB.dirty; }};
  `)(maps);
  for (let i = 0; i < 2; i++) {
    assert.equal(open("saved").revision,7);
    const draft = open("new");
    assert.equal(draft.current.steps.length,0);
    assert.equal(place(draft),true);
    place(draft);
    assert.equal(draft.current.steps.length,16);
    assert.equal(cost(draft.current),0);
    Object.assign(draft.current.steps[0],{hourlyRate:45, minutesPerRun:30, timesPerMonth:10});
    assert.equal(cost(draft.current),225);
    assert.deepEqual(maps,before);
  }
  for (const name of ["ensureMapOpen","openMap","renderMapBuilder","renderMapBuilderInto","renderWorkflowsCanvasPage","renderWorkflowBuilder"]) {
    assert.doesNotMatch(source(name), /autoPlace|mapSave\(false\)|mapPlaceSeedSteps\(\)/);
  }
});

test("The workflow page is the builder, with no button to open it", () => {
  assert.ok(!app.includes("Open builder canvas"), "no open-builder button anywhere");
  assert.ok(!app.includes("Open the builder canvas"), "no open-builder button anywhere");
  assert.ok(!app.includes("wf-canvas-strip"), "preview strip is gone");
  assert.ok(source("renderWorkflowsCanvasPage").includes('id="wfBuilderHost"'),
    "Workflows canvas page hosts the builder");
  assert.ok(source("renderWorkflowsCanvasPage").includes("renderMapBuilderInto"),
    "Workflows canvas page renders the full builder in place");
  assert.ok(source("renderWorkflowBuilder").includes('id="wfBuilderHost"'),
    "one workflow page hosts the builder");
  assert.ok(source("renderWorkflowBuilder").includes("renderMapBuilderInto"),
    "one workflow page renders the full builder in place");
  assert.ok(source("renderWorkflowsCanvasPage").includes("MB.dirty"),
    "search cannot switch away from a dirty builder draft");
  assert.ok(source("renderMapBuilder").includes('$("wfBuilderHost")'),
    "embedded redraws stay in the builder host, preserving page drafts");
});
