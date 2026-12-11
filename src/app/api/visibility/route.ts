// Page visibility API (Dec 10, 2026, constraint feature).
//
// GET: with ?item=<key> it answers whether the caller may see that
// page ({ item, visible }). With ?items=<a,b,c> it answers the same
// for several pages at once ({ items: { a: true, b: false } }), so the
// app shell and the account menu can hide hidden pages with one
// request instead of one per page. Without an item it returns the full
// matrix for the settings page, admin only: every governed item with
// its rows, plus the roles and users to set them against.
// POST: one visibility row, admin only. Body:
//   { item, subjectType: "role" | "user", subjectId, visible }
// A row is an upsert; a page with no row for a role or user is
// visible to them.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import {
  GOVERNED_ITEMS,
  isGovernedItem,
  isItemVisible,
  listItemVisibility,
  listRoles,
  listVisibilityUsers,
  setItemVisibility,
} from "@/lib/visibility";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const url = new URL(request.url);
  const item = url.searchParams.get("item") ?? "";
  const db = getDb();
  if (item !== "") {
    if (!isGovernedItem(item)) return authJson({ error: "Unknown page: " + item }, 400);
    const visible = await isItemVisible(db, session.defaultEntity, item, session.role, session.userId);
    return authJson({ item, visible });
  }
  const itemsParam = url.searchParams.get("items") ?? "";
  if (itemsParam !== "") {
    const keys = itemsParam
      .split(",")
      .map((k) => k.trim())
      .filter((k) => k !== "");
    for (const k of keys) {
      if (!isGovernedItem(k)) return authJson({ error: "Unknown page: " + k }, 400);
    }
    const out: Record<string, boolean> = {};
    for (const k of keys) {
      out[k] = await isItemVisible(db, session.defaultEntity, k, session.role, session.userId);
    }
    return authJson({ items: out });
  }
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const items = await Promise.all(
    GOVERNED_ITEMS.map(async (g) => ({
      key: g.key,
      label: g.label,
      description: g.description,
      rows: await listItemVisibility(db, session.defaultEntity, g.key),
    }))
  );
  const roles = await listRoles(db);
  const users = await listVisibilityUsers(db);
  return authJson({ items, roles, users });
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const item = typeof body.item === "string" ? body.item : "";
  const subjectType = typeof body.subjectType === "string" ? body.subjectType : "";
  const subjectId = typeof body.subjectId === "string" ? body.subjectId : "";
  const visible = body.visible === true;
  if (!isGovernedItem(item)) return authJson({ error: "Unknown page: " + item }, 400);
  if (subjectType !== "role" && subjectType !== "user") {
    return authJson({ error: "Pick a role or a user first." }, 400);
  }
  if (subjectId.trim() === "") return authJson({ error: "Pick a role or a user first." }, 400);
  const db = getDb();
  try {
    const row = await setItemVisibility(db, session.defaultEntity, item, subjectType, subjectId, visible, session.name);
    return authJson(row);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not save the setting." }, 400);
  }
}
