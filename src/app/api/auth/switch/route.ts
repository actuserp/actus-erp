import { getDb, type ActusDb } from "@/lib/db";
import {
  authJson,
  createRouteSupabaseClient,
  dummyVerify,
  failureDelayMs,
  getUserById,
  logAuthAudit,
  recordLoginFailure,
  sessionPayload,
  sleep,
  type RouteSupabaseClient,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

// POST /api/auth/switch — password-gated user switch. Given a target
// user id + THAT user's password, signs in as that user through
// Supabase Auth, replacing the current session cookies. This replaces
// the old free user switch: knowing a name is no longer enough.
// Failures return the same generic 401 as login, after the same delay,
// so the endpoint never reveals whether the target user has a login.
//
// Note: unlike the old local store, which deleted the previous
// session row, Supabase has no per-session revoke from the client:
// the previous browser session's tokens stay valid server-side until
// they expire. The browser itself only keeps the new session, because
// the cookies are overwritten.
export async function POST(request: Request) {
  let body: { userId?: unknown; password?: unknown };
  try {
    body = (await request.json()) as { userId?: unknown; password?: unknown };
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const userId = typeof body.userId === "string" ? body.userId : "";
  const password = typeof body.password === "string" ? body.password : "";
  const fail = async () => {
    await recordLoginFailure("switch:" + userId);
    await sleep(await failureDelayMs("switch:" + userId));
    return authJson({ error: "Invalid password" }, 401);
  };
  if (!userId || !password) return fail();
  let db: ActusDb;
  try {
    db = getDb();
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Database is not set up yet" }, 500);
  }
  const user = await getUserById(db, userId);
  if (!user || user.status !== "Active" || !user.email) {
    dummyVerify(password);
    return fail();
  }
  let routeClient: RouteSupabaseClient;
  try {
    routeClient = createRouteSupabaseClient(request);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Supabase Auth is not configured" }, 500);
  }
  const { error } = await routeClient.supabase.auth.signInWithPassword({ email: user.email, password });
  if (error) {
    dummyVerify(password);
    return fail();
  }
  await logAuthAudit(db, user.id, user.name, "Signed in via user switch");
  return authJson({ ok: true, user: await sessionPayload(db, user) }, 200, routeClient.setCookies);
}
