import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { fullSchema, jsonResponse, parseDbKey } from "@/lib/crm-server";
import { getColumnAccess, resolveActingUser, setColumnAccess, ADMIN_ROLE } from "@/lib/column-access";

export const dynamic = "force-dynamic";

// Set one column's access (who can see it, who can edit it). Admin
// only: the caller must be identified (Supabase session, else the
// `actor` name the client sends) and hold the Admin role. All four
// lists empty means the default (everyone), so the rule row is deleted.
// A column with no rule is open to everyone, so there is nothing to
// "get" that the boot payload does not already carry.
export async function POST(request: Request) {
  const body = (await request.json()) as {
    dbKey?: string;
    colId?: string;
    viewRoles?: string[];
    viewUsers?: string[];
    editRoles?: string[];
    editUsers?: string[];
    actor?: string;
  };
  if (typeof body.dbKey !== "string" || typeof body.colId !== "string") {
    return jsonResponse({ error: "dbKey and colId required" }, 400);
  }
  const db = getDb();
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, body.actor);
  if (!caller) return authJson({ error: "Not signed in" }, 401);
  if (caller.role !== ADMIN_ROLE) return authJson({ error: "Only an admin can change column access." }, 403);
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  const cols = await fullSchema(db, parsed);
  if (!cols.some((c) => c.id === body.colId)) return jsonResponse({ error: "unknown column" }, 404);
  const rule = await setColumnAccess(db, parsed.key, body.colId, {
    viewRoles: body.viewRoles,
    viewUsers: body.viewUsers,
    editRoles: body.editRoles,
    editUsers: body.editUsers,
  });
  return jsonResponse({ ok: true, rule });
}

export async function GET(request: Request) {
  const dbKey = new URL(request.url).searchParams.get("dbKey");
  const colId = new URL(request.url).searchParams.get("colId");
  if (!dbKey || !colId) return jsonResponse({ error: "dbKey and colId required" }, 400);
  const db = getDb();
  const parsed = await parseDbKey(db, dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  return jsonResponse({ ok: true, rule: await getColumnAccess(db, parsed.key, colId) });
}
