// PUT /api/ai/skills/[id] - update a skill.
// DELETE /api/ai/skills/[id] - delete a skill.
// A03 matrix: Staff and up may update team skills; delete needs
// Manager or Admin; Viewer and Contractor are read only.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { decidePermission } from "@/lib/permission-matrix";
import { resolveEntityStrict } from "@/lib/route-auth";
import {
  aiTableError,
  deleteSkill,
  logAiEvent,
  updateSkill,
} from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const entity = resolveEntityStrict(session, typeof body.entity === "string" ? body.entity : null);
  if (!entity) return authJson({ error: "You do not have access to that business." }, 403);
  if (!decidePermission({ role: session.role, action: "update", resource: "ai", entityAllowed: true }).allowed) {
    return authJson({ error: "Your role is read only." }, 403);
  }
  const db = getDb();
  try {
    const skill = await updateSkill(db, entity, id, {
      name: typeof body.name === "string" ? body.name : "",
      instructions: typeof body.instructions === "string" ? body.instructions : undefined,
      examples: typeof body.examples === "string" ? body.examples : undefined,
      contextNotes: typeof body.contextNotes === "string" ? body.contextNotes : undefined,
      memoryNotes: typeof body.memoryNotes === "string" ? body.memoryNotes : undefined,
      tools: typeof body.tools === "string" ? body.tools : undefined,
    });
    if (!skill) return authJson({ error: "Skill not found" }, 404);
    await logAiEvent(db, session.name, `Updated skill "${skill.name}"`, entity);
    return authJson({ skill });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 400);
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const { id } = await params;
  const entity = resolveEntityStrict(session, new URL(request.url).searchParams.get("entity"));
  if (!entity) return authJson({ error: "You do not have access to that business." }, 403);
  if (!decidePermission({ role: session.role, action: "delete", resource: "ai", entityAllowed: true }).allowed) {
    return authJson({ error: "Deleting a skill needs Manager or Admin." }, 403);
  }
  const db = getDb();
  try {
    const removed = await deleteSkill(db, entity, id);
    if (!removed) return authJson({ error: "Skill not found" }, 404);
    await logAiEvent(db, session.name, "Deleted a skill", entity);
    return authJson({ ok: true });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 400);
  }
}
