import { getDb, getMapsDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { listVerticalDemos, loadVerticalDemo } from "@/lib/demo-loader";
import { getSessionUser, supabaseAuthConfigured } from "@/lib/auth";

export const dynamic = "force-dynamic";

// Demo accounts: list the loadable verticals and the demo entities that
// exist, and load one vertical's demo data into a fresh entity.
//   GET  -> { verticals: [{slug, name, listRows, shipWeek, modulesOff, entityTag}], demoEntities: [{tag, legalName}] }
//   POST { vertical, entityTag?, user? } -> { ok, entityTag, entityId, legalName, counts }
//        or { error } with 409 when the named target entity already has
//        data, 400 for an unknown vertical or a missing entity.
// The loader never wipes data: a named target must exist and be empty,
// otherwise a fresh demo entity is created. This is the same entry point
// the Stream 4 onboarding wizard calls (loadVerticalDemo in
// src/lib/demo-loader.ts).
export async function GET() {
  const db = getDb();
  const entities = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'").all()) as {
    cells: string;
  }[];
  const demoEntities = entities
    .map((r) => JSON.parse(r.cells) as unknown[])
    .filter((cells) => String(cells[8] || "") === "Demo")
    .map((cells) => ({ tag: String(cells[1]), legalName: String(cells[2]) }));
  return jsonResponse({ verticals: listVerticalDemos(), demoEntities });
}

export async function POST(request: Request) {
  const body = (await request.json()) as { vertical?: string; entityTag?: string; user?: string };
  if (typeof body.vertical !== "string" || !body.vertical) {
    return jsonResponse({ error: "vertical is required" }, 400);
  }
  // Security review high 2: loading a demo creates a business and
  // grants access to it, the same class of action as adding an
  // entity, so it takes a signed-in Admin. Middleware only proves
  // some Supabase session exists; the profile and role are checked
  // here, and the access grant goes to the session user, never to
  // a name in the body. With no auth configured (local
  // development) the previous behaviour stays.
  let user = body.user;
  if (supabaseAuthConfigured()) {
    const session = await getSessionUser(request);
    if (!session) return jsonResponse({ error: "Not signed in" }, 401);
    if (session.role !== "Admin") {
      return jsonResponse({ error: "Only an admin can load a demo company." }, 403);
    }
    user = session.name;
  }
  try {
    const result = await loadVerticalDemo(getDb(), getMapsDb(), body.vertical, {
      entityTag: body.entityTag,
      user,
    });
    return jsonResponse(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /already has data|already exists|already loaded/.test(message) ? 409 : 400;
    return jsonResponse({ error: message }, status);
  }
}
