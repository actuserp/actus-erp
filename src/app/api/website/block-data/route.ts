// Live block data for the editor preview: jobs and database-section
// records, scoped to a business the caller may access.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { resolveConstraintEntity } from "@/lib/constraints";
import { validatePuckData } from "@/lib/website/puck-data";
import { loadWebsiteBlockData } from "@/lib/website/builder-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "request body must be JSON" }, 400);
  }
  const data = validatePuckData(body.data);
  if (!data) return authJson({ error: "data must be Puck JSON" }, 400);
  const entity = resolveConstraintEntity(session, typeof body.entity === "string" ? body.entity : null);
  const blockData = await loadWebsiteBlockData(getDb(), data, entity);
  return authJson({ blockData });
}
