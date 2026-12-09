// Menus (V3). Seed database website:menus, rows wd-*.
// Cols: [Menu, Location, Items JSON]. Items JSON is an array of
// { label, url, children? } stored as a JSON string in the third cell.
// The menu block (public renderer, builder B) calls getMenu() and
// renders the items; menuToHtml() is the plain-HTML fallback.

import { getDb } from "@/lib/db";
import type { ActusDb } from "../db";


export const MENUS_DB = "website:menus";

export type MenuItem = {
  label: string;
  url: string;
  children?: MenuItem[];
};

export type WebsiteMenu = {
  id: string;
  name: string;
  location: string;
  items: MenuItem[];
};

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function parseItems(raw: unknown): MenuItem[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((i) => i && typeof (i as MenuItem).label === "string" && typeof (i as MenuItem).url === "string")
      .map((i) => {
        const item = i as MenuItem;
        return {
          label: item.label,
          url: item.url,
          ...(Array.isArray(item.children) ? { children: parseItems(JSON.stringify(item.children)) } : {}),
        };
      });
  } catch {
    return [];
  }
}

export async function listMenus(db?: ActusDb): Promise<WebsiteMenu[]> {
  const conn = db ?? getDb();
  try {
    const rows = await conn.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(MENUS_DB) as {
      cells: string;
    }[];
    return rows.map((r) => {
      const cells = JSON.parse(r.cells) as unknown[];
      return {
        id: String(cells[0] ?? ""),
        name: String(cells[1] ?? ""),
        location: String(cells[2] ?? ""),
        items: parseItems(cells[3]),
      };
    });
  } catch {
    return [];
  }
}

/** Find a menu by row id ("wd-menu-main") or by location ("header"). */
export async function getMenu(idOrLocation: string, db?: ActusDb): Promise<WebsiteMenu | null> {
  const menus = await listMenus(db);
  return menus.find((m) => m.id === idOrLocation || m.location === idOrLocation) ?? null;
}

/** Render a menu as nested <ul> HTML. The public renderer can use this
 *  directly or render MenuItem[] itself; every label and URL is escaped. */
export function menuToHtml(menu: WebsiteMenu, attrs = ""): string {
  const renderItems = (items: MenuItem[]): string => {
    if (!items.length) return "";
    const lis = items
      .map((i) => `<li><a href="${escHtml(i.url)}">${escHtml(i.label)}</a>${i.children ? renderItems(i.children) : ""}</li>`)
      .join("");
    return `<ul>${lis}</ul>`;
  };
  return `<nav${attrs ? " " + attrs : ""} aria-label="${escHtml(menu.name)}">${renderItems(menu.items)}</nav>`;
}
