import { getMapsDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { jsonResponse } from "@/lib/crm-server";
import { loadMaps } from "@/lib/state";
import { saveMap, deleteMap, MapConflictError, type MapGraph } from "@/lib/maps";
import { CompanyAccessError } from "@/lib/company-access";

export const dynamic = "force-dynamic";

// Builder canvases and the one process tree spine (Batch A P0):
// session required, company-scoped reads
// and writes, awaited commit, stale-edit rejection by revision.
// A signed-out caller gets 401 and no map data.
export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return jsonResponse({ error: "Not signed in" }, 401);
  return jsonResponse({ maps: await loadMaps(getMapsDb(), session.entities) });
}

export async function DELETE(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return jsonResponse({ error: "Not signed in" }, 401);
  if (session.role !== "Admin" && session.role !== "Manager") {
    return jsonResponse({ error: "Admin or Manager only" }, 403);
  }
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!id) return jsonResponse({ error: "id required" }, 400);
  try {
    const deleted = await deleteMap(getMapsDb(), id, session.entities);
    if (!deleted) return jsonResponse({ error: "That process tree does not belong to this business." }, 404);
    return jsonResponse({ ok: true, id });
  } catch (err) {
    if (err instanceof CompanyAccessError) return jsonResponse({ error: err.message }, 403);
    return jsonResponse({ error: "Could not delete that process tree." }, 500);
  }
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return jsonResponse({ error: "Not signed in" }, 401);
  // Security review high 8: read-only roles never overwrite a map.
  // (Deleting one stays Admin/Manager, above.)
  if (session.role === "Viewer" || session.role === "Contractor" || !session.role.trim()) {
    return jsonResponse({ error: "Your role is read only." }, 403);
  }
  let body: {
    id?: string;
    title?: string;
    seedKey?: string | null;
    current?: MapGraph;
    entity?: string | null;
    revision?: number | null;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  const raw = body as Record<string, unknown>;
  if (raw.afterA != null || raw.afterB != null || raw.afterC != null) {
    return jsonResponse(
      { error: "Actus keeps the Current state only. Alternate designs belong to the BPIC diagnostic and are not saved here." },
      400
    );
  }
  if (
    typeof body.id !== "string" ||
    !body.id ||
    typeof body.title !== "string" ||
    !body.current ||
    !Array.isArray(body.current.nodes) ||
    !Array.isArray(body.current.edges) ||
    !Array.isArray(body.current.steps)
  ) {
    return jsonResponse({ error: "id, title and a current graph are required" }, 400);
  }
  try {
    const saved = await saveMap(
      getMapsDb(),
      {
        id: body.id,
        title: body.title,
        seedKey: body.seedKey ?? null,
        current: body.current,
        entity: body.entity ?? session.defaultEntity,
        revision: typeof body.revision === "number" ? body.revision : null,
      },
      session.entities,
      session.role
    );
    return jsonResponse(saved);
  } catch (err) {
    if (err instanceof MapConflictError) {
      return jsonResponse({ error: err.message, currentRevision: err.currentRevision }, 409);
    }
    if (err instanceof CompanyAccessError) return jsonResponse({ error: err.message }, 403);
    return jsonResponse(
      { error: "Could not save that process tree. Nothing was saved; try again." },
      500
    );
  }
}
