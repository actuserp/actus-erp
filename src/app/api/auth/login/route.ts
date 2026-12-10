import { getDb, type ActusDb } from "@/lib/db";
import {
  authJson,
  clearLoginFailures,
  createRouteSupabaseClient,
  dummyVerify,
  failureDelayMs,
  getUserByEmail,
  logAuthAudit,
  recordLoginFailure,
  sessionPayload,
  sleep,
  type RouteSupabaseClient,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

// POST /api/auth/login — { email, password }. Signs in through
// Supabase Auth and sets the Supabase session cookies on success.
// Failures always return the same generic 401 (never reveals whether
// the email exists, or whether the profile is missing/inactive),
// after a short delay plus a dummy hash check for unknown emails, so
// a missing email costs the same time as a wrong password.
export async function POST(request: Request) {
  let body: { email?: unknown; password?: unknown };
  try {
    body = (await request.json()) as { email?: unknown; password?: unknown };
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const fail = async () => {
    await recordLoginFailure(email);
    await sleep(await failureDelayMs(email));
    return authJson({ error: "Invalid email or password" }, 401);
  };
  if (!email || !password) return fail();
  // Profile first: a Supabase user with no users:users row (or a
  // non-Active status) is not a session user, so do not mint a
  // Supabase session for them at all.
  let db: ActusDb;
  try {
    db = getDb();
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Database is not set up yet" }, 500);
  }
  const profile = await getUserByEmail(db, email);
  if (!profile || profile.status !== "Active") {
    dummyVerify(password);
    return fail();
  }
  let routeClient: RouteSupabaseClient;
  try {
    routeClient = createRouteSupabaseClient(request);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Supabase Auth is not configured" }, 500);
  }
  const { error } = await routeClient.supabase.auth.signInWithPassword({ email, password });
  if (error) {
    dummyVerify(password);
    return fail();
  }
  await clearLoginFailures(email);
  await logAuthAudit(db, profile.id, profile.name, "Signed in");
  return authJson({ ok: true, user: await sessionPayload(db, profile) }, 200, routeClient.setCookies);
}
