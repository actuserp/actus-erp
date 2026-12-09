import { getDb, type ActusDb } from "@/lib/db";
import { authJson, createRouteSupabaseClient, getSessionUser, logAuthAudit, type RouteSupabaseClient } from "@/lib/auth";

export const dynamic = "force-dynamic";

// POST /api/auth/logout — ends the Supabase session and clears the
// session cookies. Idempotent: with no valid session it still clears
// the cookies and returns ok. The stale actus_session cookie from
// the old hand-rolled auth is cleared too, for browsers upgrading
// from the pre-Supabase build.
export async function POST(request: Request) {
  const setCookies: string[] = [];
  const session = await getSessionUser(request, setCookies);
  let routeClient: RouteSupabaseClient | null = null;
  try {
    routeClient = createRouteSupabaseClient(request);
  } catch {
    routeClient = null;
  }
  if (routeClient) {
    await routeClient.supabase.auth.signOut();
    setCookies.push(...routeClient.setCookies);
  }
  if (session) {
    try {
      const db = getDb();
      await logAuthAudit(db, session.userId, session.name, "Signed out");
    } catch {
      // Audit is best-effort; logout still succeeds.
    }
  }
  setCookies.push("actus_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  return authJson({ ok: true }, 200, setCookies);
}
