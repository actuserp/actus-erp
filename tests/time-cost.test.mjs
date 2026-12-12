// Project time and cost tracking per job (feature f26).
//
// Time entries live in projects:time-tracking with a Date and Notes
// column alongside Job, Person, and Hours; the labor cost of an entry is
// its hours times the person's Cost rate from users:users (default $60
// when the person has no rate), and the per-job breakdown is labor cost
// plus linked expenses against linked invoice revenue, computed by
// src/lib/profitability.ts (the server mirror of the client's live
// profitJobs) and shown on the job record panel and the Job costing
// reporting page.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { computeJobProfit, PROFIT_DEFAULT_RATE } from "../src/lib/profitability.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const seed = JSON.parse(fs.readFileSync(path.join(root, "seed-data", "seed.json"), "utf8"));
const appSrc = fs.readFileSync(path.join(root, "src", "app", "erp", "crm-app.js"), "utf8");

// Minimal shapes, same column order as seed.json:
//   jobs:     [id, title, company, status, scheduled, ends, site, location, department, entity]
//   time:     [id, entry, job, person, hours, date, notes]
//   expenses: [id, title, category, amount, date, entity, location, department, project, journalEntry, status, job]
//   invoices: [id, invoice, company, salesOrder, amount, amountPaid, amountOwed, dueDate, status, location, department, project, journalEntry, job]
//   users:    [id, name, role, lastActive, status, costRate, email]
function profitFor({ jobs, time, expenses, invoices, users }) {
  return computeJobProfit({
    jobs,
    time,
    expenses,
    invoices,
    users,
    companyName: (id) => id,
    companyEntity: () => "Entity 1",
    activeEntity: "Entity 1",
    visible: (row, i) => (String(row[i] || "") || "Entity 1") === "Entity 1",
  });
}

const base = {
  jobs: [["j1", "Kitchen remodel", "@co:co1", "In progress", "2026-12-08", "2026-12-12", "350 5th Ave", "Fort Mill", "Delivery/Operations", "Entity 1"]],
  time: [["tt1", "Dec 4, install work", "@sb:projects:jobs:j1", "Brian Fantana", "6.5", "2026-12-04", "Installed the wall cabinets."]],
  expenses: [["ex1", "Lumber", "Materials", 120, "2026-12-04", "Entity 1", "", "", "", "", "", "@sb:projects:jobs:j1"]],
  invoices: [["inv1", "INV-001", "@co:co1", "", 5000, "", "", "", "Unpaid", "", "", "", "", "@sb:projects:jobs:j1"]],
  users: [["u3", "Brian Fantana", "Staff", "2026-12-04", "Active", 65, ""]],
};

test("a time entry carries its date, notes, person, and role into the job breakdown", () => {
  const [job] = profitFor(base);
  assert.equal(job.time.length, 1);
  assert.deepEqual(job.time[0], {
    id: "tt1",
    person: "Brian Fantana",
    role: "Staff",
    date: "2026-12-04",
    notes: "Installed the wall cabinets.",
    hours: 6.5,
    rate: 65,
    cost: 422.5,
  });
});

test("per-job summary: hours, labor cost, other costs, total cost, revenue, profit, margin", () => {
  const [job] = profitFor(base);
  assert.equal(job.timeHours, 6.5);
  assert.equal(job.timeCost, 422.5);
  assert.equal(job.expenseCost, 120);
  assert.equal(job.totalCost, 542.5);
  assert.equal(job.revenue, 5000);
  assert.equal(job.profit, 4457.5);
  assert.equal(job.margin, 4457.5 / 5000);
});

test("a person with no user row uses the default rate and has no role", () => {
  const [job] = profitFor({ ...base, users: [] });
  assert.equal(job.time[0].rate, PROFIT_DEFAULT_RATE);
  assert.equal(job.time[0].role, "");
  assert.equal(job.timeCost, 6.5 * PROFIT_DEFAULT_RATE);
});

test("a user with a zero cost rate uses the default rate but keeps their role", () => {
  const [job] = profitFor({
    ...base,
    users: [["u6", "Brian Fantana", "Viewer", "2026-12-05", "Active", 0, ""]],
  });
  assert.equal(job.time[0].rate, PROFIT_DEFAULT_RATE);
  assert.equal(job.time[0].role, "Viewer");
});

