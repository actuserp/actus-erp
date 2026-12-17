// /api/work-queue (R03): the one server work-queue projection for
// the active business. My Day, the process tree badges, and the
// constraint drilldown all read this shape; the revision lets a
// client tell whether anything changed without diffing rows.
// Session gated and scoped to a business the user may access.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";

import { loadWorkQueue, workQueueForUser } from "@/lib/work-queue";
import {
  getHomePreference,
  personalUserKey,
  setHomePreference,
} from "@/lib/personal-layout";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const params = new URL(request.url).searchParams;
  const entity = (params.get("entity") ?? session.defaultEntity).trim();
  if (!entity || !session.entities.includes(entity)) return authJson({ error: "Business access required." }, 403);
  try {
    const queue = await loadWorkQueue(db, entity);
    const home = await getHomePreference(db, {
      entity,
      userKey: personalUserKey(session),
      role: session.role,
    });
    return authJson({
      entity, queue,
      mine: workQueueForUser(queue, {
        id: session.userId, name: session.name, role: session.role,
      }),
      home,
    });
  } catch (err) {
    return authJson(
      { error: err instanceof Error ? err.message : "Could not read the work queue." },
      502
    );
  }
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Send a JSON body with an action." }, 400);
  }
  const entity = (typeof body.entity === "string" ? body.entity : session.defaultEntity).trim();
  if (!entity || !session.entities.includes(entity)) return authJson({ error: "Business access required." }, 403);
  try {
    if (body.action === "set-home") {
      const home = await setHomePreference(getDb(), {
        entity,
        userKey: personalUserKey(session),
        home: typeof body.home === "string" ? body.home : "",
      });
      return authJson({ ok: true, entity, home });
    }
    return authJson({ error: "Unknown action." }, 400);
  } catch (err) {
    return authJson(
      { error: err instanceof Error ? err.message : "Could not save that change." },
      400
    );
  }
}
