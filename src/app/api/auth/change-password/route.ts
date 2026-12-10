import { getDb, type ActusDb } from "@/lib/db";
import {
  authJson,
  createRouteSupabaseClient,
  createServiceRoleClient,
  findSupabaseUserByEmail,
  getSessionUser,
  getUserById,
  isValidEmail,
  logAuthAudit,
  MIN_PASSWORD_LENGTH,
  setUserEmailCell,
  type RouteSupabaseClient,
  type SupabaseAuthUser,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

// POST /api/auth/change-password — requires a valid session.
//   { currentPassword, newPassword } — the signed-in user changes their
//   own password; the current password must verify first (checked by
//   re-authenticating through Supabase Auth), then the password is
//   updated on their own Supabase user.
//   { userId, newPassword } — an Admin resets another user's password
//   via the service-role admin API; no current password is needed,
//   because the Admin does not know it. When the target has no Supabase
//   Auth user yet (never set up), the Admin must also supply { email }:
//   the reset creates the Auth user and sets the login email at the
//   same time, so a user can be given a login from Settings.
// A non-Admin asking to change someone else's password gets 403.
export async function POST(request: Request) {
  const setCookies: string[] = [];
  const session = await getSessionUser(request, setCookies);
  if (!session) return authJson({ error: "Not signed in" }, 401, setCookies);
  let body: { currentPassword?: unknown; newPassword?: unknown; userId?: unknown; email?: unknown };
  try {
    body = (await request.json()) as { currentPassword?: unknown; newPassword?: unknown; userId?: unknown; email?: unknown };
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    return authJson({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` }, 400);
  }
  const targetId = typeof body.userId === "string" && body.userId ? body.userId : session.userId;
  const isSelf = targetId === session.userId;
  if (!isSelf && session.role !== "Admin") {
    return authJson({ error: "Only an Admin can change another user's password" }, 403);
  }
  let db: ActusDb;
  try {
    db = getDb();
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Database is not set up yet" }, 500);
  }
  const target = await getUserById(db, targetId);
  if (!target) return authJson({ error: "User not found" }, 404);
  if (isSelf) {
    if (!target.email) return authJson({ error: "No login email is set for this user" }, 400);
    let routeClient: RouteSupabaseClient;
    try {
      routeClient = createRouteSupabaseClient(request);
    } catch (err) {
      return authJson({ error: err instanceof Error ? err.message : "Supabase Auth is not configured" }, 500);
    }
    // Re-authenticate with the current password: this both verifies it
    // and leaves the client holding a fresh session for the update.
    const { error: verifyError } = await routeClient.supabase.auth.signInWithPassword({
      email: target.email,
      password: typeof body.currentPassword === "string" ? body.currentPassword : "",
    });
    if (verifyError) {
      return authJson({ error: "Current password is incorrect" }, 401, routeClient.setCookies);
    }
    const { error: updateError } = await routeClient.supabase.auth.updateUser({ password: newPassword });
    if (updateError) {
      return authJson({ error: "Could not change the password: " + updateError.message }, 400, routeClient.setCookies);
    }
    setCookies.push(...routeClient.setCookies);
  } else {
    let serviceClient: ReturnType<typeof createServiceRoleClient>;
    try {
      serviceClient = createServiceRoleClient();
    } catch (err) {
      return authJson({ error: err instanceof Error ? err.message : "SUPABASE_SERVICE_ROLE_KEY is not set" }, 500);
    }
    let authUser: SupabaseAuthUser | null = null;
    try {
      authUser = target.email ? await findSupabaseUserByEmail(target.email) : null;
    } catch (err) {
      return authJson({ error: err instanceof Error ? err.message : "Could not look up the login" }, 500);
    }
    if (authUser) {
      const { error: updateError } = await serviceClient.auth.admin.updateUserById(authUser.id, {
        password: newPassword,
      });
      if (updateError) {
        return authJson({ error: "Could not reset the password: " + updateError.message }, 400);
      }
    } else {
      const email = typeof body.email === "string" ? body.email.trim() : "";
      if (!isValidEmail(email)) {
        return authJson({ error: "An email address is required to set up this user's login" }, 400);
      }
      const { error: createError } = await serviceClient.auth.admin.createUser({
        email,
        password: newPassword,
        email_confirm: true,
        user_metadata: { actus_user_id: targetId },
      });
      if (createError) {
        return authJson({ error: "Could not create the login: " + createError.message }, 400);
      }
      await setUserEmailCell(db, targetId, email);
    }
  }
  await logAuthAudit(db, target.id, target.name, "Password changed", session.name);
  return authJson({ ok: true }, 200, setCookies);
}
