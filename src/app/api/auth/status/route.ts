import { authJson, supabaseAuthUsersExist } from "@/lib/auth";

export const dynamic = "force-dynamic";

// GET /api/auth/status — first-run signal for the login UI. Returns
// { setupRequired: true } when no Supabase Auth user exists yet
// (fresh install, before POST /api/auth/setup), { setupRequired:
// false } once any user has a login. No session is needed to call
// it. Needs SUPABASE_SERVICE_ROLE_KEY: without it the check cannot
// run and the route answers 500, and the login UI falls back to the
// session check.
export async function GET() {
  try {
    return authJson({ setupRequired: !(await supabaseAuthUsersExist()) });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not check Supabase Auth users" }, 500);
  }
}
