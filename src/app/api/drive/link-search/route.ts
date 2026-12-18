// GET /api/drive/link-search?entity=&kind=&q=
// Record picker for linking a Drive file to a client, project,
// job, task, channel, or invoice. Record search runs through the
// same permission-scoped search the chatbot uses, so a caller only
// ever picks records they can already see in this business.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import { resolveEntity } from "@/lib/ai";
import { callerFromSession } from "@/lib/column-access";
import { searchRecords } from "@/lib/mcp-tools";
import { DRIVE_LINK_DB_KEYS, DRIVE_LINK_KINDS, driveTableError, type DriveLinkKind } from "@/lib/drive";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const url = new URL(request.url);
  const entity = resolveEntity(session, url.searchParams.get("entity"));
  const kind = url.searchParams.get("kind") ?? "";
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
  if (!(DRIVE_LINK_KINDS as readonly string[]).includes(kind)) {
    return authJson({ error: "Pick a record type first." }, 400);
  }
  const db = getDb();
  if (!(await isItemVisible(db, entity, "drive", session.role, session.userId))) {
    return authJson({ error: "Drive is not visible for your role." }, 403);
  }
  if (query.length < 2) return authJson({ results: [] });
  try {
    if (kind === "channel") {
      const pattern = "%" + query.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
      const rows = (await db
        .prepare(
          "SELECT id, name FROM team_channels WHERE entity = ? AND archived = 0 AND name ILIKE ? ORDER BY name ASC LIMIT 20"
        )
        .all(entity, pattern)) as { id: string; name: string }[];
      return authJson({ results: rows.map((row) => ({ id: row.id, label: row.name })) });
    }
    const dbKey = DRIVE_LINK_DB_KEYS[kind as Exclude<DriveLinkKind, "channel">];
    const found = await searchRecords(db, query, dbKey, { entity, caller: callerFromSession(session) });
    const results = found.matches.slice(0, 20).map((match) => {
      const label =
        match.values.name || match.values.c1 ||
        Object.values(match.values).find((value) => typeof value === "string" && value.trim()) ||
        match.id;
      return { id: match.id, label };
    });
    return authJson({ results });
  } catch (err) {
    return authJson({ error: driveTableError(err) }, 500);
  }
}