test("time entries with no job link never count toward a job", () => {
  const [job] = profitFor({
    ...base,
    time: [["tt9", "Dec 4, shop work", "", "Brian Fantana", "3", "2026-12-04", "Unlinked entry."]],
  });
  assert.equal(job.time.length, 0);
  assert.equal(job.timeHours, 0);
  assert.equal(job.timeCost, 0);
});

// --- Seeded data shape -------------------------------------------------------

test("seed: time-tracking has Date and Notes columns and every row fills them", () => {
  const tt = seed["projects:time-tracking"];
  assert.deepEqual(
    tt.cols.map((c) => c[0]),
    ["Entry", "Job", "Person", "Hours", "Date", "Notes", "Entity"],
  );
  assert.equal(tt.cols[4][1], "date");
  assert.equal(tt.rows.length, 8);
  for (const row of tt.rows) {
    assert.equal(row.length, tt.cols.length + 1, `row ${row[0]} has one cell per column plus the id`);
    assert.match(row[5], /^\d{4}-\d{2}-\d{2}$/, `row ${row[0]} Date is an ISO date`);
    assert.ok(!Number.isNaN(Date.parse(row[5])), `row ${row[0]} Date parses`);
    assert.equal(typeof row[6], "string");
    assert.notEqual(row[6], "", `row ${row[0]} Notes is filled in`);
  }
});

test("seed: each time entry Date matches the month and day in its Entry label", () => {
  const months = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
  for (const row of seed["projects:time-tracking"].rows) {
    const m = String(row[1]).match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})\b/);
    assert.ok(m, `row ${row[0]} Entry label starts with a date`);
    const [, mon, day] = m;
    assert.equal(row[5].slice(5, 7), months[mon], `row ${row[0]} month matches its label`);
    assert.equal(Number(row[5].slice(8, 10)), Number(day), `row ${row[0]} day matches its label`);
  }
});

test("seed: the real seeded jobs agree on hours and labor cost", () => {
  const jobs = profitFor({
    jobs: seed["projects:jobs"].rows,
    time: seed["projects:time-tracking"].rows,
    expenses: seed["accounting:expenses-and-receipts"].rows,
    invoices: seed["accounting:invoices-and-payments"].rows,
    users: seed["users:users"].rows,
  });
  const j1 = jobs.find((j) => j.id === "j1");
  assert.equal(j1.timeHours, 13.5);
  assert.equal(j1.timeCost, 877.5);
  assert.equal(j1.expenseCost, 860);
  assert.equal(j1.totalCost, 1737.5);
  assert.equal(j1.revenue, 13696);
  for (const job of jobs) {
    for (const line of job.time) {
      assert.match(line.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.notEqual(line.notes, "");
    }
  }
});

test("seed: f26 is marked Shipped in the features database", () => {
  const f26 = seed["research:features"].rows.find((r) => r[0] === "f26");
  assert.ok(f26, "f26 row exists");
  assert.equal(f26[2], "Shipped");
});

// --- Client wiring (static guards against the panel regressing) --------------

test("client: the job panel shows the time breakdown and offers Log time", () => {
  assert.ok(appSrc.includes("data-profit-log-time"), "job panel has a Log time button");
  assert.ok(appSrc.includes("function logTimeForJob"), "logTimeForJob exists");
  assert.ok(appSrc.includes("data-profit-time"), "time rows open their entry");
  assert.ok(appSrc.includes("<th>Date</th><th>Person</th><th>Role</th>"), "time table shows Date, Person, and Role");
  assert.ok(appSrc.includes("Time ' + job.timeHours + 'h"), "panel summary shows total hours");
});

test("client: job links open the job record (module, key, id)", () => {
  assert.ok(
    appSrc.includes('openSeedRecord("projects", "jobs", btn.getAttribute("data-profit-job"))'),
    "data-profit-job opens the job with the three-argument call",
  );
  assert.ok(!appSrc.includes('openSeedRecord("projects:jobs", btn.getAttribute("data-profit-job"))'));
});

test("client: payroll reads the Date column first and falls back to the label", () => {
  assert.ok(appSrc.includes('q2cColIdx(PAYROLL_TIME_DB, "Date")'), "payroll looks up the Date column");
  assert.ok(appSrc.includes("payrollEntryDate(label, start, end)"), "label parsing stays as the fallback");
});
