// /api/business-roles (R01/R02, Dec 16, 2026).
//
// Business roles are jobs, separate from login permission roles:
// this route never reads or writes a permission, and assigning a
// job grants no data access. The business comes from the request
// and must be one the session may open; asking for a business
// outside the session is refused outright, never a silent
// fallback to the default business. Identity is always the
// session's stable user id and permission role; names and roles
// in the body are ignored.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser, type SessionUser } from "@/lib/auth";
import { normalizeEntityTag } from "@/lib/company-access";
import {
  pendingHandoffs, acceptTransfer, applyDeparture, assignRole, createBusinessRole, departurePreview,
  endAssignment, escalateUnclaimedTransfers, ensureVacancyCoverageTask,
  jobDescriptionDraft, listNotificationOutbox, markOutboxSent,
  overCapacityReport, reassignApproval, reassignTask, rolesView,
  transferRunVisit, updateBusinessRole, type Actor,
} from "@/lib/business-roles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Body = Record<string, unknown>;
const text = (b: Body, k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
const actorOf = (session: SessionUser): Actor => ({
  id: session.userId, name: session.name, role: session.role,
});
const isManager = (session: SessionUser) =>
  session.role === "Admin" || session.role === "Owner" || session.role === "Manager";

/** The requested business, or null when it is outside the session. */
function permittedEntity(session: SessionUser, requested: string): string | null {
  const entity = normalizeEntityTag(requested || session.defaultEntity);
  return session.entities.includes(entity) ? entity : null;
}

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const params = new URL(request.url).searchParams;
  const entity = permittedEntity(session, params.get("entity") ?? "");
  if (!entity) return authJson({ error: "You do not have access to that business." }, 403);
  const db = getDb();
  const actor = actorOf(session);
  try {
    const view = params.get("view") ?? "roles";
    if (view === "departure-preview") {
      const userId = params.get("userId") ?? "";
      if (!userId) return authJson({ error: "Pick the person leaving or away." }, 400);
      return authJson({ ok: true, preview: await departurePreview(db, entity, userId) });
    }
    if (view === "job-description") {
      const roleId = params.get("roleId") ?? "";
      if (!roleId) return authJson({ error: "Pick a business role." }, 400);
      return authJson({ ok: true, draft: await jobDescriptionDraft(db, entity, roleId) });
    }
    if (view === "outbox") {
      if (!isManager(session)) return authJson({ error: "Admin or Manager only" }, 403);
      return authJson({ ok: true, outbox: await listNotificationOutbox(db, entity, params.get("status") ?? "") });
    }
    return authJson({
      ok: true,
      ...(await rolesView(db, entity, new Date().toISOString(), {
        ensureCoverageTasks: isManager(session), actor,
      })),
      pendingHandoffs: await pendingHandoffs(db, entity, actor.id),
      overCapacity: await overCapacityReport(db, entity),
    });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not load business roles." }, 400);
  }
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Body;
  try { body = (await request.json()) as Body; }
  catch { return authJson({ error: "Send a JSON body with an action." }, 400); }
  const entity = permittedEntity(session, text(body, "entity"));
  if (!entity) return authJson({ error: "You do not have access to that business." }, 403);
  const db = getDb();
  const actor = actorOf(session);
  const action = text(body, "action");
  // Role and assignment administration is manager work. Transfer
  // and acceptance carry their own authorization in the library:
  // a holder may hand off directly, and only the replacement (or
  // backup after escalation) may accept.
  const managerActions = new Set([
    "create-role", "update-role", "assign", "end-assignment",
    "vacancy-task", "escalate-unclaimed", "mark-outbox-sent", "apply-departure",
  ]);
  if (managerActions.has(action) && !isManager(session)) {
    return authJson({ error: "Admin or Manager only" }, 403);
  }
  try {
    if (action === "create-role") {
      return authJson({ ok: true, ...(await createBusinessRole(db, entity, {
        name: text(body, "name"), description: text(body, "description"),
      }, actor)) });
    }
    if (action === "update-role") {
      const status = text(body, "status");
      return authJson({ ok: true, ...(await updateBusinessRole(db, entity, text(body, "roleId"), {
        name: typeof body.name === "string" ? text(body, "name") : undefined,
        description: typeof body.description === "string" ? text(body, "description") : undefined,
        status: status === "active" || status === "archived" ? status : undefined,
      }, actor)) });
    }
    if (action === "assign") {
      const kind = text(body, "kind");
      if (kind !== "primary" && kind !== "backup") {
        return authJson({ error: "Assignment kind is primary or backup." }, 400);
      }
      return authJson({ ok: true, ...(await assignRole(db, entity, {
        businessRoleId: text(body, "businessRoleId"), userId: text(body, "userId"),
        kind, effectiveFrom: text(body, "effectiveFrom"),
        effectiveTo: text(body, "effectiveTo"),
        allocationPercent: Number(body.allocationPercent) || undefined,
        reason: text(body, "reason"),
      }, actor)) });
    }
    if (action === "end-assignment") {
      return authJson({ ok: true, ...(await endAssignment(db, entity, text(body, "assignmentId"), {
        effectiveTo: text(body, "effectiveTo"), reason: text(body, "reason"),
      }, actor)) });
    }
    if (action === "vacancy-task") {
      return authJson({ ok: true, ...(await ensureVacancyCoverageTask(db, entity, text(body, "roleId"), actor)) });
    }
    if (action === "departure-preview") {
      return authJson({ ok: true, preview: await departurePreview(db, entity, text(body, "userId")) });
    }
    if (action === "apply-departure") {
      return authJson({ ok: true, result: await applyDeparture(db, entity, {
        userId: text(body, "userId"), destinationUserId: text(body, "destinationUserId"),
        reason: text(body, "reason"), requestId: text(body, "requestId"),
      }, actor) });
    }
    if (action === "transfer") {
      return authJson({ ok: true, ...(await transferRunVisit(db, entity, {
        runId: text(body, "runId"), visitKey: text(body, "visitKey"),
        expectedRevision: Number(body.expectedRevision) || 0,
        destinationUserId: text(body, "destinationUserId"),
        destinationBusinessRoleId: text(body, "destinationBusinessRoleId"),
        fromUserId: text(body, "fromUserId"),
        reason: text(body, "reason"), requestId: text(body, "requestId"),
        acceptByMinutes: Number(body.acceptByMinutes) || undefined,
      }, actor)) });
    }
    if (action === "accept-transfer") {
      return authJson({ ok: true, ...(await acceptTransfer(db, entity, {
        transferId: text(body, "transferId"), requestId: text(body, "requestId"),
        sopAcknowledged: body.sopAcknowledged === true, sopId:text(body,"sopId"), sopVersion:text(body,"sopVersion"),
      }, actor)) });
    }
    if (action === "escalate-unclaimed") {
      return authJson({ ok: true, ...(await escalateUnclaimedTransfers(db, entity)) });
    }
    if (action === "reassign-approval") {
      return authJson({ ok: true, ...(await reassignApproval(db, entity, {
        approvalId: text(body, "approvalId"), toUserId: text(body, "toUserId"),
        reason: text(body, "reason"), requestId: text(body, "requestId"),
      }, actor)) });
    }
    if (action === "reassign-task") {
      return authJson({ ok: true, ...(await reassignTask(db, entity, {
        taskId: text(body, "taskId"), toUserId: text(body, "toUserId"),
        reason: text(body, "reason"), requestId: text(body, "requestId"),
      }, actor)) });
    }
    if (action === "mark-outbox-sent") {
      return authJson({ ok: true, ...(await markOutboxSent(db, entity, text(body, "outboxId"))) });
    }
    return authJson({ error: "Unknown action: " + action }, 400);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "That did not work." }, 400);
  }
}
