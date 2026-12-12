// Native action handlers for the flow automation engine. Every handler
// receives the same context (database, rule, triggering event, target) and
// returns a result with human-readable effects. Handlers write through the
// store helpers in ./store, never through the API routes, so their own
// writes cannot re-trigger the engine.
//
// Automation is native only: these handlers are the whole engine, and
// no outside engine takes actions over.

import { localToday, readOwners } from "../crm-server";
import {
  getAutomationState,
  insertSeedRow,
  nextSeedId,
  readCrmRecord,
  readSeedTable,
  setAutomationState,
  updateCrmRecord,
  updateSeedCell,
} from "./store";
import type { AutomationEffect, AutomationEvent } from "../automation";

export type ActionContext = {
  db: ActusDb;
  rule: { id: string; name: string };
  event: AutomationEvent;
  target: { db?: string; dbKey?: string; rowId?: string } | null;
};

export type ActionResult = {
  ok: boolean;
  message: string;
  effects: AutomationEffect[];
  detail?: string;
};
import type { ActusDb } from "../db";


function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + days);
  const p = (n: number) => (n < 10 ? "0" : "") + n;
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

// The rotation pool: Active users from users:users, mapped to their owner
// index in owners.json (deals store the owner as that index). The admin
// (the seeded admin, users:users u1) maps to owner index 0, so they are in
// the rotation pool with the rest of the Active team.
async function rotationPool(db: ActusDb): Promise<number[]> {
  const owners = readOwners();
  const table = await readSeedTable(db, "users:users");
  const pool: number[] = [];
  if (table) {
    const statusIdx = table.cols.findIndex((c) => c[0] === "Status");
    for (const row of table.rows) {
      if (statusIdx >= 0 && String(row.cells[statusIdx + 1]) !== "Active") continue;
      const name = String(row.cells[1]);
      const idx = owners.findIndex((o) => o.name === name);
      if (idx >= 0) pool.push(idx);
    }
  }
  return pool.length ? pool : [0];
}

async function nextOwnerIndex(db: ActusDb): Promise<number> {
  const pool = await rotationPool(db);
  const raw = parseInt(await getAutomationState(db, "round_robin.owner_index") ?? "0", 10);
  const pointer = Number.isFinite(raw) ? raw % pool.length : 0;
  const picked = pool[pointer];
  await setAutomationState(db, "round_robin.owner_index", String((pointer + 1) % pool.length));
  return picked;
}

async function managerName(db: ActusDb): Promise<string> {
  const table = await readSeedTable(db, "users:users");
  if (table) {
    const roleIdx = table.cols.findIndex((c) => c[0] === "Role");
    const statusIdx = table.cols.findIndex((c) => c[0] === "Status");
    for (const row of table.rows) {
      if (roleIdx >= 0 && String(row.cells[roleIdx + 1]) === "Manager") {
        if (statusIdx < 0 || String(row.cells[statusIdx + 1]) === "Active") return String(row.cells[1]);
      }
    }
  }
  return "Ron Burgundy";
}

async function addNotification(db: ActusDb, text: string, recordRef: string): Promise<string> {
  const id = await nextSeedId(db, "users:notification-feed", "nf");
  await insertSeedRow(db, "users:notification-feed", id, [id, text, localToday(), "Unread", recordRef]);
  return id;
}

async function addTask(db: ActusDb, title: string, assignee: string, due: string, priority: string): Promise<string> {
  const id = await nextSeedId(db, "projects:tasks", "t");
  await insertSeedRow(db, "projects:tasks", id, [id, title, "To do", due, priority, assignee]);
  return id;
}

async function dealOf(ctx: ActionContext): Promise<Record<string, unknown> | null> {
  if (ctx.event.record && typeof ctx.event.record === "object") return ctx.event.record as Record<string, unknown>;
  if (ctx.target?.db === "deals" && ctx.target.rowId) return await readCrmRecord(ctx.db, "deals", ctx.target.rowId);
  return null;
}

async function jobCellsOf(ctx: ActionContext): Promise<{ id: string; cells: unknown[] } | null> {
  const table = await readSeedTable(ctx.db, "projects:jobs");
  if (!table) return null;
  const rowId = ctx.target?.rowId ?? (typeof ctx.event.rowId === "string" ? ctx.event.rowId : null);
  const row = rowId ? table.rows.find((r) => r.id === rowId) : null;
  if (row) return { id: row.id, cells: row.cells };
  return null;
}

