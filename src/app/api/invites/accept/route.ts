import { getDb } from "@/lib/db";
import {
  authJson,
  clearLoginFailures,
  createRouteSupabaseClient,
  createServiceRoleClient,
  failureDelayMs,
  findSupabaseUserByEmail,
  recordLoginFailure,
  sleep,
} from "@/lib/auth";
import { acceptInvite, hashInviteToken } from "@/lib/invites";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/invites/accept, { token, name, password }. Public by
// design: the invite token is the credential, the same shape as a
// signing link. Accepting creates the login through Supabase Auth
// with the service role key, joins the business with the invited
// role, and signs the person in when the password was just set.
// An email with an existing login keeps its password, and the
// answer asks the person to sign in as usual. Failed accepts take
// the same growing delay as failed sign-ins, keyed by the token
// hash. The token value never enters logs or audit entries.

export async function POST(request: Request) {
  let body: { token?: unknown; name?: unknown; password?: unknown };
  try {
    body = (await request.json()) as { token?: unknown; name?: unknown; password?: unknown };
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const token = typeof body.token === "string" ? body.token : "";
  const name = typeof body.name === "string" ? body.name : "";
  const password = typeof body.password === "string" ? body.password : "";
  try {
    const result = await acceptInvite(getDb(), token, { name, password }, {
      findAuthUser: async (email) => {
        const found = await findSupabaseUserByEmail(email);
        return found ? { id: found.id } : null;
      },
      createAuthUser: async (email, passwordToSet, userId) => {
        const admin = createServiceRoleClient();
        const { data, error } = await admin.auth.admin.createUser({
          email,
          password: passwordToSet,
          email_confirm: true,
          user_metadata: { actus_user_id: userId },
        });
        if (error || !data.user) {
          throw new Error(
            "Your account could not be created: " + (error ? error.message : "Supabase Auth refused the request") +
              ". The invite link still works. Try again, or ask an admin for help."
          );
        }
        return { id: data.user.id };
      },
      deleteAuthUser: async (id) => {
        const admin = createServiceRoleClient();
        await admin.auth.admin.deleteUser(id);
      },
    });
    await clearLoginFailures("invite:" + hashInviteToken(token));
    if (result.passwordSet) {
      try {
        const routeClient = createRouteSupabaseClient(request);
        const { error } = await routeClient.supabase.auth.signInWithPassword({
          email: result.email,
          password,
        });
        if (!error) {
          return authJson({ ok: true, ...result, signedIn: true }, 200, routeClient.setCookies);
        }
      } catch {
        // The account exists. The page sends the person to sign in.
      }
    }
    return authJson({ ok: true, ...result, signedIn: false });
  } catch (err) {
    const key = "invite:" + hashInviteToken(token);
    await recordLoginFailure(key);
    await sleep(await failureDelayMs(key));
    return authJson(
      { error: err instanceof Error ? err.message : "That invite could not be accepted." },
      400
    );
  }
}
