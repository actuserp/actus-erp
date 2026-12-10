// PUT /api/ai/skills/[id] - update a skill.
// DELETE /api/ai/skills/[id] - delete a skill.
// Any signed-in Active user: skills are team content, not credentials.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import {
  aiTableError,
  deleteSkill,
  logAiEvent,
  resolveEntity,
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
  const entity = resolveEntity(session, typeof body.entity === "string" ? body.entity : null);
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
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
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
