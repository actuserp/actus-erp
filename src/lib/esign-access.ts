// Who may work with e-signatures from the sender side.
//
// Identity follows the rest of the app: the Supabase session wins,
// else the actor name the client sends, looked up for its role. The
// caller must have access to the business the envelope belongs to.
// Viewer and Contractor roles read. Every other role drafts, sends,
// and reminds. The signer side needs none of this: the signing link
// token is the credential there.

import { getEntityAccess, getSessionUser } from "./auth";
import { resolveActingUser } from "./column-access";
import { canManageEsign } from "./esign";
import { callerEntities, listEntities } from "./team-channels";
import type { ActusDb } from "./db";

export type EsignCaller = {
  userId: string;
  name: string;
  role: string;
  entities: string[];
  defaultEntity: string;
};

/** The signed-in caller for a sender route, or null. */
export async function esignCaller(
  request: Request,
  db: ActusDb,
  actor: string | null
): Promise<EsignCaller | null> {
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, actor);
  if (!caller || !caller.userId) return null;
  const access = await getEntityAccess(db, caller.name);
  const entities = await callerEntities(db, caller.name);
  return {
    userId: caller.userId,
    name: caller.name,
    role: caller.role,
    entities: entities.length ? entities : access.entities,
    defaultEntity: access.defaultEntity,
  };
}

/** Check the caller may open this business. Throws a plain message
 *  the route can return as-is. Screens show business names, so the
 *  message names no entity number. */
export async function requireBusinessAccess(
  db: ActusDb,
  caller: EsignCaller,
  entity: string
): Promise<string> {
  const wanted = entity.trim() || caller.defaultEntity;
  const businesses = await listEntities(db);
  if (businesses.length && !businesses.some((b) => b.tag === wanted)) {
    throw new Error("That business does not exist in this install.");
  }
  if (!caller.entities.includes(wanted)) {
    throw new Error("You do not have access to that business.");
  }
  return wanted;
}

/** Check the caller may change signing records. Read-only roles get
 *  a plain refusal. */
export function requireManageAccess(caller: EsignCaller): void {
  if (!canManageEsign(caller.role)) {
    throw new Error("Your role can read signing records. Ask an Admin, Manager, or Staff teammate to send this one.");
  }
}
