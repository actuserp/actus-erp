// My Day column-reorder regression guard.
//
// Regression (audit item 15, Dec 9, 2026): myDayItems read core task,
// workflow and meeting fields by fixed cell position, while the newer
// BPIC/MBP sections already read by label. Since the ERP supports column
// customization and reordering, a reorder silently showed the wrong
// owner, role, date or status in My Day. The fix reads every My Day
// column by label through the colIdx helper.
//
// These tests run the real myDayItems, extracted from
// src/app/erp/crm-app.js, against a synthetic seed: once in the
// original column order and once with every column moved, and require
// the same My Day results (same tasks, dates, owners, statuses) from
// both. They also statically assert no bare positional cell read
// remains inside myDayItems. If myDayItems is ever restructured, update
// the extraction markers below instead of deleting the tests.
//
// Env override (for testing the test itself, not for normal runs):
//   ACTUS_CRM_APP_PATH - crm-app.js to read (default src/app/erp/crm-app.js)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const appPath =
  process.env.ACTUS_CRM_APP_PATH ?? path.join(root, "src", "app", "erp", "crm-app.js");

const TODAY = "2026-12-09";
const PERSON = "Alex Rivera";
const ROLE = "Staff";

function appSource() {
  return fs.readFileSync(appPath, "utf8");
}

function myDayItemsSource() {
  const src = appSource();
  const start = src.indexOf("function myDayItems(person, role)");
  assert.ok(start !== -1, "could not find 'function myDayItems(person, role)' in crm-app.js");
  const end = src.indexOf("function myDaySection(", start);
  assert.ok(end !== -1, "could not find 'function myDaySection(' after myDayItems in crm-app.js");
  return src.slice(start, end);
}

// Build the real myDayItems with stubbed surroundings. Only the Entity 1
// path runs here (state.activeEntity is "Entity 1"), so the BPIC/MBP
// helpers are throwers: reaching them from this path would be a bug.
function loadMyDayItems(SEED) {
  const isoAdd = (iso, days) => {
    const p = String(iso).split("-");
    const d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + days);
    const q = (x) => (x < 10 ? "0" : "") + x;
    return d.getFullYear() + "-" + q(d.getMonth() + 1) + "-" + q(d.getDate());
  };
  const unreachable = (name) => () => {
    throw new Error(name + " must not be called on the Entity 1 My Day path");
  };
  const factory = new Function(
    "SEED",
    "TODAY",
    "isoAdd",
    "seedRowVisible",
    "DBS",
    "crmRecordVisible",
    "OWNERS",
    "cellText",
    "bpicDiagStage",
    "state",
    "mbpColIdx",
    "mbpTitleCell",
    "isEntityScopedDb",
    "activeBusinessHasBpic",
    myDayItemsSource() + "\nreturn myDayItems;"
  );
  return factory(
    SEED,
    TODAY,
    isoAdd,
    () => true,
    { deals: { records: [] } },
    () => true,
    {},
    (c) => String(c == null ? "" : c),
    unreachable("bpicDiagStage"),
    { activeEntity: "Entity 1" },
    unreachable("mbpColIdx"),
    unreachable("mbpTitleCell"),
    () => false,
    () => false
  );
}

function makeDb(cols, rows) {
  return { cols: cols.map((label) => [label]), rows };
}

// Reorder a database's columns by label, moving each row's cells along
// so the data still lines up. The row id (index 0) never moves.
function reorderDb(db, newOrder) {
  const oldIndex = {};
  db.cols.forEach((c, i) => {
    oldIndex[c[0]] = i;
  });
  const cols = newOrder.map((label) => [label]);
  const rows = db.rows.map((r) => {
    const out = [r[0]];
    newOrder.forEach((label) => {
      out.push(r[oldIndex[label] + 1]);
    });
    return out;
  });
  return { cols, rows };
}

function seedOriginal() {
  return {
    "projects:tasks": makeDb(
      ["Task", "Status", "Due", "Priority", "Assigned to", "Entity"],
      [
        ["t1", "Draft quarterly review", "In progress", "2026-12-09", "High", PERSON, "Entity 1"],
        ["t2", "File expense report", "To do", "2026-12-05", "Low", PERSON, "Entity 1"],
        ["t3", "Prep workshop slides", "To do", "2026-12-12", "Medium", PERSON, "Entity 1"],
        ["t4", "Done task", "Done", "2026-12-01", "Low", PERSON, "Entity 1"],
        ["t5", "Someone else's task", "To do", "2026-12-09", "High", "Jordan Ellis", "Entity 1"],
      ]
    ),
    "workflows:workflows": makeDb(
      ["Workflow", "Trigger", "Runs", "Status", "Due", "Role", "Entity"],
      [
        ["wf1", "New lead follow up", "Form submitted", "12", "Active", "2026-12-09", ROLE, "Entity 1"],
        ["wf2", "Monthly invoicing", "Schedule", "3", "Draft", "2026-12-09", ROLE, "Entity 1"],
        ["wf3", "Weekly backup check", "Schedule", "8", "Active", "2026-12-08", ROLE, "Entity 1"],
      ]
    ),
    "meetings:meetings": makeDb(
      ["Meeting", "Date", "Attendees", "Contact", "Deal", "Status", "Transcript", "Summary", "Audio"],
      [
        ["mt1", "Weekly check-in", "2026-12-09", PERSON + ", Jordan Ellis", "", "", "Scheduled", "", "", ""],
        ["mt2", "Planning session", "2026-12-11", PERSON, "", "", "Scheduled", "", "", ""],
      ]
    ),
  };
}

