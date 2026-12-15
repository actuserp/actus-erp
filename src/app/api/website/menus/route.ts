// Menus API (V3). Reads website:menus; updates a menu's Items JSON.
// The menu block (public renderer, builder B) reads menus through
// getMenu() in lib/website/menus.ts, not this route.
//
//   GET  ?location=header | ?id=wd-menu-main -> { ok, menu }
//   GET                                     -> { ok, menus }
//   POST { id, items: [{ label, url, children? }] }
//                                     -> { ok, menu }

import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { getMenu, listMenus, MENUS_DB, type MenuItem } from "@/lib/website/menus";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { authorizeRow, entityTag } from "@/lib/website/access";
import { getSeedRow, listSeedRowMetadata, patchSeedCells } from "@/lib/website/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const params = new URL(request.url).searchParams;
  const idOrLocation = params.get("location") || params.get("id");
  if (idOrLocation) {
    const menu = await getMenu(idOrLocation);
    if (!menu) return jsonResponse({ error: "menu not found: " + idOrLocation }, 404);
    const row = await getSeedRow(getDb(), MENUS_DB, menu.id);
    if (row?.get("Entity") && entityTag(row.get("Entity")) !== editor.entity) {
      return jsonResponse({ error: "You do not have access to that business." }, 403);
    }
    return jsonResponse({ ok: true, menu });
  }
  const meta = await listSeedRowMetadata(getDb(), MENUS_DB);
  const own = new Set(meta.rows.filter((r) => !r.get("Entity") || entityTag(r.get("Entity")) === editor.entity).map((r) => r.id));
  return jsonResponse({ ok: true, menus: (await listMenus()).filter((m) => own.has(m.id)) });
}

export async function POST(request: Request) {
  // Updating a menu's items is an admin write: a valid MCP token or a
  // same-origin request from the admin UI. GET stays open: menu content
  // is public, and the public renderer reads the same rows.
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const body = (await request.json()) as { id?: string; items?: MenuItem[] };
  if (typeof body.id !== "string" || !Array.isArray(body.items)) {
    return jsonResponse({ error: "id and items array required" }, 400);
  }
  const clean: MenuItem[] = body.items
    .filter((i) => i && typeof i.label === "string" && typeof i.url === "string")
    .map((i) => ({ label: i.label, url: i.url, ...(Array.isArray(i.children) ? { children: i.children } : {}) }));
  const db = getDb();
  const row = await getSeedRow(db, MENUS_DB, body.id);
  if (!row) return jsonResponse({ error: "menu not found: " + body.id }, 404);
  if (row.get("Entity") && entityTag(row.get("Entity")) !== editor.entity) {
    return jsonResponse({ error: "You do not have access to that business." }, 403);
  }
  await patchSeedCells(db, MENUS_DB, body.id, { Items: JSON.stringify(clean) });
  return jsonResponse({ ok: true, menu: await getMenu(body.id) });
}
