// The active business, server side (Batch E, Dec 14, 2026).
//
// Entity is implied by the active business: forms and tables hide
// the Entity field, and creates stamp it server-side from the
// caller's stored active business (meta "active-entity:<user>",
// written by POST /api/entity/active on every switch), falling back
// to the session default. A caller-supplied entity is honoured only
// when the caller may access that business; moving an existing
// record to another business is an admin-only, audited change.

import type { ActusDb } from "./db";

type CallerLike = { userId?: string; name?: string; entities?: string[] | null } | null | undefined;
type SessionLike = { defaultEntity?: string; entities?: string[] } | null | undefined;

export async function activeEntityFor(
  db: ActusDb,
  caller: CallerLike,
  session: SessionLike
): Promise<string> {
  const allowed = caller?.entities ?? session?.entities ?? null;
  const key = caller ? "active-entity:" + (caller.userId || caller.name || "") : "";
  if (key) {
    try {
      const row = (await db.prepare("SELECT value FROM meta WHERE key = ?").get(key)) as
        | { value: string }
        | undefined;
      const stored = String(row?.value ?? "").trim();
      if (/^Entity \d+$/.test(stored) && (!allowed || allowed.length === 0 || allowed.includes(stored))) {
        return stored;
      }
    } catch {
      // No meta table yet: fall through to the session default.
    }
  }
  const fallback = String(session?.defaultEntity ?? "").trim();
  if (/^Entity \d+$/.test(fallback)) return fallback;
  if (allowed && allowed.length) return allowed[0];
  return "Entity 1";
}

/** Stamp the Entity cell of a seed row when it is blank. */
export function stampEntityCell(
  cols: [string, string?][],
  cells: unknown[],
  dbKey: string,
  entity: string
): void {
  if (dbKey === "users:entities" || dbKey === "users:entity-access") return;
  const idx = cols.findIndex((c) => c[0] === "Entity");
  if (idx < 0) return;
  if (String(cells[idx + 1] ?? "").trim() === "") cells[idx + 1] = entity;
}
