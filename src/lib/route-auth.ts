// Business-scoped route authorization (audit Batch 1, Dec 15, 2026).
//
// Middleware only proves a Supabase session exists. Handlers that
// read or write one business's data must also prove the signed-in
// profile is Active (getSessionUser), is assigned to the requested
// business, and holds a role allowed for the action. A requested
// business the caller cannot open is a plain 403, never a silent
// fallback to their default business: a fallback would answer a
// cross-business probe with the wrong business's data and hide the
// attempt.

import { authJson, getSessionUser, type SessionUser } from "./auth";

export type BusinessSession = { session: SessionUser; entity: string };

export async function requireBusinessSession(
  request: Request,
  requestedEntity?: string | null,
  roles?: string[]
): Promise<BusinessSession | Response> {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (roles && roles.length && !roles.includes(session.role)) {
    return authJson({ error: roles.join(" or ") + " only" }, 403);
  }
  const wanted = typeof requestedEntity === "string" ? requestedEntity.trim() : "";
  if (wanted && !session.entities.includes(wanted)) {
    return authJson({ error: "You do not have access to that business." }, 403);
  }
  const entity = wanted || session.defaultEntity;
  if (!session.entities.includes(entity)) {
    return authJson({ error: "You do not have access to that business." }, 403);
  }
  return { session, entity };
}

export function isResponse(value: BusinessSession | Response): value is Response {
  return value instanceof Response;
}
