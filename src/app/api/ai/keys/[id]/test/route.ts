// POST /api/ai/keys/[id]/test - test that a stored key reaches its
// provider. Admin only. The key is decrypted in memory for the test
// and never appears in the response.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import {
  aiProvider,
  aiTableError,
  getDecryptedApiKey,
  resolveEntity,
  testProviderConnection,
} from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const { id } = await params;
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const entity = resolveEntity(session, typeof body.entity === "string" ? body.entity : null);
  const db = getDb();
  try {
    const found = await getDecryptedApiKey(db, entity, id);
    if (!found) return authJson({ error: "API key not found" }, 404);
    const provider = aiProvider(found.key.provider);
    if (!provider) return authJson({ error: "Unknown AI provider." }, 400);
    const result = await testProviderConnection(provider, found.key, found.secret);
    return authJson(result);
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 400);
  }
}
