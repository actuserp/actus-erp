// GET /api/ai/tasks - the workflow tasks with their AI links.
// POST /api/ai/tasks - link a task to a skill and an API (either may
// be empty to clear that side of the link).
// DELETE /api/ai/tasks?taskId=... - remove a task's AI link.
// Any signed-in Active user: linking a task to a skill is team work,
// not a credential.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import {
  aiTableError,
  listTaskLinks,
  listWorkflowTasks,
  logAiEvent,
  removeTaskLink,
  resolveEntity,
  setTaskLink,
} from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    return authJson({
      tasks: await listWorkflowTasks(db),
      links: await listTaskLinks(db, entity),
      entity,
    });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 500);
  }
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const entity = resolveEntity(session, typeof body.entity === "string" ? body.entity : null);
  const taskId = typeof body.taskId === "string" ? body.taskId : "";
  if (!taskId) return authJson({ error: "Pick a task first." }, 400);
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    const link = await setTaskLink(
      db,
      entity,
      taskId,
      typeof body.skillId === "string" ? body.skillId : "",
      typeof body.apiKeyId === "string" ? body.apiKeyId : ""
    );
    await logAiEvent(db, session.name, `Linked a workflow task to its AI skill and API`, entity);
    return authJson({ link });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 400);
  }
}

export async function DELETE(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const params = new URL(request.url).searchParams;
  const entity = resolveEntity(session, params.get("entity"));
  const taskId = params.get("taskId") ?? "";
  if (!taskId) return authJson({ error: "Pick a task first." }, 400);
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    const removed = await removeTaskLink(db, entity, taskId);
    if (!removed) return authJson({ error: "That task has no AI link." }, 404);
    await logAiEvent(db, session.name, "Removed a task's AI link", entity);
    return authJson({ ok: true });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 400);
  }
}
