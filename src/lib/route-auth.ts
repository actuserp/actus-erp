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

/* ---------------- Permission matrix guard (A03) ----------------
 * requirePermission is requireBusinessSession plus the matrix cell
 * for the action and resource, with a redacted decision log line.
 * New routes use this instead of inventing a role list; the matrix
 * test inventories every route against classifyApiRoute. */

import {
  decidePermission,
  permissionDecisionLog,
  type MatrixAction,
  type MatrixResource,
} from "./permission-matrix";

export async function requirePermission(
  request: Request,
  input: {
    requestedEntity?: string | null;
    action: MatrixAction;
    resource: MatrixResource;
    locationAllowed?: boolean;
    columnAllowed?: boolean;
  }
): Promise<BusinessSession | Response> {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const wanted = typeof input.requestedEntity === "string" ? input.requestedEntity.trim() : "";
  // No implicit fallback for a named business the caller cannot
  // open; an unnamed request uses the caller's own default.
  const entity = wanted || session.defaultEntity;
  const decisionInput = {
    role: session.role,
    action: input.action,
    resource: input.resource,
    entityAllowed: session.entities.includes(entity),
    locationAllowed: input.locationAllowed,
    columnAllowed: input.columnAllowed,
  };
  const decision = decidePermission(decisionInput);
  console.info("[permission]", JSON.stringify(permissionDecisionLog(decisionInput, decision, new Date().toISOString())));
  if (!decision.allowed) {
    return authJson(
      {
        error: decisionInput.entityAllowed
          ? "Your role cannot do that in this business."
          : "You do not have access to that business.",
      },
      403
    );
  }
  return { session, entity };
}

/**
 * Strict business resolution for handlers that already hold a
 * session: a named business the caller is not assigned to returns
 * null (the handler answers 403) instead of silently falling back
 * to the default business. Unnamed resolves to the default only
 * when the caller is assigned to it.
 */
export function resolveEntityStrict(
  session: { entities: string[]; defaultEntity: string },
  requested: string | null | undefined
): string | null {
  const wanted = typeof requested === "string" ? requested.trim() : "";
  if (wanted) return session.entities.includes(wanted) ? wanted : null;
  return session.entities.includes(session.defaultEntity) ? session.defaultEntity : null;
}