export const NATIVE_ACTIONS: Record<string, (ctx: ActionContext) => Promise<ActionResult>> = {
  // Lead routing: set the deal's owner to the next person in the rotation.
  "assign.owner.round_robin": async (ctx) => {
    const deal = await dealOf(ctx);
    if (!deal || typeof deal.id !== "string") {
      return { ok: true, message: "No new lead to assign.", effects: [], detail: "No target deal." };
    }
    const owner = await nextOwnerIndex(ctx.db);
    const owners = readOwners();
    const merged = await updateCrmRecord(ctx.db, "deals", String(deal.id), { owner });
    if (!merged) {
      return { ok: false, message: "Lead " + String(deal.id) + " no longer exists.", effects: [] };
    }
    const name = owners[owner]?.name ?? "Ron Burgundy";
    return {
      ok: true,
      message: "Assigned " + String(deal.name ?? deal.id) + " to " + name + ".",
      effects: [
        {
          kind: "record.patched",
          db: "deals",
          rowId: String(deal.id),
          patch: { owner },
          message: "Owner set to " + name,
        },
      ],
    };
  },

  // Draft invoice on win: create a draft invoice for the won deal, copying
  // its company, value, tags, and project. The draft has no journal entry
  // yet; sending it follows the normal quote-to-cash path.
  "create.invoice.draft": async (ctx) => {
    const deal = await dealOf(ctx);
    if (!deal || typeof deal.id !== "string") {
      return { ok: true, message: "No won deal to invoice.", effects: [], detail: "No target deal." };
    }
    const table = await readSeedTable(ctx.db, "accounting:invoices-and-payments");
    if (!table) return { ok: false, message: "Invoices database not found.", effects: [] };
    let maxInv = 2210;
    for (const row of table.rows) {
      const m = /^INV-(\d+)$/.exec(String(row.cells[1]));
      if (m) maxInv = Math.max(maxInv, parseInt(m[1], 10));
    }
    const id = await nextSeedId(ctx.db, "accounting:invoices-and-payments", "in");
    const invNo = "INV-" + (maxInv + 1);
    const value = Number(deal.value) || 0;
    const cells: unknown[] = [
      id,
      invNo,
      deal.companyId ? "@co:" + String(deal.companyId) : "",
      "",
      value,
      0,
      value,
      addDays(localToday(), 30),
      "Draft",
      typeof deal.location === "string" ? deal.location : "Fort Mill",
      typeof deal.department === "string" ? deal.department : "Sales",
      typeof deal.project === "string" ? deal.project : "",
      "",
      "", // Job (profitability): no job linked on a draft
    ];
    await insertSeedRow(ctx.db, "accounting:invoices-and-payments", id, cells);
    return {
      ok: true,
      message: "Invoice draft " + invNo + " created for " + String(deal.name ?? deal.id) + ".",
      effects: [
        {
          kind: "record.created",
          dbKey: "accounting:invoices-and-payments",
          rowId: id,
          message: "Invoice draft " + invNo + " created",
        },
      ],
    };
  },

  // Notify the manager: a notification-feed row addressed to the Manager
  // user, linked to the record that triggered it. The text comes from the
  // event (overdue invoice, low stock), so one handler serves both rules.
  "notify.manager": async (ctx) => {
    const manager = await managerName(ctx.db);
    const text = typeof ctx.event.note === "string" && ctx.event.note ? ctx.event.note : "Automation notice";
    const ref = ctx.event.recordRef ?? "";
    await addNotification(ctx.db, "For " + manager + ": " + text, ref);
    return {
      ok: true,
      message: "Notified " + manager + ": " + text,
      effects: [{ kind: "notification", message: "Notified " + manager }],
    };
  },

  // Send email: there is no email provider in the app, so v1 queues the
  // message as a notification and says so plainly instead of pretending
  // an email went out. A future Actus-native email provider registered
  "send.email": async (ctx) => {
    const subject = typeof ctx.event.note === "string" && ctx.event.note ? ctx.event.note : "Automation email";
    await addNotification(ctx.db, "Email queued (no email provider configured): " + subject, ctx.event.recordRef ?? "");
    return {
      ok: true,
      message: "Email queued as a notification; no email provider is configured, so nothing was sent.",
      effects: [{ kind: "notification", message: "Email queued as a notification" }],
      detail: "No email provider configured.",
    };
  },

  // Send a review request for a completed job: a notification naming the
  // company and job, so someone can send it. No email provider exists yet.
  "send.review_request": async (ctx) => {
    const job = await jobCellsOf(ctx);
    const table = await readSeedTable(ctx.db, "projects:jobs");
    const companyIdx = table ? table.cols.findIndex((c) => c[0] === "Company") : -1;
    const company = job && companyIdx >= 0 ? String(job.cells[companyIdx + 1] ?? "") : "";
    const text = "Send review request" + (company ? " to " + company.replace(/^@co:/, "") : "") + (job ? " for " + String(job.cells[1]) : "");
    await addNotification(ctx.db, text, job ? "@sb:projects:jobs:" + job.id : "");
    return { ok: true, message: text + ".", effects: [{ kind: "notification", message: text }] };
  },

  // Archive a closed job: the job's Status becomes "Archived". Archiving
  // is a status, not a delete, so the job stays findable in the table.
  "archive.job": async (ctx) => {
    const job = await jobCellsOf(ctx);
    if (!job) {
      return { ok: true, message: "No closed job to archive.", effects: [], detail: "No target job." };
    }
    await updateSeedCell(ctx.db, "projects:jobs", job.id, "Status", "Archived");
    return {
      ok: true,
      message: "Archived job " + String(job.cells[1]) + ".",
      effects: [
        {
          kind: "record.patched",
          dbKey: "projects:jobs",
          rowId: job.id,
          patch: { Status: "Archived" },
          message: "Job archived",
        },
      ],
    };
  },

  // Weekly capacity digest: one notification with this week's scheduled
  // jobs and the open deal count. The tick only calls this on Mondays.
  "send.digest": async (ctx) => {
    const jobs = await readSeedTable(ctx.db, "projects:jobs");
    const today = localToday();
    const weekEnd = addDays(today, 7);
    let scheduled = 0;
    if (jobs) {
      const statusIdx = jobs.cols.findIndex((c) => c[0] === "Status");
      const schedIdx = jobs.cols.findIndex((c) => c[0] === "Scheduled");
      for (const row of jobs.rows) {
        const st = statusIdx >= 0 ? String(row.cells[statusIdx + 1]) : "";
        const when = schedIdx >= 0 ? String(row.cells[schedIdx + 1]) : "";
        if ((st === "Scheduled" || st === "In progress") && when >= today && when <= weekEnd) scheduled += 1;
      }
    }
    const deals = await ctx.db.prepare("SELECT data FROM crm_records WHERE db = 'deals'").all() as { data: string }[];
    let open = 0;
    for (const d of deals) {
      const rec = JSON.parse(d.data) as Record<string, unknown>;
      if (rec.stage !== "Won" && rec.stage !== "Lost") open += 1;
    }
    const text = "Weekly capacity digest: " + scheduled + " job" + (scheduled === 1 ? "" : "s") + " scheduled this week, " + open + " open deals.";
    await addNotification(ctx.db, text, "");
    return { ok: true, message: text, effects: [{ kind: "notification", message: "Weekly digest ready" }] };
  },

  // Approval routing, used by the built-in approval flow (not by editable
  // rule rows): create a task for the approver and notify them.
  "approval.notify_approver": async (ctx) => {
    const approver = typeof ctx.event.approver === "string" ? ctx.event.approver : "";
    const request = typeof ctx.event.request === "string" ? ctx.event.request : "Approval request";
    const due = typeof ctx.event.due === "string" && ctx.event.due ? ctx.event.due : localToday();
    if (!approver) {
      return { ok: false, message: "Approval request has no approver.", effects: [] };
    }
    const tasks = await readSeedTable(ctx.db, "projects:tasks");
    const title = "Approve: " + request;
    const exists = tasks ? tasks.rows.some((r) => String(r.cells[1]) === title && String(r.cells[2]) !== "Done") : false;
    const effects: AutomationEffect[] = [];
    if (!exists) {
      await addTask(ctx.db, title, approver, due, "High");
      effects.push({ kind: "task.created", message: "Task created for " + approver });
    }
    await addNotification(ctx.db, "Approval requested: " + request + " (approver " + approver + ")", ctx.event.recordRef ?? "");
    effects.push({ kind: "notification", message: "Approver notified" });
    return { ok: true, message: "Routed to " + approver + " for approval.", effects };
  },

  // Approval decided: tell the requester (as a notification; the request
  // rows carry no requester field, so this is a feed entry, not a DM).
  "approval.notify_requester": async (ctx) => {
    const request = typeof ctx.event.request === "string" ? ctx.event.request : "Approval request";
    const decision = typeof ctx.event.decision === "string" ? ctx.event.decision : "";
    await addNotification(ctx.db, "Approval " + decision.toLowerCase() + ": " + request, ctx.event.recordRef ?? "");
    return {
      ok: true,
      message: "Approval " + decision.toLowerCase() + " logged for " + request + ".",
      effects: [{ kind: "notification", message: "Decision logged" }],
    };
  },
};

export function resolveNativeAction(action: string): ((ctx: ActionContext) => Promise<ActionResult>) | null {
  return NATIVE_ACTIONS[action] ?? null;
}
