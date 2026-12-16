// /api/personal-layout (review C1): my private pins and their
// order, per business. Any signed-in employee may save only
// their own layout; the user key comes from the session, never
// the body. The shared team layout stays editor-only through
// /api/workspace-tabs.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import {
  listPersonalLayouts,
  personalUserKey,
  personalUserKeys,
  setPersonalLayout,
} from "@/lib/personal-layout";
import { callerFromSession, isDisplayNameUnique } from "@/lib/column-access";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const caller = callerFromSession(session);
  const nameUnique = await isDisplayNameUnique(db, caller.name);
  return authJson({
    ok: true,
    layouts: await listPersonalLayouts(db, personalUserKeys(caller, { nameUnique })),
  });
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
  const entity = typeof body.entity === "string" ? body.entity.trim() : "";
  if (!entity) return authJson({ error: "Pick a business first." }, 400);
  if (session.entities.length && !session.entities.includes(entity)) {
    return authJson({ error: "That business is not in your access." }, 403);
  }
  try {
    const pins = await setPersonalLayout(getDb(), {
      entity,
      userKey: personalUserKey(session),
      pins: body.pins,
    });
    return authJson({ ok: true, entity, pins });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not save your layout." }, 400);
  }
}
