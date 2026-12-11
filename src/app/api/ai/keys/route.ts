// GET /api/ai/keys - list the company's connected AI providers.
// POST /api/ai/keys - connect a provider (provider picker + key).
// Admin only: API keys are company credentials. The list never
// includes a key value, only the provider, label, model, and the last
// four characters of the key. A key value is accepted on create and
// on update, encrypted before it is stored, and never returned.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import {
  AI_PROVIDERS,
  aiTableError,
  createApiKey,
  isAiProviderId,
  listApiKeys,
  logAiEvent,
  resolveEntity,
} from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    return authJson({
      keys: await listApiKeys(db, entity),
      providers: AI_PROVIDERS,
      entity,
    });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 500);
  }
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const entity = resolveEntity(session, typeof body.entity === "string" ? body.entity : null);
  const provider = typeof body.provider === "string" ? body.provider : "";
  if (!isAiProviderId(provider)) return authJson({ error: "Pick a provider first." }, 400);
  const key = typeof body.key === "string" ? body.key : "";
  if (!key.trim()) return authJson({ error: "Paste the API key." }, 400);
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    const created = await createApiKey(
      db,
      entity,
      {
        provider,
        label: typeof body.label === "string" ? body.label : "",
        model: typeof body.model === "string" ? body.model : "",
        endpoint: typeof body.endpoint === "string" ? body.endpoint : "",
        key,
      },
      session.name
    );
    await logAiEvent(db, session.name, `Connected ${created.providerLabel} (${created.label})`, entity);
    return authJson({ key: created }, 201);
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 400);
  }
}