function seedReordered() {
  const seed = seedOriginal();
  return {
    "projects:tasks": reorderDb(seed["projects:tasks"], [
      "Entity",
      "Assigned to",
      "Priority",
      "Due",
      "Status",
      "Task",
    ]),
    "workflows:workflows": reorderDb(seed["workflows:workflows"], [
      "Entity",
      "Role",
      "Due",
      "Status",
      "Runs",
      "Trigger",
      "Workflow",
    ]),
    "meetings:meetings": reorderDb(seed["meetings:meetings"], [
      "Audio",
      "Summary",
      "Transcript",
      "Status",
      "Deal",
      "Contact",
      "Attendees",
      "Date",
      "Meeting",
    ]),
  };
}

function expected() {
  return {
    overdue: [
      {
        kind: "Task",
        title: "File expense report",
        status: "To do",
        due: "2026-12-05",
        open: "seed:projects:tasks:t2",
      },
      {
        kind: "Workflow",
        title: "Weekly backup check (Schedule)",
        status: "Active",
        due: "2026-12-08",
        open: "seed:workflows:workflows:wf3",
      },
    ],
    today: [
      {
        kind: "Task",
        title: "Draft quarterly review",
        status: "In progress",
        due: "2026-12-09",
        open: "seed:projects:tasks:t1",
      },
      {
        kind: "Workflow",
        title: "New lead follow up (Form submitted)",
        status: "Active",
        due: "2026-12-09",
        open: "seed:workflows:workflows:wf1",
      },
      {
        kind: "Meeting",
        title: "Weekly check-in",
        status: "Scheduled",
        due: "2026-12-09",
        open: "seed:meetings:meetings:mt1",
      },
    ],
    upcoming: [
      {
        kind: "Meeting",
        title: "Planning session",
        status: "Scheduled",
        due: "2026-12-11",
        open: "seed:meetings:meetings:mt2",
      },
      {
        kind: "Task",
        title: "Prep workshop slides",
        status: "To do",
        due: "2026-12-12",
        open: "seed:projects:tasks:t3",
      },
    ],
    roles: [
      {
        kind: "Workflow",
        title: "New lead follow up (Form submitted)",
        status: "Active",
        due: "2026-12-09",
        open: "seed:workflows:workflows:wf1",
      },
      {
        kind: "Workflow",
        title: "Weekly backup check (Schedule)",
        status: "Active",
        due: "2026-12-08",
        open: "seed:workflows:workflows:wf3",
      },
    ],
    meetingsToday: [
      {
        kind: "Meeting",
        title: "Weekly check-in",
        status: "Scheduled",
        due: "2026-12-09",
        open: "seed:meetings:meetings:mt1",
      },
    ],
    meetingsSoon: [
      {
        kind: "Meeting",
        title: "Planning session",
        status: "Scheduled",
        due: "2026-12-11",
        open: "seed:meetings:meetings:mt2",
      },
    ],
  };
}

test("My Day returns the expected tasks, dates, owners and statuses", () => {
  const items = loadMyDayItems(seedOriginal())(PERSON, ROLE);
  const want = expected();
  for (const key of Object.keys(want)) {
    assert.deepEqual(items[key], want[key], `My Day ${key} differs from expected`);
  }
  assert.deepEqual(items.bpic, { outreach: [], pipeline: [], issues: [] });
  assert.deepEqual(items.mbp, { content: [], fulfill: [], recent: [] });
});

test("My Day results are identical after reordering every column", () => {
  const before = loadMyDayItems(seedOriginal())(PERSON, ROLE);
  const after = loadMyDayItems(seedReordered())(PERSON, ROLE);
  assert.deepEqual(
    after,
    before,
    "reordering the task, workflow and meeting columns changed My Day: a field is still read by position"
  );
  const want = expected();
  for (const key of Object.keys(want)) {
    assert.deepEqual(after[key], want[key], `reordered My Day ${key} differs from expected`);
  }
});

test("myDayItems reads no cell by bare position", () => {
  const src = myDayItemsSource();
  const positional = [...src.matchAll(/r\[(\d+)\]/g)].map((m) => m[0]);
  const bad = positional.filter((m) => m !== "r[0]");
  assert.deepEqual(
    bad,
    [],
    `myDayItems still reads cells by fixed position (${bad.join(", ")}); read them by label through colIdx instead`
  );
  for (const label of ["Task", "Assigned to", "Workflow", "Role", "Meeting", "Attendees"]) {
    assert.ok(
      src.includes('colIdx("') && src.includes(`"${label}"`),
      `myDayItems has no colIdx lookup for "${label}"`
    );
  }
});
