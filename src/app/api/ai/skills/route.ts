// GET /api/ai/skills - list the company's skills.
// POST /api/ai/skills - create a skill.
// Any signed-in Active user may read and write skills: a skill is
// team content the business writes, not a credential. API keys and
// company settings are admin-only instead (see the keys and settings
// routes). Keys never appear in any response here.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import {
  aiTableError,
  createSkill,
  listSkills,
  logAiEvent,
  resolveEntity,
} from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    return authJson({ skills: await listSkills(db, entity), entity });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 500);
  }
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
  const entity = resolveEntity(session, typeof body.entity === "string" ? body.entity : null);
  const name = typeof body.name === "string" ? body.name : "";
  if (!name.trim()) return authJson({ error: "A skill needs a name." }, 400);
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    const skill = await createSkill(
      db,
      entity,
      {
        name,
        instructions: typeof body.instructions === "string" ? body.instructions : "",
        examples: typeof body.examples === "string" ? body.examples : "",
        contextNotes: typeof body.contextNotes === "string" ? body.contextNotes : "",
        memoryNotes: typeof body.memoryNotes === "string" ? body.memoryNotes : "",
        tools: typeof body.tools === "string" ? body.tools : "",
      },
      session.name
    );
    await logAiEvent(db, session.name, `Created skill "${skill.name}"`, entity);
    return authJson({ skill }, 201);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : aiTableError(err) }, 400);
  }
}
