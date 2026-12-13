import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import {
  createInvite,
  listInvites,
  resendInvite,
  revokeInvite,
  type InviteCaller,
} from "@/lib/invites";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Team invites (Dec 13, 2026). Admin only, business scoped.
//
// GET  ?entity=   pending and past invites, roles, business name
// POST create     { entity, email, role, expiryDays }
// POST resend     { entity, inviteId }  mints a new link token
// POST revoke     { entity, inviteId }
//
// Identity is the signed-in session only. The actor name the
// client sends never grants invite rights, and view as preview
// cannot change invites. The library rechecks the admin role and
// business access on every call. Create and resend return the
// plain token once, as a link path the admin copies. Actus has no
// email provider yet, so nothing here sends email.

async function adminCaller(request: Request): Promise<InviteCaller | Response> {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") {
    return authJson({ error: "Only an admin can invite team members." }, 403);
  }
  return { userId: session.userId, name: session.name, role: session.role };
}

function inviteError(err: unknown): Response {
  const message = err instanceof Error ? err.message : "Could not save that invite change.";
  const status = message.includes("Only an admin") || message.includes("do not have access") ? 403 : 400;
  return authJson({ error: message }, status);
}

export async function GET(request: Request) {
  const caller = await adminCaller(request);
  if (caller instanceof Response) return caller;
  const entity = new URL(request.url).searchParams.get("entity") ?? "";
  try {
    const out = await listInvites(getDb(), caller, entity);
    return authJson({ ok: true, ...out });
  } catch (err) {
    return inviteError(err);
  }
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const caller = await adminCaller(request);
  if (caller instanceof Response) return caller;
  const db = getDb();
  const entity = typeof body.entity === "string" ? body.entity.trim() : "";
  const inviteId = typeof body.inviteId === "string" ? body.inviteId : "";
  const action = typeof body.action === "string" ? body.action : "";
  try {
    if (action === "create") {
      const out = await createInvite(db, caller, {
        entity,
        email: typeof body.email === "string" ? body.email : "",
        role: typeof body.role === "string" ? body.role : "",
        expiryDays: typeof body.expiryDays === "number" ? body.expiryDays : undefined,
      });
      return authJson({ ok: true, invite: out.invite, linkPath: "/invite/" + out.token });
    }
    if (action === "resend") {
      const out = await resendInvite(db, caller, entity, inviteId);
      return authJson({ ok: true, invite: out.invite, linkPath: "/invite/" + out.token });
    }
    if (action === "revoke") {
      const out = await revokeInvite(db, caller, entity, inviteId);
      return authJson({ ok: true, invite: out.invite });
    }
    return authJson({ error: "Unknown action: " + action }, 400);
  } catch (err) {
    return inviteError(err);
  }
}
