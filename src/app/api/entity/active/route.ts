import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

// The active entity, persisted per user on the server (Dec 12, 2026
// sweep: a reload reset Demo back to Entity 2). GET answers the
// stored entity for the signed-in or identified caller, POST stores
// a new one after checking it is a real entity. The client reads
// this on boot and writes it on every entity switch; local storage
// alone was not surviving the reload path.
async function callerKey(request: Request, actor?: string | null): Promise<string | null> {
  const db = getDb();
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, actor);
  if (!caller) return null;
  return "active-entity:" + (caller.userId || caller.name);
}

export async function GET(request: Request) {
  const actor = new URL(request.url).searchParams.get("asUser");
  const key = await callerKey(request, actor);
  if (!key) return jsonResponse({ ok: true, entity: null });
  const db = getDb();
  try {
    const row = (await db.prepare("SELECT value FROM meta WHERE key = ?").get(key)) as
      | { value: string }
      | undefined;
    return jsonResponse({ ok: true, entity: row?.value || null });
  } catch {
    return jsonResponse({ ok: true, entity: null });
  }
}

export async function POST(request: Request) {
  const body = (await request.json()) as { entity?: string; actor?: string };
  if (typeof body.entity !== "string" || body.entity.trim() === "") {
    return jsonResponse({ error: "entity required" }, 400);
  }
  const entity = body.entity.trim();
  const key = await callerKey(request, body.actor);
  if (!key) return jsonResponse({ error: "Not signed in" }, 401);
  const db = getDb();
  const rows = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'")
    .all()) as { cells: string }[];
  const known = rows.some((r) => {
    try {
      return String((JSON.parse(r.cells) as unknown[])[1] ?? "") === entity;
    } catch {
      return false;
    }
  });
  if (rows.length > 0 && !known) return jsonResponse({ error: "That business is not recognized." }, 400);
  await db
    .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value")
    .run(key, entity);
  return jsonResponse({ ok: true, entity });
}
