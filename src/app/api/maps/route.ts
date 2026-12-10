import { getMapsDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { loadMaps } from "@/lib/state";

export const dynamic = "force-dynamic";

// Process maps, stored in the separate maps database so a reseed
// of the main database never wipes a map the user built. GET lists
// every saved map; POST upserts one map (all four phases).
export async function GET() {
  return jsonResponse({ maps: loadMaps(getMapsDb()) });
}

type Graph = { nodes: unknown[]; edges: unknown[]; steps: unknown[] };

export async function POST(request: Request) {
  const body = (await request.json()) as {
    id?: string;
    title?: string;
    seedKey?: string | null;
    current?: Graph;
    afterA?: Graph | null;
    afterB?: Graph | null;
    afterC?: Graph | null;
    entity?: string | null;
  };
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
  const db = getMapsDb();
  const today = new Date().toISOString().slice(0, 10);
  db.prepare(
    `INSERT INTO process_maps (id, title, seed_key, current_json, after_a_json, after_b_json, after_c_json, updated_at, entity)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title,
       seed_key = excluded.seed_key,
       current_json = excluded.current_json,
       after_a_json = excluded.after_a_json,
       after_b_json = excluded.after_b_json,
       after_c_json = excluded.after_c_json,
       updated_at = excluded.updated_at,
       entity = excluded.entity`
  ).run(
    body.id,
    body.title,
    body.seedKey ?? null,
    JSON.stringify(body.current),
    body.afterA ? JSON.stringify(body.afterA) : null,
    body.afterB ? JSON.stringify(body.afterB) : null,
    body.afterC ? JSON.stringify(body.afterC) : null,
    today,
    // ENTITY SCOPING (Stream 3): a tree belongs to one entity. A save
    // with no entity keeps the working default, Entity 1.
    typeof body.entity === "string" && body.entity ? body.entity : "Entity 1"
  );
  return jsonResponse({ ok: true, updatedAt: today });
}
