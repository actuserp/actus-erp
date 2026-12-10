// PUT /api/ai/keys/[id] - rename a key, change its model or endpoint,
// or replace the key itself (send a new key value; leave it blank to
// keep the current one).
// DELETE /api/ai/keys/[id] - remove a key. Tasks and settings that
// pointed at it fall back to empty.
// Admin only. A key value is never returned.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import {
  aiTableError,
  deleteApiKey,
  logAiEvent,
  resolveEntity,
  updateApiKey,
} from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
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
    const updated = await updateApiKey(db, entity, id, {
      label: typeof body.label === "string" ? body.label : undefined,
      model: typeof body.model === "string" ? body.model : undefined,
      endpoint: typeof body.endpoint === "string" ? body.endpoint : undefined,
      key: typeof body.key === "string" ? body.key : undefined,
    });
    if (!updated) return authJson({ error: "API key not found" }, 404);
    await logAiEvent(db, session.name, `Updated the ${updated.providerLabel} key (${updated.label})`, entity);
    return authJson({ key: updated });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 400);
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const { id } = await params;
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  const db = getDb();
  try {
    const removed = await deleteApiKey(db, entity, id);
    if (!removed) return authJson({ error: "API key not found" }, 404);
    await logAiEvent(db, session.name, "Removed an API key", entity);
    return authJson({ ok: true });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 400);
  }
}
