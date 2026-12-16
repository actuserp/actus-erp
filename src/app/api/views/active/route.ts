import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import {
  canEditTeamLayout,
  personalUserKey,
  setPersonalActiveView,
} from "@/lib/personal-layout";

export const dynamic = "force-dynamic";

// Switch the active view tab for a database (review C1).
//
// Default scope is personal: the choice is stored per business,
// user, and database in user_active_views, so two people keep
// different default views of the same database. The team default
// in active_views changes only with scope "team", and only a
// workspace editor (Admin, Finance, Manager, Field lead) may set
// it. Sharing a layout is explicit, never a side effect of
// clicking a view tab.
export async function POST(request: Request) {
  const body = (await request.json()) as {
    dbKey?: string;
    viewId?: string;
    entity?: string;
    scope?: string;
    actor?: string;
  };
  if (typeof body.dbKey !== "string" || typeof body.viewId !== "string") {
    return jsonResponse({ error: "dbKey and viewId required" }, 400);
  }
  const db = getDb();
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, body.actor);
  if (body.scope === "team") {
    if (!caller || !canEditTeamLayout(caller.role)) {
      return jsonResponse(
        { error: "Only Admin, Finance, Manager, or Field lead can change the team default view." },
        403
      );
    }
    await db
      .prepare(
        "INSERT INTO active_views (db_key, view_id) VALUES (?, ?) ON CONFLICT (db_key) DO UPDATE SET view_id = EXCLUDED.view_id"
      )
      .run(parsed.key, body.viewId);
    return jsonResponse({ ok: true, scope: "team" });
  }
  const userKey = personalUserKey(caller);
  if (!userKey) return jsonResponse({ error: "Not signed in" }, 401);
  const entity =
    (typeof body.entity === "string" && body.entity.trim()) ||
    caller?.defaultEntity ||
    caller?.entities?.[0] ||
    "Entity 1";
  if (caller?.entities?.length && !caller.entities.includes(entity)) {
    return jsonResponse({ error: "That business is not in your access." }, 403);
  }
  try {
    await setPersonalActiveView(db, { entity, userKey, dbKey: parsed.key, viewId: body.viewId });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : "Could not save your view." },
      400
    );
  }
  return jsonResponse({ ok: true, scope: "personal", entity });
}
