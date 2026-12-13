import { getDb } from "@/lib/db";
import {
  authJson,
  failureDelayMs,
  findSupabaseUserByEmail,
  recordLoginFailure,
  sleep,
} from "@/lib/auth";
import { hashInviteToken, viewInvite } from "@/lib/invites";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/invites/view, { token }. Public by design: the invite
// token is the credential, the same shape as a signing link. The
// answer names the business, the role, and the invited email so
// the accept page can show who the invite is for. Failed lookups
// take the same growing delay as failed sign-ins, keyed by the
// token hash, so guessing links stays slow.

export async function POST(request: Request) {
  let body: { token?: unknown };
  try {
    body = (await request.json()) as { token?: unknown };
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const token = typeof body.token === "string" ? body.token : "";
  try {
    const invite = await viewInvite(getDb(), token);
    let accountExists: boolean | null = null;
    try {
      accountExists = (await findSupabaseUserByEmail(invite.email)) !== null;
    } catch {
      // The accept step reports setup problems plainly. The view
      // still shows the invite so the person knows it is real.
      accountExists = null;
    }
    return authJson({ ok: true, invite: { ...invite, accountExists } });
  } catch (err) {
    const key = "invite:" + hashInviteToken(token);
    await recordLoginFailure(key);
    await sleep(await failureDelayMs(key));
    return authJson(
      { error: err instanceof Error ? err.message : "That invite link is not valid." },
      400
    );
  }
}
