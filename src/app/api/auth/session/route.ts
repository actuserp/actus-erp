import { authJson, getSessionUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

// GET /api/auth/session — who is signed in right now, or 401.
// Returns { userId, name, role, entities, defaultEntity, email }.
export async function GET(request: Request) {
  const setCookies: string[] = [];
  const session = await getSessionUser(request, setCookies);
  if (!session) return authJson({ error: "Not signed in" }, 401, setCookies);
  return authJson(session, 200, setCookies);
}
