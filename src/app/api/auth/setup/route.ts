import { getDb, type ActusDb } from "@/lib/db";
import {
  authJson,
  bootstrapSecretConfigured,
  clearLoginFailures,
  createRouteSupabaseClient,
  createServiceRoleClient,
  DEFAULT_ADMIN_ID,
  ensureUsersEmailColumn,
  getUserById,
  isValidBootstrapSecret,
  isValidEmail,
  logAuthAudit,
  MIN_PASSWORD_LENGTH,
  sessionPayload,
  setUserEmailCell,
  supabaseAuthUsersExist,
  BOOTSTRAP_SECRET_HEADER,
  type RouteSupabaseClient,
} from "@/lib/auth";
import type { SupabaseClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";

// POST /api/auth/setup — first-run only, and only with the bootstrap
// secret. The request must carry ACTUS_BOOTSTRAP_SECRET, either as
// the x-actus-bootstrap-secret header or as a `bootstrapSecret` body
// field, matching the server env var. Setup is allowed only when no
// Supabase Auth users exist yet; once any user exists it refuses
// with 409, so setup can never overwrite or reset an existing login.
// Creating the first admin creates a Supabase Auth user linked to
// users:users u1 (email match + actus_user_id metadata), writes the
// email cell, and signs them in.
export async function POST(request: Request) {
  let body: { email?: unknown; password?: unknown; bootstrapSecret?: unknown };
  try {
    body = (await request.json()) as { email?: unknown; password?: unknown; bootstrapSecret?: unknown };
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  if (!bootstrapSecretConfigured()) {
    return authJson(
      { error: "First-run setup is not configured: set ACTUS_BOOTSTRAP_SECRET in the server environment, then restart the app." },
      500
    );
  }
  const presented =
    request.headers.get(BOOTSTRAP_SECRET_HEADER) ??
    (typeof body.bootstrapSecret === "string" ? body.bootstrapSecret : null);
  if (!isValidBootstrapSecret(presented)) {
    return authJson({ error: "Invalid bootstrap secret" }, 403);
  }
  let alreadySetUp: boolean;
  try {
    alreadySetUp = await supabaseAuthUsersExist();
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not check Supabase Auth users" }, 500);
  }
  if (alreadySetUp) {
    return authJson({ error: "Setup is already complete" }, 409);
  }
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!isValidEmail(email)) return authJson({ error: "A valid email address is required" }, 400);
  if (password.length < MIN_PASSWORD_LENGTH) {
    return authJson({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` }, 400);
  }
  let db: ActusDb;
  try {
    db = getDb();
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Database is not set up yet" }, 500);
  }
  await ensureUsersEmailColumn(db);
  const admin = await getUserById(db, DEFAULT_ADMIN_ID);
  if (!admin) return authJson({ error: "Default Admin user not found" }, 500);
  let serviceClient: SupabaseClient;
  try {
    serviceClient = createServiceRoleClient();
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "SUPABASE_SERVICE_ROLE_KEY is not set" }, 500);
  }
  const { error: createError } = await serviceClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { actus_user_id: DEFAULT_ADMIN_ID },
  });
  if (createError) {
    return authJson({ error: "Could not create the admin login: " + createError.message }, 400);
  }
  await setUserEmailCell(db, DEFAULT_ADMIN_ID, email);
  let routeClient: RouteSupabaseClient;
  try {
    routeClient = createRouteSupabaseClient(request);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Supabase Auth is not configured" }, 500);
  }
  const { error: signInError } = await routeClient.supabase.auth.signInWithPassword({ email, password });
  if (signInError) {
    return authJson(
      { error: "Admin login created. Sign in with the new credentials: " + signInError.message },
      500
    );
  }
  await clearLoginFailures(email);
  await logAuthAudit(db, DEFAULT_ADMIN_ID, admin.name, "Signed in (first-run setup)");
  return authJson({ ok: true, user: await sessionPayload(db, admin) }, 200, routeClient.setCookies);
}
