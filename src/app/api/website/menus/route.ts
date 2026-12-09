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

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const idOrLocation = params.get("location") || params.get("id");
  if (idOrLocation) {
    const menu = await getMenu(idOrLocation);
    if (!menu) return jsonResponse({ error: "menu not found: " + idOrLocation }, 404);
    return jsonResponse({ ok: true, menu });
  }
  return jsonResponse({ ok: true, menus: await listMenus() });
}

export async function POST(request: Request) {
  // Updating a menu's items is an admin write: a valid MCP token or a
  // same-origin request from the admin UI. GET stays open: menu content
  // is public, and the public renderer reads the same rows.
  try {
    await requireWebsiteAdminAuth(getDb(), request, "any");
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
  const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(MENUS_DB, body.id) as { cells: string } | undefined;
  if (!row) return jsonResponse({ error: "menu not found: " + body.id }, 404);
  const cells = JSON.parse(row.cells) as unknown[];
  cells[3] = JSON.stringify(clean);
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), MENUS_DB, body.id);
  return jsonResponse({ ok: true, menu: await getMenu(body.id) });
}
